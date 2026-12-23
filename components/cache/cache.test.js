import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInNewContext, SourceTextModule, SyntheticModule } from 'node:vm';
import hbs from 'hbs';
import { shortenHash, shortenAddress, isCopyableAddress, isFeePoolAddress } from '../../utils/stringUtil.js';

async function loadModule(url, imports, globals = {}) {
  const context = createContext({ Date, console, setTimeout: () => ({}), clearTimeout: () => {}, ...globals });
  const module = new SourceTextModule(await readFile(url, 'utf8'), { context });
  await module.link((specifier) => {
    const exports = imports[specifier];
    assert.ok(exports, `Unexpected import: ${specifier}`);
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context });
  });
  await module.evaluate();
  return module.namespace;
}

function createRedis() {
  const values = new Map();
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    mGet: async (keys) => keys.map((key) => values.get(key) ?? null),
    multi() {
      const writes = [];
      return {
        set(key, value) { writes.push([key, value]); return this; },
        async exec() { for (const [key, value] of writes) values.set(key, value); }
      };
    }
  };
}

async function loadCache(client) {
  return loadModule(new URL('./cache.js', import.meta.url), {
    '../../redisClient.js': { default: client }
  });
}

test('refreshes retain cache beyond 80 seconds and mark data stale after five minutes', async (t) => {
  const client = createRedis();
  const cache = await loadCache(client);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  await cache.writeToCache('cache.json', { pbaasList: [{ blockchain: 'VRSC', blockheight: 123 }] });

  for (const elapsed of [80_000, 120_000, 300_000, 300_001, 3_600_000]) {
    now = 1_000_000 + elapsed;
    assert.equal(await cache.isCacheReady(), true);
    const data = await cache.readFromCache('cache.json');
    assert.equal(data.pbaasList[0].blockheight, 123);
    assert.equal(data.cacheTimestampMs, 1_000_000);
    assert.equal(data.outofsync, elapsed > 300_000);
  }
});

test('missing cache or invalid timestamp is not ready', async () => {
  const client = createRedis();
  const cache = await loadCache(client);
  assert.equal(await cache.isCacheReady(), false);
  client.values.set('data', '{"pbaasList":[]}');
  assert.equal(await cache.isCacheReady(), false);
  client.values.set('timestamp', 'invalid');
  assert.equal(await cache.isCacheReady(), false);
});

test('failed cache updates and cache server restarts preserve the last successful snapshot', async () => {
  const client = createRedis();
  const cache = await loadCache(client);
  await cache.writeToCache('cache.json', { pbaasList: [{ blockchain: 'VRSC', blockheight: 123 }] });
  const snapshot = [...client.values];
  let update;
  let failure = 'throw';
  const errors = [];
  const timers = [];
  const clearedTimers = [];
  await loadModule(new URL('../../cacheserver.js', import.meta.url), {
    './components/cache/cache.js': { writeToCache: cache.writeToCache },
    './components/data/fetchBlockchainData.js': {
      getBlockchainData: async () => {
        if (failure === 'throw') throw new Error('RPC unavailable');
        return { pbaasList: [], error: 'Failed fetch' };
      }
    }
  }, {
    console: { log() {}, error: (...args) => errors.push(args) },
    setInterval: (callback) => { update = callback; },
    setTimeout: () => { const timer = {}; timers.push(timer); return timer; },
    clearTimeout: (timer) => clearedTimers.push(timer)
  });
  assert.deepEqual([...client.values], snapshot);
  failure = 'empty';
  await update();
  assert.deepEqual([...client.values], snapshot);
  assert.equal(errors.length, 2);
  assert.deepEqual(clearedTimers, timers);
  assert.equal(await cache.isCacheReady(), true);

  client.values.set('fetchingerror', 'true');
  await assert.rejects(cache.writeToCache('cache.json', { pbaasList: [] }), /fetch failed/);
  assert.equal(client.values.get('data'), snapshot[0][1]);
});

test('stale cache renders an explicit warning while fresh cache does not', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/header.hbs', import.meta.url), 'utf8'));
  const stale = render({ outofsync: true, timeAgo: '6 minutes ago' });
  assert.match(stale, /class="cache-out-of-sync"/);
  assert.match(stale, /Showing last successful data/);
  assert.match(stale, /Updated 6 minutes ago \(delayed\)/);
  assert.doesNotMatch(render({ outofsync: false, timeAgo: '1 minute ago' }), /Showing last successful data/);
});

test('header displays update information and network warnings without a separate status card', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/header.hbs', import.meta.url), 'utf8'));
  const html = render({
    timeAgo: '2 minutes ago',
    blockchainOutofsync: true,
    pbaasStatusList: [
      { outofsync: true, message: 'CHIPS blockchain data may be out of sync', currentBlock: 123 },
      { outofsync: false, message: 'Healthy network message' }
    ],
    networkStatus: { VRSC: true, vARRR: false }
  });
  assert.match(html, /Updated 2 minutes ago/);
  assert.match(html, /CHIPS blockchain data may be out of sync \(123\)/);
  assert.match(html, /vARRR Network Offline/);
  assert.match(html, /class="cache-out-of-sync"/);
  assert.doesNotMatch(html, /Healthy network message|VRSC Network Offline/);
  const main = await readFile(new URL('../../views/main.hbs', import.meta.url), 'utf8');
  assert.match(html, /id="cache-updated"/);
  assert.match(html, /<details id="cache-updated"[^>]*>/);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
  assert.match(html, /\(sync warning\).*?\(vARRR offline\)/);
  const details = html.match(/<details id="cache-updated"[\s\S]*?<\/details>/)[0];
  assert.match(details, /CHIPS blockchain data may be out of sync \(123\)/);
  assert.match(details, /vARRR Network Offline/);
  assert.doesNotMatch(main, /{{> statusCard}}/);
});

test('a chain going offline is removed from cached synchronization output', async () => {
  const client = createRedis();
  const cache = await loadCache(client);
  let update;
  let pbaasList = [{ blockchain: 'VRSC', blockheight: 123 }, { blockchain: 'vDEX', blockheight: 100 }];
  await loadModule(new URL('../../cacheserver.js', import.meta.url), {
    './components/cache/cache.js': { writeToCache: cache.writeToCache },
    './components/data/fetchBlockchainData.js': {
      getBlockchainData: async () => ({ pbaasList })
    }
  }, {
    console: { log() {}, error: (...args) => { throw new Error(String(args)); } },
    setInterval: (callback) => { update = callback; }
  });
  pbaasList = [{ blockchain: 'VRSC', blockheight: 124 }];
  await update();
  const data = JSON.parse(client.values.get('data'));
  assert.deepEqual(data.pbaasStatusList.map((status) => status.name), ['VRSC']);
});

test('cache refreshes do not overlap when fetching takes longer than the interval', async () => {
  let update;
  let release;
  let calls = 0;
  const timers = [];
  const clearedTimers = [];
  const pending = new Promise((resolve) => { release = resolve; });
  const warnings = [];
  await loadModule(new URL('../../cacheserver.js', import.meta.url), {
    './components/cache/cache.js': { writeToCache: async () => {} },
    './components/data/fetchBlockchainData.js': {
      getBlockchainData: async () => {
        calls++;
        if (calls > 1) await pending;
        return { pbaasList: [] };
      }
    }
  }, {
    console: { log() {}, error() {}, warn: (message) => warnings.push(message) },
    setInterval: (callback) => { update = callback; },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => clearedTimers.push(timer)
  });
  assert.equal(timers[0].delay, 60 * 60 * 1000);
  assert.equal(clearedTimers[0], timers[0]);
  const running = update();
  await update();
  assert.equal(calls, 2);
  assert.equal(warnings.length, 1);
  assert.equal(timers.length, 2);
  assert.equal(timers[1].delay, 60 * 60 * 1000);
  timers[1].callback();
  assert.match(warnings[1], /60 minutes/);
  await update();
  assert.equal(calls, 2);
  release();
  await running;
  assert.equal(clearedTimers[1], timers[1]);
  await update();
  assert.equal(calls, 3);
});

test('the 60-minute warning also applies to the initial refresh', async () => {
  let release;
  let warningTimer;
  let timerReady;
  let intervalStarted = false;
  const warnings = [];
  const pending = new Promise((resolve) => { release = resolve; });
  const timerScheduled = new Promise((resolve) => { timerReady = resolve; });
  const loading = loadModule(new URL('../../cacheserver.js', import.meta.url), {
    './components/cache/cache.js': { writeToCache: async () => {} },
    './components/data/fetchBlockchainData.js': {
      getBlockchainData: async () => { await pending; return { pbaasList: [] }; }
    }
  }, {
    console: { log() {}, error() {}, warn: (message) => warnings.push(message) },
    setTimeout: (callback, delay) => {
      warningTimer = { callback, delay };
      timerReady();
      return warningTimer;
    },
    clearTimeout: () => {},
    setInterval: () => { intervalStarted = true; }
  });
  await Promise.race([timerScheduled, loading]);
  try {
    assert.equal(warningTimer.delay, 60 * 60 * 1000);
    warningTimer.callback();
    assert.match(warnings[0], /60 minutes/);
    assert.equal(intervalStarted, false);
  } finally {
    release();
    await loading;
  }
  assert.equal(intervalStarted, true);
});

test('compact hashes show four characters at each end and copy the full hash', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'));
  const copyButton = await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8');
  const hash = 'abcdef0123456789';
  for (const label of ['block hash', 'transaction hash']) {
    const html = render({ hash, label }, { helpers: { shortHash: shortenHash }, partials: { copyButton } });
    assert.ok(html.includes('abcd...6789'));
    assert.ok(html.includes(`title="${hash}"`));
    assert.ok(html.includes(`data-hash="${hash}"`));
    assert.ok(html.includes(`aria-label="Copy ${label}"`));
  }
  assert.equal(shortenHash('12345678'), '12345678');
  assert.equal(shortenHash('123456789'), '1234...6789');
  assert.equal(shortenAddress('12345678'), '12345678');
  assert.equal(shortenAddress('123456789'), '1234...6789');
  assert.equal(shortenAddress('Block reward'), 'Block reward');
  assert.equal(shortenAddress('RQ55dLQ7uGnLx8scXfkaFV6QS6qVBGyxAG'), 'Fee Pool');
});

test('latest blocks shows PoW or PoS before TX and keeps the full hash for copying', async () => {
  const partials = {
    compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
    copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
  };
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestBlocksCard.hbs', import.meta.url), 'utf8'));
  const helpers = {
    shortHash: shortenHash,
    ifEquals(arg1, arg2, options) {
      return arg1 == arg2 ? options.fn(this) : options.inverse(this);
    }
  };
  const hash = 'abcdef0123456789'.repeat(4);
  const html = render({ latestBlocks: [{
    height: 123, hash, time: '1 min ago', totalValueSent: '5.00000000', txCount: 2, rewardType: 'Mined'
  }] }, { helpers, partials });
  const top = html.match(/class="block-row-top">([\s\S]*?)<div class="block-row-bottom">/)[1];
  const bottom = html.match(/class="block-row-bottom">([\s\S]*)/)[1];
  assert.ok(top.indexOf('123') < top.indexOf('abcd...6789'));
  assert.ok(bottom.includes('1 min ago'));
  assert.ok(top.includes(`title="${hash}"`));
  assert.ok(top.includes(`data-hash="${hash}"`));
  assert.ok(top.includes('aria-label="Copy block hash"'));
  assert.ok(top.includes('PoW TX: 2'));
  const stakingHtml = render({ latestBlocks: [{
    height: 124, hash, txCount: 3, rewardType: 'Staked'
  }] }, { helpers, partials });
  assert.ok(stakingHtml.includes('PoS TX: 3'));
  assert.ok(!stakingHtml.includes('PoW'));
  assert.ok(bottom.includes('5.00000000'));
  assert.ok(render({ latestBlocks: [] }).includes('No blocks available'));
});

test('latest transactions renders block/value and time/hash rows, addresses and copy controls', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestTransactionsCard.hbs', import.meta.url), 'utf8'));
  const hash = 'abcdef0123456789'.repeat(4);
  const html = render({ blockchain: 'CHIPS', latestTransactions: [{
    block: 123, hash, value: '7.00000000', time: '1 min ago',
    fromAddresses: ['senderA', 'senderB', 'Block reward'], toAddresses: ['recipient', 'Address unavailable'],
    toRecipients: [
      {
        address: 'recipient', value: '2.00000000',
        currencyValues: [{ value: '0.02688070', currency: 'VRSC' }]
      },
      { address: 'Address unavailable', value: null }
    ]
  }] }, {
    helpers: { shortHash: shortenHash, shortAddress: shortenAddress, isCopyableAddress, isFeePoolAddress },
    partials: {
      compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
      copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
    }
  });
  assert.ok(html.includes('123'));
  assert.ok(html.includes('7.00000000 CHIPS'));
  assert.ok(html.indexOf('123') < html.indexOf('7.00000000 CHIPS'));
  assert.ok(html.indexOf('1 min ago') < html.indexOf('abcd...6789'));
  assert.ok(html.indexOf('transaction-row-top') < html.indexOf('transaction-addresses'));
  assert.ok(html.indexOf('transaction-row-middle') < html.indexOf('transaction-addresses'));
  assert.ok(html.includes(`data-hash="${hash}"`));
  assert.ok(html.includes('aria-label="Copy transaction hash"'));
  for (const address of ['senderA', 'senderB', 'recipient']) assert.ok(html.includes(`title="${address}"`));
  assert.ok(html.includes('>senderA</span>'));
  assert.ok(html.includes('>senderB</span>'));
  assert.ok(html.includes('>reci...ient</span>'));
  assert.ok(html.includes('2.00000000 CHIPS'));
  assert.ok(html.includes('0.02688070 VRSC'));
  assert.ok(html.includes('>Block reward</span>'));
  assert.ok(html.includes('>Address unavailable</span>'));
  for (const address of ['senderA', 'senderB', 'recipient']) assert.ok(html.includes(`data-hash="${address}"`));
  assert.equal((html.match(/aria-label="Copy from address"/g) || []).length, 2);
  assert.equal((html.match(/aria-label="Copy to address"/g) || []).length, 1);
  assert.ok(!html.includes('data-hash="Block reward"'));
  assert.ok(!html.includes('data-hash="Address unavailable"'));
  assert.ok(render({ latestTransactions: [] }).includes('No transactions available'));
});

test('staking transactions display Staking instead of their principal while normal transfers keep their value', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestTransactionsCard.hbs', import.meta.url), 'utf8'));
  const html = render({ blockchain: 'VRSC', latestTransactions: [
    { hash: 'stakehash', isStaking: true, value: '10000.00000000', fromAddresses: ['staker'], toAddresses: ['staker'] },
    { hash: 'paymenthash', isStaking: false, value: '7.00000000', fromAddresses: ['staker'], toAddresses: ['recipient'] }
  ] }, {
    helpers: { shortHash: shortenHash, shortAddress: shortenAddress, isCopyableAddress, isFeePoolAddress },
    partials: {
      compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
      copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
    }
  });
  assert.ok(html.includes('>Staking</span>'));
  assert.ok(!html.includes('10000.00000000'));
  assert.ok(html.includes('7.00000000 VRSC'));
  assert.ok(html.includes('data-hash="stakehash"'));
  assert.ok(html.includes('data-hash="staker"'));
});

test('shielded inflow total is explained without exposing a recipient amount', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestTransactionsCard.hbs', import.meta.url), 'utf8'));
  const html = render({ blockchain: 'VRSC', latestTransactions: [{
    value: '3.00026436', hasShieldedInflow: true, fromAddresses: ['sender'], toAddresses: ['Address unavailable']
  }] }, {
    helpers: { shortHash: shortenHash, shortAddress: shortenAddress, isCopyableAddress, isFeePoolAddress },
    partials: {
      compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
      copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
    }
  });
  assert.ok(html.includes('3.00026436 VRSC'));
  assert.ok(html.includes('net value entering the shielded pool'));
  assert.ok(html.includes('Address unavailable'));
  assert.equal((html.match(/3\.00026436/g) || []).length, 1);
});

test('transaction sender values render next to addresses without amounts for unavailable inputs', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestTransactionsCard.hbs', import.meta.url), 'utf8'));
  const html = render({ blockchain: 'VRSC', latestTransactions: [{
    fromSenders: [
      { address: 'senderA', value: '3.00036436' },
      { address: 'senderB', value: null }
    ],
    toAddresses: ['Address unavailable']
  }] }, {
    helpers: { shortHash: shortenHash, shortAddress: shortenAddress, isCopyableAddress, isFeePoolAddress },
    partials: {
      compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
      copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
    }
  });
  assert.match(html, /title="senderA"[\s\S]*?3\.00036436 VRSC/);
  assert.ok(html.includes('class="block-detail transaction-from-addresses"'));
  assert.ok(html.includes('class="block-detail transaction-to-addresses"'));
  assert.ok(html.indexOf('transaction-from-addresses') < html.indexOf('transaction-direction'));
  assert.ok(html.indexOf('transaction-direction') < html.indexOf('transaction-to-addresses'));
  assert.ok(html.includes('data-hash="senderA"'));
  assert.ok(html.includes('data-hash="senderB"'));
  assert.equal((html.match(/3\.00036436 VRSC/g) || []).length, 1);
  assert.ok(html.includes('Total input value, including any change, fees, or staking principal'));
});

test('transaction card omits the time row only when marked as a repeated block', async () => {
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestTransactionsCard.hbs', import.meta.url), 'utf8'));
  const html = render({ latestTransactions: [
    { time: '1 min ago', hideTime: false },
    { time: '1 min ago', hideTime: true },
    { time: '2 mins ago', hideTime: false }
  ] }, {
    helpers: { shortHash: shortenHash, shortAddress: shortenAddress, isCopyableAddress, isFeePoolAddress },
    partials: {
      compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
      copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
    }
  });
  assert.equal((html.match(/transaction-time/g) || []).length, 2);
  assert.equal((html.match(/1 min ago/g) || []).length, 1);
  assert.ok(html.includes('2 mins ago'));
});

test('Fee Pool is hidden only from the To column for current and cached transactions', async () => {
  const address = 'RQ55dLQ7uGnLx8scXfkaFV6QS6qVBGyxAG';
  const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/latestTransactionsCard.hbs', import.meta.url), 'utf8'));
  const options = {
    helpers: { shortHash: shortenHash, shortAddress: shortenAddress, isCopyableAddress, isFeePoolAddress },
    partials: {
      compactHash: await readFile(new URL('../../views/partials/compactHash.hbs', import.meta.url), 'utf8'),
      copyButton: await readFile(new URL('../../views/partials/copyButton.hbs', import.meta.url), 'utf8')
    }
  };
  for (const toRecipients of [undefined, [
    { address, currencyValues: [{ value: '0.02688070', currency: 'VRSC' }] },
    { address: 'recipient', value: '3.00000000' }
  ]]) {
    const html = render({ blockchain: 'VRSC', latestTransactions: [{
      value: '3.00000000', fromAddresses: [address],
      toAddresses: [address, 'recipient'], toRecipients
    }] }, options);
    assert.equal((html.match(/>Fee Pool<\/span>/g) || []).length, 1);
    assert.equal((html.match(new RegExp(`data-hash="${address}"`, 'g')) || []).length, 1);
    assert.ok(html.includes('aria-label="Copy from address"'));
    assert.ok(html.includes('data-hash="recipient"'));
    assert.ok(!html.includes('0.02688070'));
  }
});

test('copy buttons copy full hashes and addresses and report clipboard failures', async () => {
  const source = await readFile(new URL('../../public/main-004.js', import.meta.url), 'utf8');
  const hash = 'abcdef0123456789'.repeat(4);
  for (const { fail, label } of [
    { fail: false, label: 'block hash' }, { fail: true, label: 'block hash' },
    { fail: false, label: 'from address' }, { fail: true, label: 'from address' },
    { fail: false, label: 'to address' }
  ]) {
    const successMessage = label.endsWith('address') ? 'Address copied' : 'Hash copied';
    const status = { textContent: '' };
    const classes = new Set();
    const attributes = {};
    const alerts = [];
    const errors = [];
    let click;
    let copied;
    const button = {
      dataset: { hash, copyLabel: label },
      parentElement: { querySelector: () => status },
      classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
      setAttribute: (name, value) => { attributes[name] = value; },
      addEventListener: (name, callback) => { click = callback; }
    };
    runInNewContext(`${source}\ninitBlockCopyButtons();`, {
      document: { querySelectorAll: () => [button] },
      navigator: { clipboard: { writeText: async (value) => {
        copied = value;
        if (fail) throw new Error('Clipboard permission denied');
      } } },
      console: { error: (...args) => errors.push(args) },
      alert: (message) => alerts.push(message)
    });

    await click();
    assert.equal(copied, hash);
    assert.equal(button.disabled, false);
    assert.equal(classes.has('copied'), !fail);
    assert.equal(status.textContent, fail ? `Failed to copy ${label}` : successMessage);
    assert.equal(attributes['aria-label'], fail ? `Copy ${label}` : successMessage);
    assert.equal(alerts.length, fail ? 1 : 0);
    assert.equal(errors.length, fail ? 1 : 0);
  }
});

test('From and To address lists show three addresses and toggle independently', async () => {
  const source = await readFile(new URL('../../public/main-004.js', import.meta.url), 'utf8');
  const columns = [3, 4, 7].map((count) => ({
    addresses: Array.from({ length: count }, () => ({ hidden: false })),
    querySelectorAll() { return this.addresses; },
    appendChild(button) { this.button = button; }
  }));
  runInNewContext(`${source}\ninitTransactionAddressToggles();`, {
    document: {
      querySelectorAll: (selector) => {
        assert.equal(selector, '.transaction-from-addresses, .transaction-to-addresses');
        return columns;
      },
      createElement: () => ({
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener(name, callback) { this.click = callback; }
      })
    }
  });
  assert.equal(columns[0].button, undefined);
  for (const column of columns.slice(1)) {
    assert.equal(column.addresses.filter((address) => !address.hidden).length, 3);
    assert.equal(column.button.textContent, `Show ${column.addresses.length - 3} more`);
    assert.equal(column.button.attributes['aria-expanded'], 'false');
  }
  columns[2].button.click();
  assert.equal(columns[2].addresses.filter((address) => !address.hidden).length, 7);
  assert.equal(columns[2].button.textContent, 'Show less');
  assert.equal(columns[2].button.attributes['aria-expanded'], 'true');
  assert.equal(columns[1].addresses.filter((address) => !address.hidden).length, 3);
  columns[2].button.click();
  assert.equal(columns[2].addresses.filter((address) => !address.hidden).length, 3);
  assert.equal(columns[2].button.textContent, 'Show 4 more');
});

test('activity controls fetch pages, reuse loaded rows, and surface errors', async () => {
  const source = await readFile(new URL('../../public/main-004.js', import.meta.url), 'utf8');
  const cards = [10, 22, 35].map((count) => ({
    dataset: { activityTotal: String(count), activityNetwork: 'VRSC', activityType: 'transactions' },
    rows: Array.from({ length: 10 }, (_, i) => ({ hidden: false, dataset: { activityId: `tx-${i}` } })),
    querySelectorAll() { return this.rows; },
    querySelector() { return { appendChild: (controls) => {
      this.controls = controls;
      controls.before = (fragment) => this.rows.push(...fragment.children);
    } }; }
  }));
  let newRows = [];
  let calls = 0;
  runInNewContext(`${source}\ninitActivityListToggles();`, {
    document: {
      querySelectorAll: (selector) => {
        assert.equal(selector, '[data-activity-type]');
        return cards;
      },
      createElement: (type) => type === 'template' ? {
        content: { querySelectorAll: () => newRows }
      } : ({
        children: [],
        appendChild(child) { this.children.push(child); },
        setAttribute() {},
        addEventListener(name, callback) { this.click = callback; }
      }),
      createDocumentFragment: () => ({
        children: [],
        appendChild(child) { this.children.push(child); },
        querySelectorAll() { return []; }
      })
    },
    fetch: async (url) => {
      calls++;
      if (calls === 4) return { ok: false, json: async () => ({ error: 'Activity has changed. Reload the page to continue.' }) };
      assert.match(url, /\/activity\/VRSC\/transactions\?after=tx-/);
      const count = calls === 3 ? 5 : 10;
      newRows = Array.from({ length: count }, (_, i) => ({ hidden: false, dataset: { activityId: `tx-${calls * 10 + i}` } }));
      return { ok: true, json: async () => ({ html: 'page', remaining: 25 - calls * 10 < 0 ? 0 : 25 - calls * 10 }) };
    },
    console: { error() {} }
  });
  assert.equal(cards[0].controls, undefined);
  assert.equal(cards[2].controls.className, 'activity-list-controls');
  const [more, less, status] = cards[2].controls.children;
  assert.equal(more.className, 'activity-list-toggle');
  assert.equal(less.className, 'activity-list-toggle');
  assert.equal(more.textContent, 'Show 10 more');
  assert.equal(less.hidden, true);
  assert.equal(cards[2].rows.filter((row) => !row.hidden).length, 10);
  await more.click();
  assert.equal(cards[2].rows.filter((row) => !row.hidden).length, 20);
  assert.equal(less.hidden, false);
  assert.equal(cards[1].rows.filter((row) => !row.hidden).length, 10);
  await more.click();
  assert.equal(cards[2].rows.filter((row) => !row.hidden).length, 30);
  assert.equal(more.textContent, 'Show 5 more');
  await more.click();
  assert.equal(cards[2].rows.filter((row) => !row.hidden).length, 35);
  assert.equal(more.hidden, true);
  less.click();
  assert.equal(cards[2].rows.filter((row) => !row.hidden).length, 10);
  assert.equal(more.hidden, false);
  assert.equal(less.hidden, true);
  await more.click();
  assert.equal(calls, 3);
  assert.equal(cards[2].rows.filter((row) => !row.hidden).length, 20);
  await cards[1].controls.children[0].click();
  assert.match(cards[1].controls.children[2].textContent, /Reload the page/);
  assert.equal(cards[1].controls.children[0].disabled, false);
  assert.equal(status.textContent, '');
});
