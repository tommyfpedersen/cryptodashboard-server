import test from 'node:test';
import assert from 'node:assert/strict';
import { getAddressCurrencyBalances, getBlock, getBlockData, getCurrencyState, getDetailedHealth, getMiningInfo } from './api.js';
import { checkAllNetworksStatus, filterOfflineNetworks } from '../pbaas/networkStatus.js';
import { getAllPbaas } from '../pbaas/pbaas.js';
import { getPbaasConfig } from '../pbaas/pbaasConfig.js';
import { getAllCurrenciesFromBaskets } from '../currencies/currencies.js';
import { getCurrenciesConfig } from '../currencies/currenciesConfig.js';

const baseUrl = 'http://localhost:9009/';

test('unused-address responses without currencybalance are empty balances, not lookup failures', async () => {
    assert.deepEqual(await getAddressCurrencyBalances(baseUrl, 'vrsc', 'unused-address', {
        fetchImpl: async () => Response.json({ result: { balance: 0, received: 0 } })
    }), {});
    for (const payload of [
        { result: {} },
        { result: { balance: 0 } },
        { result: { balance: 1, received: 1 } },
        { result: { balance: 0, received: 0, currencybalance: null } },
        { result: { balance: 0, received: 0, currencybalance: [] } },
        { result: { balance: 0, received: 0 }, error: { code: -1, message: 'RPC unavailable' } }
    ]) {
        await assert.rejects(getAddressCurrencyBalances(baseUrl, 'vrsc', 'unused-address', {
            fetchImpl: async () => Response.json(payload)
        }), /Invalid address balance response/);
    }
});

test('address balance requests stay pending until the 30-second timeout and then fail explicitly', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(AbortSignal, 'timeout', delay => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), delay);
        return controller.signal;
    });
    let signal;
    const lookup = getAddressCurrencyBalances(baseUrl, 'vrsc', 'Alice@', {
        fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
            signal = options.signal;
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    });
    const failure = assert.rejects(lookup, { name: 'TimeoutError' });
    t.mock.timers.tick(29999);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    await failure;
    assert.equal(signal.aborted, true);
});

test('HTTP 200 fetch-failed responses return null, including block requests', async (t) => {
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'fetch failed' }));
    assert.equal(await getMiningInfo(baseUrl, 'varrr'), null);
    assert.equal(await getBlock(baseUrl, 'varrr', 100), null);
    assert.equal(await getBlockData(baseUrl, 'varrr', 100), null);
    assert.equal(warnings.length, 3);
    assert.ok(warnings.every((args) => args[1] === 'fetch failed'));
});

test('an unavailable chain is offline without hiding healthy chains and can recover', async (t) => {
    t.mock.method(console, 'warn', () => {});
    let varrrOffline = true;
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        requests.push(String(url));
        return Response.json({ networks: {
            vrsc: { status: 'online' },
            varrr: { status: varrrOffline ? 'offline' : 'online', checks: { reason: 'HTTP 502' } }
        } });
    });
    const config = [
        { name: 'VRSC', networkId: 'vrsc', rpcBaseUrl: baseUrl },
        { name: 'vARRR', networkId: 'varrr', rpcBaseUrl: baseUrl }
    ];
    const status = await checkAllNetworksStatus(config);
    assert.deepEqual(status, { VRSC: true, vARRR: false });
    assert.deepEqual(requests, [`${baseUrl}health/all/detailed`]);
    assert.deepEqual(filterOfflineNetworks([{ blockchain: 'VRSC' }, { blockchain: 'vARRR' }], status),
        [{ blockchain: 'VRSC' }]);
    varrrOffline = false;
    assert.deepEqual(await checkAllNetworksStatus(config), { VRSC: true, vARRR: true });
});

test('RPC errors, missing results, HTTP errors and transport failures are not successful results', async (t) => {
    t.mock.method(console, 'warn', () => {});
    for (const response of [
        Response.json({}),
        Response.json({ result: null }),
        Response.json({ error: { message: 'RPC unavailable' }, result: {} }),
        Response.json({ result: {} }, { status: 503 }),
        new Response('invalid JSON')
    ]) {
        t.mock.method(globalThis, 'fetch', async () => response);
        assert.equal(await getMiningInfo(baseUrl, 'varrr'), null);
    }
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('fetch failed'); });
    assert.equal(await getMiningInfo(baseUrl, 'varrr'), null);
});

test('currency-state failures log the API error message and code', async (t) => {
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        error: { code: -32700, message: 'Parse error' }
    }));
    assert.equal(await getCurrencyState(baseUrl, 'vrsc', 'VerusIDX', 100, 200, 60, 'VRSC'), null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /vrsc\/multichain\/getcurrencystate\/VerusIDX/);
    assert.equal(warnings[0][1], 'Parse error (code -32700)');
});

test('offline PBaaS networks are only probed for health, not fetched for card data', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        requests.push(String(url));
        return Response.json({ networks: Object.fromEntries(getPbaasConfig().map((config) =>
            [config.networkId, { status: 'offline' }])) });
    });
    const data = await getAllPbaas([]);
    assert.deepEqual(data.pbaasList, []);
    assert.deepEqual(requests, [...new Set(getPbaasConfig().map((config) =>
        `${config.rpcBaseUrl}health/all/detailed`))]);
    assert.ok(Object.values(data.networkStatus).every((online) => online === false));
});

test('online network activity includes the time its block tip was checked', async (t) => {
    const checkedAt = 10_000_000;
    t.mock.method(Date, 'now', () => checkedAt);
    t.mock.method(globalThis, 'fetch', async (url) => {
        const path = String(url);
        let result;
        if (path.includes('/mining/getmininginfo')) {
            result = { blocks: 0, networkhashps: 1, stakingsupply: 100, averageblockfees: 0 };
        } else if (path.includes('/multichain/getcurrency/')) {
            result = { blocktime: 60 };
        } else if (path.includes('/blockchain/coinsupply/')) {
            result = { result: 'success', total: 1000 };
        } else if (path.includes('/network/getpeerinfo/')) {
            result = [{ lastsend: 10000 }];
        } else if (path.includes('/mining/getblocksubsidy/')) {
            result = { miner: 1 };
        } else if (path.includes('/blockchain/getblock/')) {
            result = { height: 0, hash: 'block-0', time: 10000, tx: [{ txid: 'tx-0', vin: [{ coinbase: 'reward' }], vout: [{ value: 1 }] }] };
        } else if (path.includes('/blockchain/getmempoolinfo')) {
            result = { size: 0, bytes: 0, usage: 0 };
        } else {
            throw new Error(`Unexpected request: ${path}`);
        }
        return Response.json({ result });
    });
    const status = Object.fromEntries(getPbaasConfig().map((config) => [config.name, config.name === 'VRSC']));
    const { pbaasList } = await getAllPbaas([], status);
    assert.equal(pbaasList.length, 1);
    assert.equal(pbaasList[0].activityAsOfMs, checkedAt);
    assert.equal(pbaasList[0].latestBlocks[0].txCount, 1);
});

test('detailed health failures propagate instead of reporting all networks offline', async (t) => {
    t.mock.method(console, 'warn', () => {});
    for (const response of [
        Response.json({ message: 'fetch failed' }),
        Response.json({ networks: [] }),
        Response.json({ networks: {} }, { status: 503 }),
        new Response('invalid JSON')
    ]) {
        t.mock.method(globalThis, 'fetch', async () => response);
        await assert.rejects(getDetailedHealth(baseUrl));
    }
    t.mock.method(globalThis, 'fetch', async () => Response.json({ networks: {} }));
    await assert.rejects(checkAllNetworksStatus([
        { name: 'VRSC', networkId: 'vrsc', rpcBaseUrl: baseUrl }
    ]), /no valid status for VRSC/);
});

test('each configured API server is checked separately', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        requests.push(String(url));
        return Response.json({ networks: { vrsc: { status: 'online' }, chips: { status: 'offline' } } });
    });
    assert.deepEqual(await checkAllNetworksStatus([
        { name: 'VRSC', networkId: 'vrsc', rpcBaseUrl: baseUrl },
        { name: 'CHIPS', networkId: 'chips', rpcBaseUrl: 'http://localhost:9010' }
    ]), { VRSC: true, CHIPS: false });
    assert.deepEqual(requests, [`${baseUrl}health/all/detailed`, 'http://localhost:9010/health/all/detailed']);
});

test('an all-offline health snapshot skips every currency and PBaaS RPC request', async (t) => {
    const status = Object.fromEntries(getPbaasConfig().map((config) => [config.name, false]));
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        requests.push(String(url));
        return Response.json({ message: 'fetch failed' });
    });
    assert.deepEqual(await getAllCurrenciesFromBaskets([], status), []);
    assert.deepEqual((await getAllPbaas([], status)).pbaasList, []);
    assert.deepEqual(requests, []);
});

test('currency and native-price requests are limited to online chains', async (t) => {
    const status = Object.fromEntries(getPbaasConfig().map((config) => [config.name, config.name === 'VRSC']));
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        const path = String(url);
        requests.push(path);
        if (path.includes('/mining/getmininginfo')) {
            return Response.json({ result: { blocks: 100_000 } });
        }
        if (path.includes('/multichain/getcurrencystate/')) {
            return Response.json({ result: [] });
        }
        return Response.json({ result: {
            currencyid: 'basket', startblock: 1, currencies: {}, currencynames: {},
            bestcurrencystate: { supply: 100, reservecurrencies: [] }
        } });
    });
    const currencies = await getAllCurrenciesFromBaskets([], status);
    assert.equal(currencies.length, getCurrenciesConfig().filter((config) => config.blockchain === 'VRSC').length);
    assert.ok(currencies.length > 0);
    assert.ok(currencies.every((currency) => currency.blockchain === 'VRSC'));
    assert.ok(requests.length > 0);
    assert.ok(requests.every((url) => url.includes('/vrsc/')));
});
