import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import express from 'express';
import { createVerusLoginRouter } from './verusLogin.js';
import { PaymentTrackingConflict } from './premiumOrders.js';
import { createPbaasAddressBalanceRouter } from '../verus/currencies/pbaasAddressBalance.js';

async function fixture(t, options = {}) {
    const sockets = [];
    const requests = [];
    const pbaasRequests = [];
    let verification = () => Response.json({
        success: true, data: { name: 'Alice@', iaddress: 'i-test' }
    });
    let balance = () => Response.json({
        result: { currencybalance: { i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV: 12.34567891 } }
    });
    class Socket extends EventEmitter {
        constructor(url) {
            super();
            this.url = url;
            sockets.push(this);
        }
        close() { this.emit('close'); }
        terminate() { this.emit('close'); }
        async message(value) {
            for (const listener of this.listeners('message')) await listener(Buffer.from(value));
        }
    }
    const app = express();
    app.use(express.json());
    app.set('views', new URL('../../views', import.meta.url).pathname);
    app.set('view engine', 'hbs');
    const loginRouter = createVerusLoginRouter({
        apiUrl: 'https://login.example/api',
        wsUrl: 'wss://login.example/ws',
        rpcBaseUrl: 'https://rpc.example/api/',
        taggedInvoicePreviews: false,
        paymentRechecksEnabled: false,
        premiumCheckoutEnabled: false,
        secureCookies: true,
        WebSocketImpl: Socket,
        makeQrCode: async () => 'data:image/png;base64,test',
        fetchImpl: async (url, init) => {
            requests.push({ url, init });
            if (url.endsWith('/login')) {
                return Response.json({ success: true, data: {
                    challengeID: 'challenge-1', deepLink: 'i5jtwbp6zymeay9llnraglgjqgdrffsau4://login/test'
                } });
            }
            if (url.includes('/addressindex/getaddressbalance/')) return balance();
            return verification(init);
        },
        ...options
    });
    app.use('/auth', loginRouter);
    app.use('/pbaas-address-balance', loginRouter.requirePremium, createPbaasAddressBalanceRouter({
        networks: [{ name: 'VRSC', networkId: 'vrsc', rpcBaseUrl: 'https://rpc.example/api/' }],
        fetchImpl: async (url) => {
            pbaasRequests.push(url);
            return Response.json({ result: { currencybalance: {} } });
        }
    }));
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}/auth`;
    const request = (path, cookie, method = 'GET', headers = {}, body) => fetch(`${base}${path}`, {
        method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return {
        sockets, requests, request, pbaasRequests,
        balanceRequest(cookie) {
            return fetch(`${base.replace(/\/auth$/, '')}/pbaas-address-balance?address=Alice%40`, {
                headers: cookie ? { Cookie: cookie } : {}
            });
        },
        setVerification(value) { verification = value; },
        setBalance(value) { balance = value; },
        async start() {
            const response = await request('/login', null, 'POST');
            assert.equal(response.status, 200);
            return { response, cookie: response.headers.get('set-cookie').split(';')[0], data: await response.json() };
        }
    };
}

async function authenticatedCookie(service) {
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'private-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    assert.equal(approval.status, 200);
    return approval.headers.get('set-cookie').split(';')[0];
}

test('PBaaS balance requests require fresh owner-bound premium access before calling RPC', async (t) => {
    t.mock.method(console, 'error', () => {});
    let active = false;
    let unavailable = false;
    const owners = [];
    const service = await fixture(t, {
        paymentRechecksEnabled: true, premiumCheckoutEnabled: true,
        premiumPaidOrderStore: { async getAccess(owner) {
            owners.push(owner);
            if (unavailable) throw new Error('Redis unavailable');
            return active ? { premiumActive: true, expiresAt: Date.now() + 120000, remainingSeconds: 120 }
                : { premiumActive: false, expiresAt: null, remainingSeconds: 0 };
        } }
    });
    assert.equal((await service.balanceRequest()).status, 401);
    const cookie = await authenticatedCookie(service);
    assert.equal((await service.balanceRequest(cookie)).status, 403);
    assert.equal(service.pbaasRequests.length, 0);
    assert.equal((await (await service.request('/premium-access', cookie)).json()).data.premiumActive, false);
    active = true;
    const permitted = await service.balanceRequest(cookie);
    assert.equal(permitted.status, 200);
    assert.equal(permitted.headers.get('cache-control'), 'no-store');
    assert.match((await permitted.json()).html, /No non-zero balances found/);
    assert.deepEqual([...new Set(owners)], ['i-test']);
    assert.equal(service.pbaasRequests.length, 1);
    active = false;
    assert.equal((await service.balanceRequest(cookie)).status, 403);
    unavailable = true;
    assert.equal((await service.balanceRequest(cookie)).status, 503);
    assert.equal(service.pbaasRequests.length, 1);
    service.setVerification(() => new Response(null, { status: 401 }));
    assert.equal((await service.balanceRequest(cookie)).status, 401);
    assert.equal(service.pbaasRequests.length, 1);
});

test('logging out during a premium access check prevents a balance lookup', async (t) => {
    let entered;
    let finish;
    const started = new Promise(resolve => { entered = resolve; });
    const pending = new Promise(resolve => { finish = resolve; });
    const service = await fixture(t, {
        paymentRechecksEnabled: true, premiumCheckoutEnabled: true,
        premiumPaidOrderStore: { getAccess() { entered(); return pending; } }
    });
    const cookie = await authenticatedCookie(service);
    const lookup = service.balanceRequest(cookie);
    await started;
    assert.equal((await service.request('/logout', cookie, 'POST')).status, 200);
    finish({ premiumActive: true, expiresAt: Date.now() + 120000, remainingSeconds: 120 });
    assert.equal((await lookup).status, 401);
    assert.equal(service.pbaasRequests.length, 0);
});

test('disabled premium flags or missing access storage cannot expose PBaaS balances', async (t) => {
    t.mock.method(console, 'error', () => {});
    for (const settings of [
        { premiumCheckoutEnabled: false, paymentRechecksEnabled: true },
        { premiumCheckoutEnabled: true, paymentRechecksEnabled: false },
        { premiumCheckoutEnabled: true, paymentRechecksEnabled: true }
    ]) {
        const service = await fixture(t, settings);
        const cookie = await authenticatedCookie(service);
        assert.equal((await service.balanceRequest(cookie)).status, 503);
        assert.equal(service.pbaasRequests.length, 0);
    }
});

test('QR login binds approval to the browser, verifies the token and supports logout', async (t) => {
    const { start, request, sockets, requests } = await fixture(t);
    const { response, cookie, data } = await start();
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    assert.match(response.headers.get('set-cookie'), /Secure/);
    assert.match(response.headers.get('set-cookie'), /SameSite=Strict/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(data.deepLink, 'i5jtwbp6zymeay9llnraglgjqgdrffsau4://login/test');
    assert.match(data.qrCode, /^data:image\/png/);
    assert.equal(sockets[0].url, 'wss://login.example/ws/awaitlogin/challenge-1');
    assert.equal((await request('/login-status/challenge-1')).status, 404);
    assert.equal((await request('/login-status/another', cookie)).status, 404);
    assert.equal((await (await request('/login-status/challenge-1', cookie)).json()).status, 'pending');

    await sockets[0].message(JSON.stringify({ JWT: 'private-token' }));
    assert.equal(requests[1].init.headers.Authorization, 'Bearer private-token');
    const approval = await request('/login-status/challenge-1', cookie);
    const result = await approval.json();
    assert.deepEqual(result.data, { name: 'Alice@', iaddress: 'i-test' });
    assert.ok(!JSON.stringify(result).includes('private-token'));
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    assert.notEqual(sessionCookie, cookie);
    assert.equal((await request('/verify-session', cookie)).status, 401);
    assert.equal((await request('/verify-session', sessionCookie)).status, 200);
    assert.equal((await request('/logout', sessionCookie, 'POST')).status, 200);
    assert.equal((await request('/verify-session', sessionCookie)).status, 401);
});

test('premium preview uses server pricing and returns no payment payload or service token', async (t) => {
    const invoices = [];
    const orders = new Map();
    let storageUnavailable = false;
    let identity = { name: 'Alice@', iaddress: 'i-test' };
    let priceCache = { cacheTimestampMs: Date.now(), outofsync: false, allCurrenciesFromBaskets: [
        { blockchain: 'VRSC', currencyReserve: { nativeCurrencyName: 'VRSC', nativeCurrencyBasePrice: 2 } }
    ] };
    const service = await fixture(t, {
        invoiceServiceToken: 'private-service-token',
        readPriceCache: async () => priceCache,
        premiumOrderStore: {
            async createPreview(order) {
                if (storageUnavailable) throw new Error('Storage unavailable');
                orders.set(order.orderId, order);
            },
            async get(orderId) { return orders.get(orderId); }
        },
        fetchImpl: async (url, init) => {
            if (url.endsWith('/login')) return Response.json({ success: true, data: {
                challengeID: 'challenge-1', deepLink: 'verusid://login/test'
            } });
            if (url.endsWith('/invoices')) {
                invoices.push(init);
                return Response.json({ success: true, data: {
                    orderId: JSON.parse(init.body).orderId,
                    recipient: 'i-recipient', signingIdentity: 'i-signer',
                    amountSatoshis: '5000000', currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV',
                    deepLink: 'private-payable-link', qrString: 'private-payable-qr', expiryHeight: 1000
                } });
            }
            return Response.json({ success: true, data: identity });
        }
    });
    assert.equal((await service.request('/premium-preview', null, 'POST')).status, 401);
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    const result = await (await service.request('/premium-preview', sessionCookie, 'POST')).json();
    const orderId = JSON.parse(invoices[0].body).orderId;
    assert.deepEqual(result.data, {
        orderId, status: 'preview', paymentMatching: 'unavailable',
        previewOnly: true, priceUsd: '0.10', durationDays: 2, amountVrsc: '0.05000000'
    });
    assert.equal(orders.get(orderId).iaddress, 'i-test');
    assert.equal(orders.get(orderId).amountSatoshis, '5000000');
    assert.equal(orders.get(orderId).invoice.qrString, 'private-payable-qr');
    assert.equal((await service.request(`/premium-orders/${orderId}`)).status, 401);
    const summary = await (await service.request(`/premium-orders/${orderId}`, sessionCookie)).json();
    assert.deepEqual(summary, result);
    assert.doesNotMatch(JSON.stringify(summary), /private-|invoice|i-recipient|i-signer/);
    identity = { name: 'Bob@', iaddress: 'i-other' };
    assert.equal((await service.request(`/premium-orders/${orderId}`, sessionCookie)).status, 404);
    identity = { name: 'Alice@', iaddress: 'i-test' };
    assert.equal((await service.request('/premium-orders/missing', sessionCookie)).status, 404);
    assert.equal(invoices[0].headers.Authorization, 'Bearer private-service-token');
    assert.equal(JSON.parse(invoices[0].body).amountVrsc, '0.05000000');
    assert.doesNotMatch(JSON.stringify(result), /private-|deepLink|qrString/);
    assert.equal((await service.request('/premium-preview', sessionCookie, 'POST')).status, 200);
    assert.equal(invoices.length, 1);
    assert.equal((await service.request('/premium-preview', sessionCookie, 'POST', { Origin: 'https://other.example' })).status, 403);
    t.mock.method(console, 'error', () => {});
    const time = Date.now();
    t.mock.method(Date, 'now', () => time + 121000);
    priceCache.outofsync = true;
    const staleResponse = await service.request('/premium-preview', sessionCookie, 'POST');
    assert.equal(staleResponse.status, 503);
    assert.match((await staleResponse.json()).error, /VRSC price cache is missing or older than five minutes/);
    assert.equal(invoices.length, 1);
    priceCache.outofsync = false;
    priceCache.cacheTimestampMs = Date.now();
    storageUnavailable = true;
    assert.equal((await service.request('/premium-preview', sessionCookie, 'POST')).status, 503);
    assert.equal(orders.size, 1);
    storageUnavailable = false;
    const retry = await (await service.request('/premium-preview', sessionCookie, 'POST')).json();
    assert.equal(retry.success, true);
    assert.equal(orders.size, 2);
    identity = { name: 'Bob@', iaddress: 'i-other' };
    const otherPreview = await (await service.request('/premium-preview', sessionCookie, 'POST')).json();
    assert.equal(otherPreview.success, true);
    assert.notEqual(otherPreview.data.orderId, retry.data.orderId);
    assert.equal(orders.get(otherPreview.data.orderId).iaddress, 'i-other');
    identity = { name: 'Alice@', iaddress: 'i-test' };
    await service.request('/logout', sessionCookie, 'POST');
    const restarted = await service.start();
    await service.sockets.at(-1).message(JSON.stringify({ JWT: 'another-token' }));
    const newApproval = await service.request('/login-status/challenge-1', restarted.cookie);
    const newCookie = newApproval.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await (await service.request(`/premium-orders/${orderId}`, newCookie)).json(), result);
});

test('tagged previews require v4 metadata and keep the signed reference private', async (t) => {
    t.mock.method(console, 'error', () => {});
    const tag = 'xA91QPpBrHZto92NCU5KEjCqRveS4dAPrf';
    const walletDeepLink = 'i5jtwbp6zymeay9llnraglgjqgdrffsau4://x-callback-url/i5jtwbp6zymeay9llnraglgjqgdrffsau4/test';
    for (const metadata of [
        { invoiceVersion: 4, paymentTag: tag },
        {},
        { invoiceVersion: 3, paymentTag: tag },
        { invoiceVersion: 4, paymentTag: 'invalid' }
    ]) {
        const saved = [];
        const qrInputs = [];
        let identityAddress = 'i-test';
        let qrFails = false;
        const service = await fixture(t, {
            taggedInvoicePreviews: true,
            invoiceServiceToken: 'private-service-token',
            readPriceCache: async () => ({
                cacheTimestampMs: Date.now(), allCurrenciesFromBaskets: [
                    { blockchain: 'VRSC', currencyReserve: { nativeCurrencyName: 'VRSC', nativeCurrencyBasePrice: 2 } }
                ]
            }),
            premiumOrderStore: {
                async createPreview(order) { saved.push(order); },
                async get(orderId) { return saved.find((order) => order.orderId === orderId); }
            },
            makeQrCode: async (value) => {
                if (qrFails) throw new Error('QR generation failed');
                qrInputs.push(value);
                return 'data:image/png;base64,test';
            },
            fetchImpl: async (url, init) => {
                if (url.endsWith('/login')) return Response.json({ success: true, data: {
                    challengeID: 'challenge-1', deepLink: 'verusid://login/test'
                } });
                if (url.endsWith('/invoices')) {
                    const body = JSON.parse(init.body);
                    assert.equal(body.invoiceVersion, 4);
                    return Response.json({ success: true, data: {
                        orderId: body.orderId, amountSatoshis: '5000000',
                        currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV',
                        recipient: 'i-recipient', signingIdentity: 'i-signer',
                        deepLink: walletDeepLink, qrString: 'private-payable-qr',
                        expiryHeight: 1000, ...metadata
                    } });
                }
                return Response.json({ success: true, data: { name: 'Alice@', iaddress: identityAddress } });
            }
        });
        const { cookie } = await service.start();
        await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
        const approval = await service.request('/login-status/challenge-1', cookie);
        const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
        const response = await service.request('/premium-preview', sessionCookie, 'POST');
        if (metadata.invoiceVersion === 4 && metadata.paymentTag === tag) {
            assert.equal(response.status, 200);
            const result = await response.json();
            assert.equal(result.data.previewOnly, true);
            assert.equal(result.data.paymentMatching, 'unavailable');
            assert.equal(result.data.walletTestAvailable, true);
            assert.doesNotMatch(JSON.stringify(result), /paymentTag|private-|qrString|deepLink/);
            assert.equal(saved[0].invoice.paymentTag, tag);
            const path = `/premium-orders/${saved[0].orderId}/wallet-test`;
            assert.equal((await service.request(path, null, 'POST')).status, 401);
            assert.equal((await service.request(path, sessionCookie, 'POST', { Origin: 'https://other.example' })).status, 403);
            const scanResponse = await service.request(path, sessionCookie, 'POST');
            assert.equal(scanResponse.headers.get('cache-control'), 'no-store');
            assert.deepEqual(await scanResponse.json(), { success: true, data: {
                orderId: saved[0].orderId, scanOnly: true, qrCode: 'data:image/png;base64,test'
            } });
            assert.equal(qrInputs.at(-1), walletDeepLink);
            assert.notEqual(qrInputs.at(-1), saved[0].invoice.qrString);
            assert.equal(saved[0].status, 'preview');
            identityAddress = 'i-other';
            assert.equal((await service.request(path, sessionCookie, 'POST')).status, 404);
            identityAddress = 'i-test';
            assert.equal((await service.request('/premium-orders/missing/wallet-test', sessionCookie, 'POST')).status, 404);
            saved[0].createdAt = Date.now() - 120001;
            assert.equal((await service.request(path, sessionCookie, 'POST')).status, 409);
            saved[0].createdAt = Date.now();
            saved[0].invoice.paymentTag = '';
            assert.equal((await service.request(path, sessionCookie, 'POST')).status, 409);
            saved[0].invoice.paymentTag = tag;
            const qrCount = qrInputs.length;
            for (const deepLink of ['', 'javascript:alert(1)', 'https://example.com/invoice']) {
                saved[0].invoice.deepLink = deepLink;
                assert.equal((await service.request(path, sessionCookie, 'POST')).status, 409);
            }
            assert.equal(qrInputs.length, qrCount);
            saved[0].invoice.deepLink = walletDeepLink;
            qrFails = true;
            assert.equal((await service.request(path, sessionCookie, 'POST')).status, 503);
        } else {
            assert.equal(response.status, 503);
            assert.equal(saved.length, 0);
        }
    }
});

test('transaction verification is owner-bound, server-to-server and read-only', async (t) => {
    t.mock.method(console, 'error', () => {});
    const orderId = `preview-${'a'.repeat(32)}`;
    const txid = 'ab'.repeat(32);
    const invoiceDeepLink = 'server-held-invoice';
    let owner = 'i-test';
    let failedLookup = false;
    let assessment = { txid, readOnly: true, premiumActivated: false, status: 'matched_confirmed',
        confirmations: 2, outputIndexes: [0], observedTip: 'cd'.repeat(32), privateField: 'must-not-leak' };
    const calls = [];
    const service = await fixture(t, {
        invoiceServiceToken: 'private-service-token',
        premiumOrderStore: {
            async get(id) {
                if (failedLookup) throw new Error('Storage failed');
                return id === orderId ? { iaddress: owner, invoice: { invoiceVersion: 4, deepLink: invoiceDeepLink } } : null;
            }
        },
        fetchImpl: async (url, init) => {
            if (url.endsWith('/login')) return Response.json({ success: true, data: {
                challengeID: 'challenge-1', deepLink: 'verusid://login/test'
            } });
            if (url.endsWith('/invoices/verify-transaction')) {
                calls.push(init);
                return Response.json({ success: true, data: assessment });
            }
            return Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } });
        }
    });
    const path = `/premium-orders/${orderId}/verify-transaction`;
    assert.equal((await service.request(path, null, 'POST', {}, { txid })).status, 401);
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    assert.equal((await service.request(path, sessionCookie, 'POST', {}, { txid: '../bad' })).status, 400);
    assert.equal((await service.request(path, sessionCookie, 'POST', {}, { txid, invoiceDeepLink: 'browser-override' })).status, 400);
    assert.equal((await service.request(path, sessionCookie, 'POST', { Origin: 'https://other.example' }, { txid })).status, 403);
    owner = 'i-other';
    assert.equal((await service.request(path, sessionCookie, 'POST', {}, { txid })).status, 404);
    assert.equal(calls.length, 0);
    owner = 'i-test';
    const response = await service.request(path, sessionCookie, 'POST', {}, { txid });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.data.readOnly, true);
    assert.equal(result.data.premiumActivated, false);
    assert.equal(result.data.confirmations, 2);
    assert.doesNotMatch(JSON.stringify(result), /private-|must-not-leak|server-held/);
    assert.deepEqual(JSON.parse(calls[0].body), { txid, invoiceDeepLink });
    assert.equal(calls[0].headers.Authorization, 'Bearer private-service-token');
    assessment = { ...assessment, premiumActivated: true };
    assert.equal((await service.request(path, sessionCookie, 'POST', {}, { txid })).status, 503);
    assessment = { ...assessment, premiumActivated: false, confirmations: 0 };
    assert.equal((await service.request(path, sessionCookie, 'POST', {}, { txid })).status, 503);
    failedLookup = true;
    assert.equal((await service.request(path, sessionCookie, 'POST', {}, { txid })).status, 503);
});

test('payment tracking freshly verifies owner-bound invoices and saves only confirmed observations', async (t) => {
    t.mock.method(console, 'error', () => {});
    const orderId = `preview-${'b'.repeat(32)}`;
    const txid = 'ab'.repeat(32);
    const order = { orderId, iaddress: 'i-test', status: 'preview', paymentMatching: 'unavailable',
        currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV', amountSatoshis: '5000000',
        invoice: { invoiceVersion: 4, deepLink: 'private-invoice' } };
    let assessment = { txid, readOnly: true, premiumActivated: false, status: 'matched_confirmed',
        confirmations: 2, outputIndexes: [1], blockHash: 'cd'.repeat(32), blockHeight: 150, observedTip: 'ef'.repeat(32) };
    let saved;
    let latestCheck = null;
    let failure;
    let writes = 0;
    let verificationCalls = 0;
    const service = await fixture(t, {
        invoiceServiceToken: 'private-token',
        premiumOrderStore: {
            async get(id) { return id === orderId ? order : null; },
            async recordConfirmedPayment(storedOrder, data) {
                assert.equal(storedOrder, order);
                assert.equal(data.status, 'matched_confirmed');
                if (failure) throw failure;
                writes++;
                const created = !saved;
                saved ??= { ...data, orderId, iaddress: order.iaddress, previewOnly: true, premiumActivated: false,
                    status: 'observed_confirmed', outputIndex: 1, recordedAt: Date.now(), privateField: 'must-not-leak' };
                return { created, record: saved };
            },
            async getPaymentObservation() { return saved ?? null; },
            async getPaymentRecheck() { return latestCheck; }
        },
        fetchImpl: async (url, init) => {
            if (url.endsWith('/login')) return Response.json({ success: true, data: {
                challengeID: 'challenge-1', deepLink: 'verusid://login/test'
            } });
            if (url.endsWith('/invoices/verify-transaction')) {
                verificationCalls++;
                assert.deepEqual(JSON.parse(init.body), { txid, invoiceDeepLink: 'private-invoice' });
                return Response.json({ success: true, data: assessment });
            }
            return Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } });
        }
    });
    const path = `/premium-orders/${orderId}/track-transaction`;
    const getPath = `/premium-orders/${orderId}/payment-observation`;
    assert.equal((await service.request(path, null, 'POST', {}, { txid })).status, 401);
    assert.equal((await service.request(getPath)).status, 401);
    async function logIn() {
        const { cookie } = await service.start();
        await service.sockets.at(-1).message(JSON.stringify({ JWT: 'valid-token' }));
        const approval = await service.request('/login-status/challenge-1', cookie);
        return approval.headers.get('set-cookie').split(';')[0];
    }
    const cookie = await logIn();
    assert.deepEqual((await (await service.request(getPath, cookie)).json()).data, {
        recorded: false, observation: null, latestCheck: null, automaticRechecksEnabled: false
    });
    assert.equal((await service.request(path, cookie, 'POST', {}, { txid, confirmations: 99 })).status, 400);
    assert.equal((await service.request(path, cookie, 'POST', { Origin: 'https://other.example' }, { txid })).status, 403);
    order.iaddress = 'i-other';
    assert.equal((await service.request(path, cookie, 'POST', {}, { txid })).status, 404);
    assert.equal((await service.request(getPath, cookie)).status, 404);
    assert.equal(verificationCalls, 0);
    order.iaddress = 'i-test';
    const valid = { ...assessment };
    for (const status of ['not_found', 'not_matched', 'ambiguous', 'matched_unconfirmed', 'orphaned', 'before_invoice', 'expired']) {
        assessment = { ...valid, status, confirmations: ['before_invoice', 'expired'].includes(status) ? 2 : 0,
            outputIndexes: ['not_found', 'not_matched'].includes(status) ? [] : status === 'ambiguous' ? [0, 1] : [1] };
        assert.equal((await service.request(path, cookie, 'POST', {}, { txid })).status, 409);
        assert.equal(writes, 0);
    }
    assessment = { ...valid, blockHash: null };
    assert.equal((await service.request(path, cookie, 'POST', {}, { txid })).status, 503);
    assessment = valid;
    assert.equal((await service.request(`/premium-orders/${orderId}/verify-transaction`, cookie, 'POST', {}, { txid })).status, 200);
    assert.equal(writes, 0);
    const first = await (await service.request(path, cookie, 'POST', {}, { txid })).json();
    assert.equal(first.data.created, true);
    assert.equal(first.data.observation.premiumActivated, false);
    assert.doesNotMatch(JSON.stringify(first), /private-|must-not-leak|i-test/);
    const retry = await (await service.request(path, cookie, 'POST', {}, { txid })).json();
    assert.equal(retry.data.created, false);
    assert.deepEqual(retry.data.observation, first.data.observation);
    latestCheck = { orderId, txid, outputIndex: 1, checkedAt: Date.now(), status: 'orphaned',
        confirmations: 0, observedTip: 'ef'.repeat(32), blockHash: null, blockHeight: null, blockChanged: null };
    const monitored = await (await service.request(getPath, cookie)).json();
    assert.deepEqual(monitored.data.latestCheck, latestCheck);
    assert.equal(monitored.data.automaticRechecksEnabled, false);
    assert.equal(monitored.data.observation.confirmations, 2);
    failure = new PaymentTrackingConflict('This output is already recorded.');
    assert.equal((await service.request(path, cookie, 'POST', {}, { txid })).status, 409);
    failure = new Error('Redis unavailable');
    assert.equal((await service.request(path, cookie, 'POST', {}, { txid })).status, 503);
    await service.request('/logout', cookie, 'POST');
    assert.equal((await service.request(getPath, cookie)).status, 401);
    const restoredCookie = await logIn();
    const restored = await (await service.request(getPath, restoredCookie)).json();
    assert.equal(restored.data.recorded, true);
    assert.deepEqual(restored.data.observation, first.data.observation);
});

test('logging out while a payment is being verified prevents recording it', async (t) => {
    const orderId = `preview-${'b'.repeat(32)}`;
    const txid = 'ab'.repeat(32);
    let finish;
    let started;
    const pending = new Promise(resolve => { finish = resolve; });
    const verifying = new Promise(resolve => { started = resolve; });
    let writes = 0;
    const service = await fixture(t, {
        invoiceServiceToken: 'private-token',
        premiumOrderStore: {
            async get() { return { orderId, iaddress: 'i-test', invoice: { invoiceVersion: 4, deepLink: 'private-invoice' } }; },
            async recordConfirmedPayment() { writes++; }
        },
        fetchImpl: async url => {
            if (url.endsWith('/login')) return Response.json({ success: true, data: {
                challengeID: 'challenge-1', deepLink: 'verusid://login/test'
            } });
            if (url.endsWith('/invoices/verify-transaction')) {
                started();
                return pending;
            }
            return Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } });
        }
    });
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    const saving = service.request(`/premium-orders/${orderId}/track-transaction`, sessionCookie, 'POST', {}, { txid });
    await verifying;
    await service.request('/logout', sessionCookie, 'POST');
    finish(Response.json({ success: true, data: { txid, readOnly: true, premiumActivated: false,
        status: 'matched_confirmed', confirmations: 2, outputIndexes: [1], blockHash: 'cd'.repeat(32),
        blockHeight: 150, observedTip: 'ef'.repeat(32) } }));
    assert.equal((await saving).status, 401);
    assert.equal(writes, 0);
});

test('account balance uses the verified i-address on VRSC and accepts real zero balances', async (t) => {
    const timeout = t.mock.method(AbortSignal, 'timeout');
    const service = await fixture(t);
    assert.equal((await service.request('/balance')).status, 401);
    assert.equal(service.requests.length, 0);
    const { cookie } = await service.start();
    assert.equal((await service.request('/balance', cookie)).status, 401);
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    const response = await service.request('/balance?iaddress=someone-else', sessionCookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { success: true, data: { balance: 12.34567891 } });
    const rpcRequest = service.requests.at(-1);
    assert.equal(rpcRequest.url, 'https://rpc.example/api/vrsc/addressindex/getaddressbalance/i-test');
    assert.ok(rpcRequest.init.signal instanceof AbortSignal);
    assert.equal(timeout.mock.calls.find(call => call.result === rpcRequest.init.signal).arguments[0], 10000);
    const sessionRequest = service.requests.find(request => request.url.endsWith('/verify-session'));
    assert.equal(timeout.mock.calls.find(call => call.result === sessionRequest.init.signal).arguments[0], 5000);
    assert.equal(rpcRequest.init.headers, undefined);
    for (const currencybalance of [{}, { otherCurrency: 10 }, { i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV: 0 }]) {
        service.setBalance(() => Response.json({ result: { currencybalance } }));
        assert.deepEqual(await (await service.request('/balance', sessionCookie)).json(),
            { success: true, data: { balance: 0 } });
    }
    service.setVerification(() => new Response(null, { status: 401 }));
    const count = service.requests.length;
    assert.equal((await service.request('/balance', sessionCookie)).status, 401);
    assert.equal(service.requests.length, count + 1);
});

test('payable checkout is flagged, owner-bound, durable before exposure, and excludes preview payment submission', async t => {
    const orders = new Map();
    const qrInputs = [];
    let invoices = 0;
    let owner = 'i-test';
    let unexpired = false;
    let resumable = false;
    const paidStore = {
        async get(id) { return orders.get(id) ?? null; },
        async prepare(order) { if (!orders.has(order.orderId)) orders.set(order.orderId, order); return orders.get(order.orderId); },
        async saveIssued(order) { if (!orders.get(order.orderId)?.invoice) orders.set(order.orderId, order); return orders.get(order.orderId); },
        async recordCandidate(order, assessment) {
            const saved = { ...order, candidate: { txid: assessment.txid, outputIndex: 1 } };
            orders.set(order.orderId, saved); return saved;
        },
        async getAccount() { return { premiumActive: false, expiresAt: null, remainingSeconds: 0,
            hasUnexpiredSubscription: unexpired, subscriptionEndsAt: null, history: [],
            pendingOrders: resumable ? [{ resumable: true }] : [] }; }
    };
    const service = await fixture(t, {
        premiumCheckoutEnabled: true, paymentRechecksEnabled: true,
        invoiceServiceToken: 'private-token', premiumPaidOrderStore: paidStore,
        readPriceCache: async () => ({ cacheTimestampMs: Date.now(), allCurrenciesFromBaskets: [
            { blockchain: 'VRSC', currencyReserve: { nativeCurrencyName: 'VRSC', nativeCurrencyBasePrice: 2 } }
        ] }),
        makeQrCode: async value => { qrInputs.push(value); return 'data:image/png;base64,test'; },
        fetchImpl: async (url, init) => {
            if (url.endsWith('/login')) return Response.json({ success: true, data: { challengeID: 'challenge-1', deepLink: 'verusid://login/test' } });
            if (url.endsWith('/invoices')) {
                invoices++;
                const { orderId, invoiceVersion } = JSON.parse(init.body);
                assert.equal(invoiceVersion, 4);
                assert.equal(orders.get(orderId).invoice, null);
                return Response.json({ success: true, data: { orderId, amountSatoshis: '5000000',
                    currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV', invoiceVersion: 4,
                    paymentTag: `x${'a'.repeat(33)}`, recipient: 'i-recipient', signingIdentity: 'i-signer',
                    deepLink: `i${'a'.repeat(33)}://x-callback-url/i${'b'.repeat(33)}/invoice`, expiryHeight: 200 } });
            }
            if (url.endsWith('/invoices/verify-transaction')) return Response.json({ success: true, data: {
                txid: JSON.parse(init.body).txid, readOnly: true, premiumActivated: false, status: 'matched_unconfirmed',
                confirmations: 0, outputIndexes: [1], observedTip: 'cd'.repeat(32)
            } });
            return Response.json({ success: true, data: { name: 'Alice@', iaddress: owner } });
        }
    });
    assert.equal((await service.request('/premium-checkout', null, 'POST', {}, { requestId: 'a'.repeat(32) })).status, 401);
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    const requestId = 'a'.repeat(32);
    assert.equal((await service.request('/premium-checkout', sessionCookie, 'POST', {}, { requestId, amountVrsc: '0.00000001' })).status, 400);
    assert.equal((await service.request('/premium-checkout', sessionCookie, 'POST', { Origin: 'https://other.example' }, { requestId })).status, 403);
    const first = await (await service.request('/premium-checkout', sessionCookie, 'POST', {}, { requestId })).json();
    assert.equal(first.data.payable, true);
    assert.equal(first.data.minimumConfirmations, 6);
    assert.doesNotMatch(JSON.stringify(first), /private-token|deepLink|paymentTag|i-signer/);
    await service.request('/premium-checkout', sessionCookie, 'POST', {}, { requestId });
    assert.equal(invoices, 1);
    const orderId = first.data.orderId;
    assert.equal(orders.has(orderId), true);
    const qrResponse = await service.request(`/premium-paid-orders/${orderId}/invoice`, sessionCookie, 'POST');
    assert.equal(qrResponse.status, 200);
    assert.equal(qrInputs.at(-1), orders.get(orderId).invoice.deepLink);
    const txid = 'ab'.repeat(32);
    const submitted = await service.request(`/premium-paid-orders/${orderId}/submit-payment`, sessionCookie, 'POST', {}, { txid });
    assert.equal(submitted.status, 200);
    assert.equal((await (await service.request('/premium-account', sessionCookie)).json()).data.premiumActive, false);
    assert.equal((await service.request(`/premium-paid-orders/${orderId}/invoice`, sessionCookie, 'POST')).status, 409);
    assert.equal((await service.request(`/premium-paid-orders/preview-${requestId}/submit-payment`, sessionCookie, 'POST', {}, { txid })).status, 404);
    unexpired = true;
    assert.equal((await service.request('/premium-checkout', sessionCookie, 'POST', {}, { requestId: 'b'.repeat(32) })).status, 409);
    assert.equal((await service.request('/premium-checkout', sessionCookie, 'POST', {}, { requestId })).status, 200);
    assert.equal(invoices, 1);
    unexpired = false;
    resumable = true;
    assert.equal((await service.request('/premium-checkout', sessionCookie, 'POST', {}, { requestId: 'b'.repeat(32) })).status, 409);
    owner = 'i-other';
    assert.equal((await service.request(`/premium-paid-orders/${orderId}`, sessionCookie)).status, 404);
    assert.equal((await service.request(`/premium-paid-orders/${orderId}/invoice`, sessionCookie, 'POST')).status, 404);

    const disabled = await fixture(t, { premiumCheckoutEnabled: false, paymentRechecksEnabled: true });
    const login = await disabled.start();
    await disabled.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approved = await disabled.request('/login-status/challenge-1', login.cookie);
    const disabledCookie = approved.headers.get('set-cookie').split(';')[0];
    assert.equal((await disabled.request('/premium-checkout', disabledCookie, 'POST', {}, { requestId })).status, 503);
    assert.equal((await (await disabled.request('/premium-account', disabledCookie)).json()).data.checkoutAvailable, false);
});

test('balance service failures and malformed amounts are errors, never zero balances', async (t) => {
    t.mock.method(console, 'error', () => {});
    const service = await fixture(t);
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    for (const response of [
        new Response(null, { status: 502 }),
        new Response('invalid JSON'),
        Response.json({ error: { message: 'RPC failed' }, result: { currencybalance: {} } }),
        Response.json({}),
        Response.json({ result: { currencybalance: [] } }),
        ...[null, -1, '12.3'].map((amount) => Response.json({
            result: { currencybalance: { i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV: amount } }
        }))
    ]) {
        service.setBalance(() => response);
        const result = await service.request('/balance', sessionCookie);
        assert.equal(result.status, 503);
        assert.deepEqual(await result.json(), { success: false, error: 'VRSC balance unavailable. Please try again.' });
    }
    service.setBalance(() => { throw new DOMException('Timed out', 'TimeoutError'); });
    assert.equal((await service.request('/balance', sessionCookie)).status, 503);
    assert.equal((await service.request('/verify-session', sessionCookie)).status, 200);
});

test('named Verus links still work and chain-ID links are passed unchanged to QR generation', async (t) => {
    for (const deepLink of ['verusid://login/test', 'i5jtwbp6zymeay9llnraglgjqgdrffsau4://login/test']) {
        let qrInput;
        const service = await fixture(t, {
            fetchImpl: async () => Response.json({ success: true, data: { challengeID: 'challenge-1', deepLink } }),
            makeQrCode: async (value) => { qrInput = value; return 'data:image/png;base64,test'; }
        });
        const { data } = await service.start();
        assert.equal(qrInput, deepLink);
        assert.equal(data.deepLink, deepLink);
    }
});

test('invalid approval is never accepted as a login', async (t) => {
    t.mock.method(console, 'error', () => {});
    const service = await fixture(t);
    const { cookie } = await service.start();
    service.setVerification(() => new Response(null, { status: 401 }));
    await service.sockets[0].message(JSON.stringify({ JWT: 'invalid' }));
    assert.equal((await (await service.request('/login-status/challenge-1', cookie)).json()).status, 'error');
    assert.equal((await service.request('/verify-session', cookie)).status, 401);
});

test('malformed approval and closed connections surface login errors', async (t) => {
    t.mock.method(console, 'error', () => {});
    const service = await fixture(t);
    let { cookie } = await service.start();
    await service.sockets[0].message('invalid JSON');
    assert.equal((await (await service.request('/login-status/challenge-1', cookie)).json()).status, 'error');
    ({ cookie } = await service.start());
    service.sockets[1].close();
    assert.match((await (await service.request('/login-status/challenge-1', cookie)).json()).error, /closed before approval/);
});

test('expired challenges cannot claim an approval and expired sessions cannot be restored', async (t) => {
    const service = await fixture(t);
    const { cookie } = await service.start();
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 2 * 60 * 1000 + 1);
    assert.equal((await service.request('/login-status/challenge-1', cookie)).status, 404);
    t.mock.restoreAll();
    const next = await service.start();
    await service.sockets[1].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', next.cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    t.mock.method(Date, 'now', () => now + 25 * 60 * 60 * 1000);
    assert.equal((await service.request('/verify-session', sessionCookie)).status, 401);
});

test('session revocation is enforced and verification outages do not silently authenticate', async (t) => {
    t.mock.method(console, 'error', () => {});
    const service = await fixture(t);
    const { cookie } = await service.start();
    await service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    const approval = await service.request('/login-status/challenge-1', cookie);
    const sessionCookie = approval.headers.get('set-cookie').split(';')[0];
    service.setVerification(() => new Response(null, { status: 503 }));
    assert.equal((await service.request('/verify-session', sessionCookie)).status, 503);
    service.setVerification(() => new Response(null, { status: 401 }));
    assert.equal((await service.request('/verify-session', sessionCookie)).status, 401);
    assert.equal((await service.request('/verify-session', sessionCookie)).status, 401);
});

test('logging out during verification cannot approve a cancelled challenge', async (t) => {
    const service = await fixture(t);
    const { cookie } = await service.start();
    let finish;
    service.setVerification(() => new Promise((resolve) => { finish = resolve; }));
    const pending = service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    await service.request('/logout', cookie, 'POST');
    finish(Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } }));
    await pending;
    assert.equal((await service.request('/login-status/challenge-1', cookie)).status, 404);
});

test('a socket closing after delivering a token does not cancel server-side verification', async (t) => {
    const service = await fixture(t);
    const { cookie } = await service.start();
    let finish;
    service.setVerification(() => new Promise((resolve) => { finish = resolve; }));
    const pending = service.sockets[0].message(JSON.stringify({ JWT: 'valid-token' }));
    service.sockets[0].close();
    finish(Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } }));
    await pending;
    const result = await (await service.request('/login-status/challenge-1', cookie)).json();
    assert.equal(result.status, 'approved');
});

test('missing configuration and unsafe challenges fail explicitly; cross-origin changes are rejected', async (t) => {
    t.mock.method(console, 'error', () => {});
    const unconfigured = await fixture(t, { apiUrl: '', wsUrl: '' });
    assert.equal((await unconfigured.request('/login', null, 'POST')).status, 503);
    const unsafe = await fixture(t, { fetchImpl: async () => Response.json({
        data: { challengeID: 'challenge', deepLink: 'javascript:alert(1)' }
    }) });
    assert.equal((await unsafe.request('/login', null, 'POST')).status, 502);
    assert.equal((await unsafe.request('/login', null, 'POST', { Origin: 'https://another.example' })).status, 403);
});
