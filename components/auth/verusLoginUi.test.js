import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

const source = await readFile(new URL('../../public/verus-login.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const identity = () => Response.json({ success: true, data: { name: 'Alice@', iaddress: 'i-test' } });
const balance = () => Response.json({ success: true, data: { balance: 0 } });
const account = (overrides = {}) => Response.json({ success: true, data: {
    premiumActive: false, expiresAt: null, remainingSeconds: 0, checkoutAvailable: true,
    minimumConfirmations: 6, subscriptionEndsAt: null, hasUnexpiredSubscription: false, history: [], pendingOrders: [],
    ...overrides
} });

function setup(responses, { premiumAccount = () => account() } = {}) {
    const elements = new Map();
    const timers = new Map();
    const requests = [];
    let timerId = 0;
    function element() {
        const events = {};
        let text = '';
        return {
            hidden: true, open: false, disabled: false, value: '', children: [],
            get textContent() { return text + this.children.map(child => child.textContent).join(''); },
            set textContent(value) { text = value; this.children = []; },
            appendChild(child) { this.children.push(child); },
            replaceChildren(...children) { text = ''; this.children = children; },
            removeAttribute(name) { delete this[name]; },
            addEventListener(name, listener) { events[name] = listener; },
            async fire(name) { await events[name]?.({ preventDefault() {} }); },
            showModal() { this.open = true; },
            close() { this.open = false; events.close?.(); }
        };
    }
    const document = {
        dispatchEvent() { return true; },
        createElement: element,
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        }
    };
    runInNewContext(source, {
        document, Event, AbortController, Date, encodeURIComponent, crypto: webcrypto,
        console: { error() {} },
        setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; },
        clearTimeout(id) { timers.delete(id); },
        fetch: async (url, options) => {
            if (url === '/auth/premium-account') return premiumAccount();
            requests.push({ url, options });
            const response = responses.shift();
            assert.ok(response, `Unexpected request: ${url}`);
            return typeof response === 'function' ? response(url, options) : response;
        }
    });
    return { element: id => document.getElementById(`verus-${id}`), timers, requests };
}

test('login QR flow, verified identity, balance and logout remain available', async () => {
    const ui = setup([
        new Response(null, { status: 401 }),
        Response.json({ success: true, qrCode: 'data:image/png;base64,test', deepLink: 'verusid://login/test', challengeID: 'challenge' }),
        Response.json({ success: true, status: 'pending' }),
        Response.json({ success: true, status: 'approved', data: { name: 'Alice@', iaddress: 'i-test' } }),
        balance(), Response.json({ success: true })
    ]);
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('login-qr').hidden, false);
    assert.equal(ui.element('login-link').href, 'verusid://login/test');
    await [...ui.timers.values()][0]();
    assert.equal(ui.element('login-button').textContent, 'Alice@');
    assert.equal(ui.element('login-dialog').open, false);
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('account-balance').textContent, 'Balance: 0 VRSC');
    assert.equal(ui.element('account-view').hidden, false);
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.element('logout-button').hidden, true);
    assert.equal(ui.element('account-balance').textContent, '');
});

test('renewal is shown only for expired subscriptions, not active, paused or scheduled time', async () => {
    const endsAt = Date.now() + 170374000;
    for (const [premiumActive, hasUnexpiredSubscription, historyStatus, expectBuy] of [
        [true, true, 'active', false], [false, true, 'suspended', false],
        [false, true, 'scheduled', false], [false, false, 'expired', true]
    ]) {
        const entry = { orderId: `paid-${'a'.repeat(32)}`, priceUsd: '0.10', amountVrsc: '0.05000000',
            startsAt: endsAt - 172800000, endsAt, status: historyStatus };
        const ui = setup([identity(), balance()], { premiumAccount: () => account({
            premiumActive, hasUnexpiredSubscription, subscriptionEndsAt: endsAt,
            expiresAt: premiumActive ? endsAt : null, remainingSeconds: premiumActive ? 170374 : 0, history: [entry]
        }) });
        await tick();
        await ui.element('login-button').fire('click');
        assert.equal(ui.element('checkout-button').hidden, !expectBuy);
        assert.equal(ui.element('subscription-history').children.length, 1);
        assert.match(ui.element('subscription-history').textContent, /\$0.10.*0.05000000 VRSC/);
        if (premiumActive) assert.match(ui.element('premium-access-status').textContent, /1 day, 23 hours, 19 minutes/);
        if (hasUnexpiredSubscription && !premiumActive) assert.match(ui.element('premium-access-status').textContent, /no new payment is needed/);
        if (!expectBuy) {
            await ui.element('checkout-button').fire('click');
            assert.equal(ui.requests.length, 2);
        }
    }
});

test('pending payments can be resumed after login without creating another invoice', async () => {
    const orderId = `paid-${'a'.repeat(32)}`;
    const txid = 'ab'.repeat(32);
    const order = { orderId, payable: true, priceUsd: '0.10', durationDays: 2, minimumConfirmations: 6,
        amountVrsc: '0.05000000', candidate: { txid, outputIndex: 1 }, latestCheck: null, resumable: true };
    const ui = setup([identity(), balance(), Response.json({ success: true, data: order })],
        { premiumAccount: () => account({ pendingOrders: [order] }) });
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('checkout-button').hidden, true);
    await ui.element('pending-orders').children[0].children[1].fire('click');
    assert.equal(ui.requests.at(-1).url, `/auth/premium-paid-orders/${orderId}`);
    assert.equal(ui.element('paid-transaction-id').value, txid);
    assert.match(ui.element('paid-status').textContent, /Do not pay again/);
    assert.match(ui.element('paid-status').textContent, /Awaiting automatic verification and 6 confirmations/);
    assert.equal(ui.requests.some(request => request.url === '/auth/premium-checkout'), false);
});

test('expired accounts can buy and submitted payments disappear into history after activation', async () => {
    let orderId;
    let granted = false;
    const txid = 'ab'.repeat(32);
    const summary = candidate => ({ orderId, payable: true, priceUsd: '0.10', durationDays: 2, minimumConfirmations: 6,
        amountVrsc: '0.05000000', candidate: candidate ? { txid, outputIndex: 1 } : null, latestCheck: null });
    const ui = setup([identity(), balance(),
        (url, options) => {
            assert.equal(url, '/auth/premium-checkout');
            orderId = `paid-${JSON.parse(options.body).requestId}`;
            return Response.json({ success: true, data: summary(false) });
        },
        (url, options) => {
            assert.equal(url, `/auth/premium-paid-orders/${orderId}/submit-payment`);
            assert.deepEqual(JSON.parse(options.body), { txid });
            granted = true;
            return Response.json({ success: true, data: summary(true) });
        }
    ], { premiumAccount: () => granted ? account({
        premiumActive: true, hasUnexpiredSubscription: true, subscriptionEndsAt: Date.now() + 172800000,
        expiresAt: Date.now() + 172800000, remainingSeconds: 172800,
        history: [{ orderId, priceUsd: '0.10', amountVrsc: '0.05000000', startsAt: Date.now(),
            endsAt: Date.now() + 172800000, status: 'active' }]
    }) : account() });
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('checkout-button').fire('click');
    ui.element('paid-transaction-id').value = ` ${txid.toUpperCase()} `;
    await ui.element('paid-payment-form').fire('submit');
    assert.match(ui.element('premium-access-status').textContent, /Premium active/);
    assert.equal(ui.element('checkout-button').hidden, true);
    assert.equal(ui.element('paid-order-view').hidden, true);
    assert.equal(ui.element('subscription-history').children.length, 1);
});

test('closing during invoice display ignores late payable data and keeps the QR cleared', async () => {
    let orderId;
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = setup([identity(), balance(), (url, options) => {
        orderId = `paid-${JSON.parse(options.body).requestId}`;
        return Response.json({ success: true, data: { orderId, payable: true, priceUsd: '0.10', durationDays: 2,
            minimumConfirmations: 6, amountVrsc: '0.05000000', candidate: null } });
    }, pending]);
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('checkout-button').fire('click');
    const display = ui.element('paid-invoice-button').fire('click');
    const signal = ui.requests.at(-1).options.signal;
    await ui.element('login-close').fire('click');
    finish(Response.json({ success: true, data: { orderId, payable: true, qrCode: 'data:image/png;base64,test',
        deepLink: `i${'a'.repeat(33)}://x-callback-url/i${'b'.repeat(33)}/invoice` } }));
    await display;
    assert.equal(signal.aborted, true);
    assert.equal(ui.element('paid-invoice-qr').hidden, true);
    assert.equal(ui.element('paid-invoice-qr').src, undefined);
});

test('account lookup failures hide buying and show an explicit history error until refreshed', async () => {
    let failed = true;
    const ui = setup([identity(), balance()], { premiumAccount: () => failed
        ? Response.json({ success: false, error: 'Premium access unavailable.' }, { status: 503 }) : account() });
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('checkout-button').hidden, true);
    assert.match(ui.element('subscription-history-status').textContent, /unavailable/);
    assert.equal(ui.element('premium-access-status').textContent, 'Premium access unavailable.');
    failed = false;
    await ui.element('premium-refresh-button').fire('click');
    assert.equal(ui.element('checkout-button').hidden, false);
    assert.equal(ui.element('subscription-history-status').textContent, 'No paid subscriptions yet.');
});

test('invalid account or history data cannot enable buying', async () => {
    for (const data of [{ hasUnexpiredSubscription: true, subscriptionEndsAt: null }, { history: [{ orderId: 'preview-test' }] }]) {
        const ui = setup([identity(), balance()], { premiumAccount: () => account(data) });
        await tick();
        await ui.element('login-button').fire('click');
        assert.equal(ui.element('checkout-button').hidden, true);
        assert.match(ui.element('subscription-history-status').textContent, /unavailable/);
        await ui.element('checkout-button').fire('click');
        assert.equal(ui.requests.length, 2);
    }
});

test('failed logout stays visible and session verification outages still allow logout', async () => {
    const ui = setup([identity(), balance(),
        Response.json({ success: false, error: 'Logout unavailable.' }, { status: 503 }), Response.json({ success: true })]);
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('account-status').textContent, 'Logout unavailable.');
    assert.equal(ui.element('login-button').textContent, 'Alice@');
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
    const outage = setup([Response.json({ success: false, error: 'Verification unavailable.' }, { status: 503 }),
        Response.json({ success: true })]);
    await tick();
    await outage.element('login-button').fire('click');
    await outage.element('logout-button').fire('click');
    assert.equal(outage.element('logout-button').hidden, true);
});

test('closing the account cancels balance lookup and ignores its late result', async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = setup([identity(), pending, balance()]);
    await tick();
    const open = ui.element('login-button').fire('click');
    const signal = ui.requests.at(-1).options.signal;
    await ui.element('login-close').fire('click');
    await ui.element('login-button').fire('click');
    finish(Response.json({ success: true, data: { balance: 99 } }));
    await open;
    assert.equal(signal.aborted, true);
    assert.equal(ui.element('account-balance').textContent, 'Balance: 0 VRSC');
});
