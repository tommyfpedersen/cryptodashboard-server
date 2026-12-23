import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../../public/verus-login.js', import.meta.url), 'utf8');

function setup(responses) {
    const elements = new Map();
    const timers = new Map();
    const requests = [];
    let timerId = 0;
    const document = {
        getElementById(id) {
            if (!elements.has(id)) {
                const events = {};
                elements.set(id, {
                    hidden: true, open: false, textContent: '', disabled: false,
                    addEventListener(name, listener) { events[name] = listener; },
                    async fire(name) { await events[name]?.(); },
                    showModal() { this.open = true; },
                    close() { this.open = false; events.close?.(); }
                });
            }
            return elements.get(id);
        }
    };
    runInNewContext(source, {
        document, AbortController, Date, encodeURIComponent,
        console: { error() {} },
        setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; },
        clearTimeout(id) { timers.delete(id); },
        fetch: async (url, options) => {
            requests.push({ url, options });
            const response = responses.shift();
            assert.ok(response, `Unexpected request: ${url}`);
            return response;
        }
    });
    return { element: (id) => document.getElementById(`verus-${id}`), timers, requests };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const challenge = () => Response.json({ success: true, qrCode: 'data:image/png;base64,test', deepLink: 'verusid://login/test', challengeID: 'challenge' });

test('login UI shows the QR flow, verified identity and logout without storing tokens', async () => {
    const ui = setup([
        new Response(null, { status: 401 }), challenge(),
        Response.json({ success: true, status: 'pending' }),
        Response.json({ success: true, status: 'approved', data: { name: 'Alice@', iaddress: 'i-test' } }),
        Response.json({ success: true, data: { balance: 12.34567891 } }),
        Response.json({ success: true })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    await tick();
    assert.equal(ui.element('login-dialog').open, true);
    assert.equal(ui.element('login-qr').hidden, false);
    assert.equal(ui.element('login-link').href, 'verusid://login/test');
    await [...ui.timers.values()][0]();
    assert.equal(ui.element('login-button').textContent, 'Alice@');
    assert.equal(ui.element('logout-button').hidden, false);
    assert.equal(ui.element('login-dialog').open, false);
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('login-dialog').open, true);
    assert.equal(ui.element('login-view').hidden, true);
    assert.equal(ui.element('account-view').hidden, false);
    assert.equal(ui.element('account-name').textContent, 'Alice@');
    assert.equal(ui.element('account-address').textContent, 'i-test');
    assert.equal(ui.element('account-balance').textContent, 'Balance: 12.34567891 VRSC');
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.element('logout-button').hidden, true);
    assert.equal(ui.element('login-button').textContent, 'Login with your VerusID');
    assert.equal(ui.element('account-balance').hidden, true);
    assert.equal(ui.element('account-balance').textContent, '');
    assert.deepEqual(ui.requests.map((request) => request.url), [
        '/auth/verify-session', '/auth/login', '/auth/login-status/challenge',
        '/auth/login-status/challenge', '/auth/balance', '/auth/logout'
    ]);
});

test('restored identity opens the account overlay without requesting a new login', async () => {
    const ui = setup([
        Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } }),
        Response.json({ success: true, data: { balance: 0 } }),
        Response.json({ success: true, data: { balance: 0.00000001 } })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('login-title').textContent, 'Your account');
    assert.equal(ui.element('account-view').hidden, false);
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.element('account-balance').textContent, 'Balance: 0 VRSC');
    await ui.element('login-close').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.element('login-button').textContent, 'Alice@');
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('account-balance').textContent, 'Balance: 0.00000001 VRSC');
});

test('failed logout stays visible in the account overlay and preserves identity for retry', async () => {
    const ui = setup([
        Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } }),
        Response.json({ success: true, data: { balance: 10 } }),
        Response.json({ success: false, error: 'Logout unavailable.' }, { status: 503 }),
        Response.json({ success: true })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, true);
    assert.equal(ui.element('account-status').textContent, 'Logout unavailable.');
    assert.equal(ui.element('login-button').textContent, 'Alice@');
    assert.equal(ui.element('logout-button').disabled, false);
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
});

test('balance failures stay visible without blocking account logout', async () => {
    const ui = setup([
        Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } }),
        Response.json({ success: false, error: 'VRSC balance unavailable. Please try again.' }, { status: 503 }),
        Response.json({ success: true })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('account-balance').textContent, 'VRSC balance unavailable. Please try again.');
    assert.equal(ui.element('login-button').textContent, 'Alice@');
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
});

test('closing the account dialog cancels its balance lookup and ignores late results', async () => {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    const ui = setup([
        Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } }),
        pending,
        Response.json({ success: true, data: { balance: 2 } })
    ]);
    await tick();
    const firstOpen = ui.element('login-button').fire('click');
    assert.equal(ui.element('account-balance').textContent, 'Loading VRSC balance...');
    const signal = ui.requests[1].options.signal;
    await ui.element('login-close').fire('click');
    assert.equal(signal.aborted, true);
    await ui.element('login-button').fire('click');
    finish(Response.json({ success: true, data: { balance: 99 } }));
    await firstOpen;
    assert.equal(ui.element('account-balance').textContent, 'Balance: 2 VRSC');
});

test('verification outage still allows clearing the session from the overlay', async () => {
    const ui = setup([
        Response.json({ success: false, error: 'Verification unavailable.' }, { status: 503 }),
        Response.json({ success: true })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('account-view').hidden, false);
    assert.equal(ui.element('account-status').textContent, 'Verification unavailable.');
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.element('logout-button').hidden, true);
});

test('closing the login dialog cancels polling', async () => {
    const ui = setup([new Response(null, { status: 401 }), challenge(), Response.json({ success: true, status: 'pending' })]);
    await tick();
    await ui.element('login-button').fire('click');
    await tick();
    const signal = ui.requests[1].options.signal;
    await ui.element('login-close').fire('click');
    assert.equal(signal.aborted, true);
    assert.equal(ui.timers.size, 0);
    assert.equal(ui.element('login-button').disabled, false);
});

test('login errors are visible and do not leave a usable stale QR code', async () => {
    const ui = setup([
        new Response(null, { status: 401 }), challenge(),
        Response.json({ success: true, status: 'error', error: 'Login verification failed.' })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    await tick();
    assert.equal(ui.element('login-status').textContent, 'Login verification failed.');
    assert.equal(ui.element('login-qr').hidden, true);
    assert.equal(ui.element('login-retry').hidden, false);
});
