import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import express from 'express';
import { createVerusLoginRouter } from './verusLogin.js';

async function fixture(t, options = {}) {
    const sockets = [];
    const requests = [];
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
    app.use('/auth', createVerusLoginRouter({
        apiUrl: 'https://login.example/api',
        wsUrl: 'wss://login.example/ws',
        rpcBaseUrl: 'https://rpc.example/api/',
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
    }));
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}/auth`;
    const request = (path, cookie, method = 'GET', headers = {}) => fetch(`${base}${path}`, {
        method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers }
    });
    return {
        sockets, requests, request,
        setVerification(value) { verification = value; },
        setBalance(value) { balance = value; },
        async start() {
            const response = await request('/login', null, 'POST');
            assert.equal(response.status, 200);
            return { response, cookie: response.headers.get('set-cookie').split(';')[0], data: await response.json() };
        }
    };
}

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

test('account balance uses the verified i-address on VRSC and accepts real zero balances', async (t) => {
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
