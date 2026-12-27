import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import hbs from 'hbs';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { addBalanceUsdValues, createPbaasAddressBalanceRouter, lookupPbaasAddressBalance } from './pbaasAddressBalance.js';

const vrsc = 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV';
const chips = 'iJ3WZocnjG9ufv7GKUA4LijQno5gTMb7tP';
const networks = [
    { name: 'VRSC', networkId: 'vrsc' }, { name: 'CHIPS', networkId: 'chips' },
    { name: 'vARRR', networkId: 'varrr' }, { name: 'vDEX', networkId: 'vdex' }
].map((network) => ({ ...network, rpcBaseUrl: 'https://rpc.example/api/' }));

function rpcFixture(balances = {}, names = { [vrsc]: 'VRSC', [chips]: 'CHIPS' }) {
    const requests = [];
    return {
        requests,
        networks,
        async fetchImpl(url, options) {
            requests.push({ url, options });
            const parts = new URL(url).pathname.split('/').filter(Boolean);
            const network = parts[1];
            if (parts[3] === 'getaddressbalance') {
                const result = balances[network];
                if (result instanceof Error) throw result;
                if (result instanceof Response) return result;
                return Response.json({ result: { currencybalance: result || {} } });
            }
            const currencyId = decodeURIComponent(parts[4]);
            if (!(currencyId in names)) return new Response(null, { status: 503 });
            return Response.json({ result: { currencyid: currencyId, fullyqualifiedname: names[currencyId] } });
        }
    };
}

test('all configured chains are searched and currencies group by ID with exact totals and chain amounts', async () => {
    const fixture = rpcFixture({
        vrsc: { [vrsc]: 0.1, [chips]: 0, 'new-token': 0.00000001 },
        chips: { [vrsc]: 0.2, [chips]: 12 },
        varrr: { [vrsc]: 0.00000001, 'other-token': 2 },
        vdex: { [vrsc]: 0.00000002, 'new-token': 0.00000002 }
    }, { [vrsc]: 'VRSC', [chips]: 'CHIPS', 'new-token': 'Same name', 'other-token': 'Same name' });
    const result = await lookupPbaasAddressBalance('Alice@', fixture);
    assert.equal(result.partial, false);
    assert.equal(result.namesUnavailable, false);
    assert.deepEqual(result.unavailableNetworks, []);
    const currency = result.currencies.find((item) => item.currencyId === vrsc);
    assert.equal(currency.total, '0.30000003');
    assert.equal(currency.currencyIcon, '/img/verus-icon-blue.png');
    assert.equal(result.currencies.find((item) => item.currencyId === chips).currencyIcon, '/img/chips-logo-emblem.png');
    assert.equal(result.currencies.find((item) => item.currencyId === 'new-token').currencyIcon, undefined);
    assert.deepEqual(currency.chains, [
        { networkName: 'VRSC', amount: '0.10000000' }, { networkName: 'CHIPS', amount: '0.20000000' },
        { networkName: 'vARRR', amount: '0.00000001' }, { networkName: 'vDEX', amount: '0.00000002' }
    ]);
    assert.equal(result.currencies.find((item) => item.currencyId === 'new-token').total, '0.00000003');
    assert.equal(result.currencies.find((item) => item.currencyId === chips).total, '12.00000000');
    assert.ok(result.currencies.every((item) => /^\d+\.\d{8}$/.test(item.total) &&
        item.chains.every((chain) => /^\d+\.\d{8}$/.test(chain.amount))));
    assert.equal(result.currencies.filter((item) => item.currencyName === 'Same name').length, 2);
    assert.deepEqual(fixture.requests.filter(({ url }) => url.includes('getaddressbalance')).map(({ url }) => url), [
        'https://rpc.example/api/vrsc/addressindex/getaddressbalance/Alice%40',
        'https://rpc.example/api/chips/addressindex/getaddressbalance/Alice%40',
        'https://rpc.example/api/varrr/addressindex/getaddressbalance/Alice%40',
        'https://rpc.example/api/vdex/addressindex/getaddressbalance/Alice%40'
    ]);
    assert.equal(fixture.requests.filter(({ url }) => url.includes('getcurrency')).length, 4);
    assert.ok(fixture.requests.every(({ options }) => options.signal instanceof AbortSignal));
});

test('currency names wait 30 seconds before timing out without discarding balances', async (t) => {
    t.mock.method(console, 'warn', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(AbortSignal, 'timeout', delay => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), delay);
        return controller.signal;
    });
    let signal;
    const lookup = lookupPbaasAddressBalance('Alice@', {
        networks: [networks[0]],
        fetchImpl: (url, options) => url.includes('getaddressbalance')
            ? Response.json({ result: { currencybalance: { [vrsc]: 1 } } })
            : new Promise((_resolve, reject) => {
                signal = options.signal;
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            })
    });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(29999);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    const result = await lookup;
    assert.equal(result.namesUnavailable, true);
    assert.equal(result.currencies[0].currencyName, vrsc);
    assert.equal(result.currencies[0].total, '1.00000000');
});

test('unavailable or malformed chains are excluded explicitly and missing currency names retain balances by ID', async (t) => {
    t.mock.method(console, 'warn', () => {});
    for (const badBalance of [
        new DOMException('Timed out', 'TimeoutError'),
        new Response(null, { status: 502 }),
        new Response('invalid JSON'),
        Response.json({ error: { message: 'RPC failed' }, result: { currencybalance: {} } }),
        Response.json({ result: {} }),
        Response.json({ result: { currencybalance: [] } }),
        ...[null, -1, '12', 1e21].map((amount) => Response.json({ result: { currencybalance: { [vrsc]: amount } } }))
    ]) {
        const fixture = rpcFixture({
            vrsc: { 'unknown-token': 0.1 }, chips: badBalance, varrr: { 'unknown-token': 0.2 }
        }, {});
        const result = await lookupPbaasAddressBalance('address', fixture);
        assert.equal(result.partial, true);
        assert.deepEqual(result.unavailableNetworks, ['CHIPS']);
        assert.equal(result.namesUnavailable, true);
        assert.deepEqual(result.currencies, [{
            currencyId: 'unknown-token', currencyName: 'unknown-token', total: '0.30000000',
            chains: [{ networkName: 'VRSC', amount: '0.10000000' }, { networkName: 'vARRR', amount: '0.20000000' }]
        }]);
    }
});

async function serverFixture(t, options) {
    const app = express();
    app.set('views', new URL('../../../views', import.meta.url).pathname);
    app.set('view engine', 'hbs');
    app.use('/pbaas-address-balance', createPbaasAddressBalanceRouter(options));
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    return `http://127.0.0.1:${server.address().port}/pbaas-address-balance`;
}

test('balance endpoint renders partial subtotals, escapes currency names and omits the searched address', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const fixture = rpcFixture({
        vrsc: { [vrsc]: 3 }, chips: new Error('offline'), vdex: { [vrsc]: 2 }
    }, { [vrsc]: '<img src=x onerror=alert(1)>' });
    const base = await serverFixture(t, fixture);
    const response = await fetch(`${base}?address=${encodeURIComponent('<alice>@')}`);
    const { html } = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(html, /Incomplete results/);
    assert.match(html, /Unavailable chains: CHIPS/);
    assert.ok(html.lastIndexOf('pbaas-balance-amount') < html.indexOf('Incomplete results.'));
    assert.match(html, /class="card-row-item"><\/div>\s*<div[^>]*>5\.00000000<\/div>\s*<div[^>]*>N\/A<\/div>/);
    assert.doesNotMatch(html, />Subtotal<\/div>/);
    assert.match(html, /&lt;img src&#x3D;x onerror&#x3D;alert\(1\)&gt;/);
    assert.doesNotMatch(html, /Balances for|alice/);
    assert.ok(!html.includes(`>${vrsc}</`));
    assert.ok(!html.includes('<img'));
});

test('USD estimates use currency IDs and chain prices, sum unrounded values and flag unavailable prices', () => {
    const balances = { partial: true, currencies: [{
        currencyId: vrsc, total: '5',
        chains: [{ networkName: 'VRSC', amount: '3' }, { networkName: 'CHIPS', amount: '2' }]
    }] };
    const cache = { outofsync: true, allCurrenciesFromBaskets: [
        { blockchain: 'VRSC', currencyReserve: { currencyId: vrsc, currencyPriceUSD: 1.234 } },
        { blockchain: 'CHIPS', currencyReserve: { basketCurrencyArray: [
            { currencyId: vrsc, priceUSD: 2.345 }
        ] } }
    ] };
    const result = addBalanceUsdValues(balances, cache);
    assert.deepEqual(result.currencies[0].chains.map((chain) => chain.valueUsd), ['$3.70', '$4.69']);
    assert.equal(result.currencies[0].totalUsd, '$8.39');
    assert.equal(result.grandTotalUsd, '$8.39');
    assert.equal(result.pricesStale, true);
    assert.equal(result.pricesUnavailable, false);
    assert.equal(balances.currencies[0].totalUsd, undefined);
    for (const price of [0, -1, null, '2', NaN, Infinity]) {
        cache.allCurrenciesFromBaskets[1].currencyReserve.basketCurrencyArray[0].priceUSD = price;
        const missing = addBalanceUsdValues(balances, cache);
        assert.equal(missing.currencies[0].chains[0].valueUsd, '$3.70');
        assert.equal(missing.currencies[0].chains[1].valueUsd, 'N/A');
        assert.equal(missing.currencies[0].totalUsd, 'N/A');
        assert.equal(missing.pricesUnavailable, true);
        assert.equal(missing.grandTotalUsd, '$3.70');
    }
    assert.equal(addBalanceUsdValues(balances).currencies[0].totalUsd, 'N/A');
    const unavailable = addBalanceUsdValues(balances);
    assert.equal(unavailable.grandTotalUsd, '$0.00');
    assert.equal(unavailable.pricesUnavailable, true);
});

test('final USD total counts each balance once across currencies and follows all currency rows', async () => {
    const balances = { partial: true, currencies: [
        { currencyId: vrsc, total: '3', chains: [
            { networkName: 'VRSC', amount: '1' }, { networkName: 'CHIPS', amount: '2' }
        ] },
        { currencyId: chips, total: '5', chains: [{ networkName: 'CHIPS', amount: '5' }] }
    ] };
    const cache = { allCurrenciesFromBaskets: [
        { blockchain: 'VRSC', currencyReserve: { currencyId: vrsc, currencyPriceUSD: 0.334 } },
        { blockchain: 'CHIPS', currencyReserve: { currencyId: chips, currencyPriceUSD: 0.125,
            basketCurrencyArray: [{ currencyId: vrsc, priceUSD: 0.334 }] } }
    ] };
    const result = addBalanceUsdValues(balances, cache);
    assert.equal(result.grandTotalUsd, '$1.63');
    assert.equal(addBalanceUsdValues({ currencies: [] }, cache).grandTotalUsd, '$0.00');
    const render = hbs.compile(await readFile(new URL('../../../views/partials/pbaasAddressBalanceRows.hbs', import.meta.url), 'utf8'));
    const html = render(result);
    assert.ok(html.lastIndexOf('pbaas-balance-currency"') < html.indexOf('pbaas-balance-grand-total'));
    assert.match(html, /pbaas-balance-grand-total">\s*<div class="card-row-item">Total<\/div>\s*<div><\/div>\s*<div class="card-row-item pbaas-balance-usd">\$1.63<\/div>/);
    assert.ok(html.indexOf('pbaas-balance-grand-total') < html.indexOf('Incomplete results.'));
    cache.allCurrenciesFromBaskets[1].currencyReserve.currencyPriceUSD = null;
    const missing = addBalanceUsdValues(balances, cache);
    assert.equal(missing.grandTotalUsd, '$1.00');
    const partialHtml = render(missing);
    assert.match(partialHtml, /class="card-row-item pbaas-balance-usd">\(\$1.00\)<\/div>/);
    assert.doesNotMatch(partialHtml, /\*|Total includes only available USD values/);
    assert.doesNotMatch(html, /\(\$1.63\)/);
});

test('summary rows follow network amounts, omit subtotal labels and put USD after native amounts', async () => {
    const render = hbs.compile(await readFile(new URL('../../../views/partials/pbaasAddressBalanceRows.hbs', import.meta.url), 'utf8'));
    for (const partial of [false, true]) {
        const label = partial ? '' : 'Total';
        const html = render({ partial, currencies: [{
            currencyId: vrsc, currencyName: 'VRSC', currencyIcon: '/img/verus-icon-blue.png', total: '5', totalUsd: '$10.00',
            chains: [{ networkName: 'VRSC', amount: '3', valueUsd: '$6.00' }, { networkName: 'vDEX', amount: '2', valueUsd: '$4.00' }]
        }] });
        assert.ok(html.indexOf('>vDEX</div>') < html.indexOf(`<div class="card-row-item">${label}</div>`));
        assert.match(html, /<img[^>]+src="\/img\/verus-icon-blue.png"[^>]+alt="">\s*VRSC/);
        assert.match(html, new RegExp(`>${label}</div>\\s*<div class="card-row-item pbaas-balance-amount">5</div>\\s*<div class="card-row-item pbaas-balance-usd">\\$10.00</div>`));
        assert.match(html, />vDEX<\/div>\s*<div class="pbaas-balance-amount">2<\/div>\s*<div class="pbaas-balance-usd">\$4.00<\/div>/);
    }
});

test('invalid inputs never call RPC and empty balances differ from all-chain failures', async (t) => {
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'error', () => {});
    const fixture = rpcFixture();
    const base = await serverFixture(t, fixture);
    for (const query of ['', '?address=', '?address=.', '?address=..', '?address=a%2Fb',
        '?address=a&address=b', '?address=%00', `?address=${'x'.repeat(129)}`]) {
        assert.equal((await fetch(`${base}${query}`)).status, 400);
    }
    assert.equal(fixture.requests.length, 0);
    const empty = await fetch(`${base}?address=Alice@`);
    assert.equal(empty.status, 200);
    assert.match((await empty.json()).html, /No non-zero balances found/);
    const failingBase = await serverFixture(t, {
        networks, fetchImpl: async () => { throw new Error('offline'); }
    });
    const unavailable = await fetch(`${failingBase}?address=Alice@`);
    assert.equal(unavailable.status, 503);
    const result = await unavailable.json();
    assert.match(result.error, /unavailable on all configured chains/);
    assert.equal(result.html, undefined);
});

test('premium features follow News and the protected balance card follows Stats with a named address input', async () => {
    const handlebars = hbs.create().handlebars;
    for (const name of ['header', 'disclaimer', 'newsCard', 'currencyCards', 'statsCards', 'footer', 'verusLogin']) {
        handlebars.registerPartial(name, '');
    }
    handlebars.registerPartial('pbaasCards', '<span id="test-chain-cards"></span>');
    handlebars.registerPartial('newsCard',
        await readFile(new URL('../../../views/partials/newsCard.hbs', import.meta.url), 'utf8'));
    handlebars.registerPartial('premiumFeaturesCard',
        await readFile(new URL('../../../views/partials/premiumFeaturesCard.hbs', import.meta.url), 'utf8'));
    handlebars.registerPartial('pbaasAddressBalanceCard',
        await readFile(new URL('../../../views/partials/pbaasAddressBalanceCard.hbs', import.meta.url), 'utf8'));
    const source = await readFile(new URL('../../../views/main.hbs', import.meta.url), 'utf8');
    const html = handlebars.compile(source)({});
    assert.match(html, /id="news-card"/);
    assert.ok(html.indexOf('id="news-card"') < html.indexOf('id="premium-features-card"'));
    assert.ok(html.indexOf('id="premium-features-card"') < html.indexOf('id="Currencies"'));
    const features = html.match(/id="premium-features-card"[\s\S]*?<\/ul>/)[0];
    assert.match(features, />Premium</);
    assert.match(features, /\$9\.00 USD \/ month/);
    assert.match(features, /30 days/);
    for (const name of ['Sorting Cards', 'Create Boards', 'PBaaS Address Balance']) assert.ok(features.includes(name));
    assert.ok(html.indexOf('id="Stats"') < html.indexOf('id="Premium"'));
    const premiumGroup = html.match(/<span class="project" id="Premium" data-text="Premium">([\s\S]*?)<\/span>/)[1];
    assert.match(premiumGroup, /<svg width="16" height="16" viewBox="0 0 24 24" fill="#444"/);
    assert.ok(premiumGroup.includes('d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"'));
    assert.ok(html.indexOf('id="Premium"') < html.indexOf('id="pbaas-address-balance-card"'));
    assert.ok(html.indexOf('id="pbaas-address-balance-card"') < html.indexOf('id="test-chain-cards"'));
    assert.match(html, /for="pbaas-address-balance"/);
    assert.match(html, /id="pbaas-address-balance"[^>]+name="address"/);
});

const browserSource = await readFile(new URL('../../../public/main-004.js', import.meta.url), 'utf8');
const premiumSource = await readFile(new URL('../../../public/premium-access.js', import.meta.url), 'utf8');

function browserFixture(responses, accessResponse) {
    const elements = new Map();
    const events = new Map();
    const timers = new Map();
    let timerId = 0;
    let access = accessResponse ?? (() => Response.json({ success: true, data: {
        premiumActive: true, expiresAt: Date.now() + 120000, checkoutAvailable: true
    } }));
    function element(id) {
        if (!elements.has(id)) {
            const events = {};
            elements.set(id, {
                value: '', textContent: '', disabled: false, hidden: false, attributes: {}, children: [],
                querySelector: (selector) => element(selector),
                addEventListener(name, callback) { events[name] = callback; },
                fire(name = 'submit') { return events[name]({ preventDefault() {} }); },
                click() { this.clicks = (this.clicks ?? 0) + 1; },
                replaceChildren(...children) { this.children = children; },
                setAttribute(name, value) { this.attributes[name] = value; }
            });
        }
        return elements.get(id);
    }
    const requests = [];
    runInNewContext(`${premiumSource}\n${browserSource}\ninitDashboardPremiumAccess();\ninitPbaasAddressBalance();`, {
        AbortController, encodeURIComponent,
        setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
        console: { error() {} },
        document: {
            addEventListener(name, listener) {
                if (!events.has(name)) events.set(name, []);
                events.get(name).push(listener);
            },
            visibilityState: 'visible',
            querySelector: element,
            createElement() {
                return { set innerHTML(html) { this.content = { html }; } };
            }
        },
        fetch: async (url, options) => {
            if (url === '/auth/premium-access') return access(options);
            requests.push({ url, options });
            assert.ok(responses.length, `Unexpected request: ${url}`);
            return responses.shift();
        }
    });
    return {
        ready: new Promise(resolve => setImmediate(resolve)),
        setAccess(callback) { access = callback; },
        async sessionChanged() {
            await Promise.all(events.get('verus-session-changed').map(listener => listener()));
            await new Promise(resolve => setImmediate(resolve));
        },
        refreshAccess: () => Promise.all(events.get('verus-premium-changed').map(listener => listener())),
        timers,
        requests,
        form: element('#pbaas-address-balance-form'),
        input: element('input'), button: element('button'),
        status: element('#pbaas-address-balance-status'), results: element('#pbaas-address-balance-results'),
        hint: element('#pbaas-address-balance-hint'),
        content: element('#pbaas-address-balance-content'), lock: element('#pbaas-address-balance-lock'),
        accessStatus: element('#pbaas-address-balance-access-status'),
        accountButton: element('#pbaas-address-balance-account'), loginButton: element('#verus-login-button')
    };
}

test('card search encodes input, renders results and clears old totals on errors and blank searches', async () => {
    const ui = browserFixture([
        Response.json({ html: '<div>VRSC Total: 3</div>' }),
        Response.json({ error: 'Chains unavailable.' }, { status: 503 }),
        Response.json({})
    ]);
    await ui.ready;
    assert.equal(ui.hint.hidden, false);
    ui.input.value = '   ';
    await ui.form.fire();
    assert.equal(ui.hint.hidden, false);
    ui.input.value = ' Alice@ ';
    await ui.form.fire();
    assert.equal(ui.hint.hidden, true);
    assert.equal(ui.requests[0].url, '/pbaas-address-balance?address=Alice%40');
    assert.equal(ui.results.children[0].html, '<div>VRSC Total: 3</div>');
    assert.equal(ui.button.disabled, false);
    await ui.form.fire();
    assert.deepEqual(ui.results.children, []);
    assert.equal(ui.status.textContent, 'Chains unavailable.');
    await ui.form.fire();
    assert.equal(ui.status.textContent, 'Invalid PBaaS address balance response.');
    ui.input.value = '   ';
    await ui.form.fire();
    assert.equal(ui.requests.length, 3);
    assert.equal(ui.status.textContent, 'Enter an address or VerusID.');
    assert.equal(ui.results.attributes['aria-busy'], 'false');
});

test('new searches cancel older requests without allowing late totals or errors to overwrite results', async () => {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    const ui = browserFixture([pending, Response.json({ html: 'new balances' })]);
    await ui.ready;
    ui.input.value = 'Alice@';
    const first = ui.form.fire();
    assert.equal(ui.button.disabled, true);
    assert.equal(ui.results.attributes['aria-busy'], 'true');
    ui.input.value = 'Bob@';
    await ui.form.fire();
    assert.equal(ui.requests[0].options.signal.aborted, true);
    finish(Response.json({ html: 'old balances' }));
    await first;
    assert.equal(ui.results.children[0].html, 'new balances');
    assert.equal(ui.status.textContent, '');
    assert.equal(ui.button.disabled, false);
});

test('logged-out, expired, suspended, disabled and unknown access keep the card locked', async () => {
    const responses = [
        () => Response.json({ success: false, error: 'Not logged in.' }, { status: 401 }),
        () => Response.json({ success: true, data: { premiumActive: false, expiresAt: null, checkoutAvailable: true } }),
        () => Response.json({ success: true, data: { premiumActive: true, expiresAt: Date.now() - 1, checkoutAvailable: true } }),
        () => Response.json({ success: true, data: { premiumActive: false, expiresAt: null, checkoutAvailable: false } }),
        () => Response.json({ success: false, error: 'Premium verification unavailable.' }, { status: 503 }),
        () => Response.json({ success: true, data: { premiumActive: true, expiresAt: null, checkoutAvailable: true } })
    ];
    for (const response of responses) {
        const ui = browserFixture([], response);
        await ui.ready;
        assert.equal(ui.content.hidden, true);
        assert.equal(ui.lock.hidden, false);
        assert.equal(ui.input.disabled, true);
        assert.notEqual(ui.accessStatus.textContent, 'Checking premium access...');
        ui.input.value = 'Alice@';
        await ui.form.fire();
        assert.equal(ui.requests.length, 0);
        assert.equal(ui.timers.size, 0);
        await ui.accountButton.fire('click');
        assert.equal(ui.loginButton.clicks, 1);
    }
});

test('logout clears the address and aborts pending results before a new account can see them', async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = browserFixture([pending]);
    await ui.ready;
    ui.input.value = 'Alice@';
    const search = ui.form.fire();
    ui.setAccess(() => Response.json({ success: false, error: 'Not logged in.' }, { status: 401 }));
    await ui.sessionChanged();
    finish(Response.json({ html: 'previous account balances' }));
    await search;
    assert.equal(ui.requests[0].options.signal.aborted, true);
    assert.equal(ui.input.value, '');
    assert.equal(ui.content.hidden, true);
    assert.deepEqual(ui.results.children, []);
    assert.match(ui.accessStatus.textContent, /Log in with your VerusID/);
});

test('server denial clears protected balances and a fresh premium check unlocks the card again', async () => {
    const ui = browserFixture([
        Response.json({ html: 'balances' }),
        Response.json({ success: false, error: 'An active premium subscription is required.' }, { status: 403 })
    ]);
    await ui.ready;
    ui.input.value = 'Alice@';
    await ui.form.fire();
    assert.equal(ui.results.children[0].html, 'balances');
    await ui.form.fire();
    assert.equal(ui.content.hidden, true);
    assert.equal(ui.button.disabled, true);
    assert.deepEqual(ui.results.children, []);
    assert.match(ui.accessStatus.textContent, /active premium/);
    await ui.refreshAccess();
    assert.equal(ui.content.hidden, false);
    assert.equal(ui.input.disabled, false);
    assert.equal(ui.button.disabled, false);
});

test('periodic premium checks clear previously displayed balances when verification is suspended', async () => {
    const ui = browserFixture([Response.json({ html: 'balances' })]);
    await ui.ready;
    ui.input.value = 'Alice@';
    await ui.form.fire();
    ui.setAccess(() => Response.json({ success: true, data: {
        premiumActive: false, expiresAt: null, checkoutAvailable: true
    } }));
    const timer = [...ui.timers.values()][0];
    assert.equal(timer.delay, 60000);
    timer.callback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.content.hidden, true);
    assert.deepEqual(ui.results.children, []);
    assert.equal(ui.requests.length, 1);
});

test('a stalled premium recheck locks cached results after ten seconds and ignores a late success', async () => {
    const ui = browserFixture([Response.json({ html: 'balances' })]);
    await ui.ready;
    ui.input.value = 'Alice@';
    await ui.form.fire();
    let finish;
    let signal;
    const pending = new Promise(resolve => { finish = resolve; });
    ui.setAccess(options => { signal = options.signal; return pending; });
    [...ui.timers.values()][0].callback();
    const timeout = [...ui.timers.values()].find(timer => timer.delay === 10000);
    assert.ok(timeout);
    timeout.callback();
    assert.equal(signal.aborted, true);
    assert.equal(ui.content.hidden, true);
    assert.deepEqual(ui.results.children, []);
    assert.match(ui.accessStatus.textContent, /timed out/);
    finish(Response.json({ success: true, data: {
        premiumActive: true, expiresAt: Date.now() + 120000, checkoutAvailable: true
    } }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.content.hidden, true);
});
