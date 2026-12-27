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

function setup(responses, { premiumAccount = () => account(), paymentCheck, invoice,
    premiumQuote = () => Response.json({ success: true, data: { priceUsd: '9.00', durationDays: 30, amountVrsc: '4.50000000' } }) } = {}) {
    const elements = new Map();
    const timers = new Map();
    const requests = [];
    const paymentChecks = [];
    const quoteRequests = [];
    const orders = new Map();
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
            if (url === '/auth/premium-quote') { quoteRequests.push({ url, options }); return premiumQuote(); }
            if (url.endsWith('/check-payment')) {
                paymentChecks.push({ url, options });
                if (paymentCheck) return paymentCheck(url, options);
                const orderId = url.split('/').at(-2);
                const order = orders.get(orderId);
                return Response.json({ success: true, data: { ...order, discoveryStatus: order?.candidate ? null : 'not_found' } });
            }
            requests.push({ url, options });
            if (url.endsWith('/invoice')) {
                if (invoice) return invoice(url, options);
                return Response.json({ success: true, data: {
                    payable: true, orderId: url.split('/').at(-2), expiryHeight: 200,
                    qrCode: 'data:image/png;base64,test',
                    deepLink: `i${'a'.repeat(33)}://x-callback-url/i${'b'.repeat(33)}/invoice`
                } });
            }
            const response = responses.shift();
            assert.ok(response, `Unexpected request: ${url}`);
            const result = await (typeof response === 'function' ? response(url, options) : response);
            if (result?.ok && (url === '/auth/premium-checkout' || /\/premium-paid-orders\/paid-[a-f0-9]{32}$/.test(url))) {
                const body = await result.clone().json();
                if (body.data?.orderId) orders.set(body.data.orderId, body.data);
            }
            return result;
        }
    });
    return { element: id => document.getElementById(`verus-${id}`), timers, requests, paymentChecks, quoteRequests };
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
    assert.equal(ui.element('login-dialog').open, true);
    assert.equal(ui.element('login-title').textContent, 'Your account');
    assert.equal(ui.element('checkout-button').hidden, false);
    assert.equal(ui.element('account-balance').textContent, 'Balance: 0 VRSC');
    assert.equal(ui.element('account-view').hidden, false);
    await ui.element('logout-button').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.element('logout-button').hidden, true);
    assert.equal(ui.element('account-balance').textContent, '');
});

test('a restored non-premium session opens the account with pricing but never creates a checkout', async () => {
    const ui = setup([identity(), balance()]);
    await tick();
    assert.equal(ui.element('login-dialog').open, true);
    assert.equal(ui.element('login-title').textContent, 'Your account');
    assert.equal(ui.element('account-view').hidden, false);
    assert.equal(ui.element('login-view').hidden, true);
    assert.equal(ui.element('checkout-button').hidden, false);
    assert.match(ui.element('premium-price').textContent, /4.50000000 VRSC/);
    assert.equal(ui.requests.some(request => request.url.includes('/premium-checkout') || request.url.includes('/invoice')), false);
    await ui.element('login-close').fire('click');
    assert.equal(ui.element('login-dialog').open, false);
});

test('fresh login with unexpired subscription time closes the login dialog without a purchase prompt', async () => {
    for (const premiumActive of [true, false]) {
        const endsAt = Date.now() + 86400000;
        const ui = setup([
            new Response(null, { status: 401 }),
            Response.json({ success: true, qrCode: 'data:image/png;base64,test', deepLink: 'verusid://login/test', challengeID: 'challenge' }),
            Response.json({ success: true, status: 'approved', data: { name: 'Alice@', iaddress: 'i-test' } })
        ], { premiumAccount: () => account({
            premiumActive, hasUnexpiredSubscription: true, subscriptionEndsAt: endsAt,
            expiresAt: premiumActive ? endsAt : null, remainingSeconds: premiumActive ? 86400 : 0
        }) });
        await tick();
        await ui.element('login-button').fire('click');
        assert.equal(ui.element('login-button').textContent, 'Alice@');
        assert.equal(ui.element('login-dialog').open, false);
        assert.equal(ui.quoteRequests.length, 0);
        assert.equal(ui.requests.some(request => request.url === '/auth/balance'), false);
    }
});

test('disabled checkout and unavailable subscription status do not automatically prompt a purchase', async () => {
    for (const premiumAccount of [
        () => account({ checkoutAvailable: false }),
        () => Response.json({ success: false, error: 'Premium access unavailable.' }, { status: 503 }),
        () => account({ hasUnexpiredSubscription: true, subscriptionEndsAt: null })
    ]) {
        const ui = setup([identity()], { premiumAccount });
        await tick();
        assert.equal(ui.element('login-dialog').open, false);
        assert.equal(ui.element('checkout-button').hidden, true);
        assert.equal(ui.quoteRequests.length, 0);
        assert.equal(ui.requests.length, 1);
    }
});

test('a late startup subscription lookup cannot reopen an account the user closed', async () => {
    let finish;
    let lookups = 0;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = setup([identity(), balance()], { premiumAccount: () => ++lookups === 1 ? pending : account() });
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('login-close').fire('click');
    finish(account());
    await tick();
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.quoteRequests.length, 1);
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
        assert.equal(ui.element('login-dialog').open, expectBuy);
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
    await tick();
    assert.equal(ui.element('checkout-button').hidden, true);
    assert.equal(ui.requests.at(-1).url, `/auth/premium-paid-orders/${orderId}`);
    assert.equal(ui.element('paid-transaction-id').value, txid);
    assert.match(ui.element('paid-status').textContent, /Do not pay again/);
    assert.match(ui.element('paid-status').textContent, /Awaiting automatic verification and 6 confirmations/);
    assert.equal(ui.requests.some(request => request.url === '/auth/premium-checkout'), false);
});

test('removing an older unpaid checkout refreshes the list without starting another purchase', async () => {
    const orderIds = ['a', 'b'].map(letter => `paid-${letter.repeat(32)}`);
    const removed = new Set();
    const ui = setup([identity(), balance(), (url, options) => {
        assert.equal(url, `/auth/premium-paid-orders/${orderIds[0]}/remove`);
        assert.equal(options.method, 'POST');
        assert.equal(options.body, undefined);
        removed.add(orderIds[0]);
        return Response.json({ success: true, data: { orderId: orderIds[0], removed: true } });
    }], { premiumAccount: () => account({
        pendingOrders: orderIds.filter(id => !removed.has(id)).map(orderId => ({ orderId, candidate: null, resumable: false }))
    }) });
    await tick();
    const rows = ui.element('pending-orders').children;
    assert.equal(rows.length, 2);
    const remove = rows[0].children.at(-1).children.find(child => child.textContent === 'Remove checkout');
    await remove.fire('click');
    assert.equal(ui.element('pending-orders').children.length, 1);
    assert.equal(ui.element('account-status').textContent, 'Checkout removed.');
    assert.equal(ui.requests.some(request => request.url === '/auth/premium-checkout'), false);
});

test('failed or malformed removal keeps the order visible and reports the error', async () => {
    const orderId = `paid-${'a'.repeat(32)}`;
    for (const response of [
        Response.json({ success: false, error: 'Payment check unavailable.' }, { status: 503 }),
        Response.json({ success: true, data: { orderId, removed: false } })
    ]) {
        const ui = setup([identity(), balance(), response], { premiumAccount: () => account({
            pendingOrders: [{ orderId, candidate: null, resumable: false }]
        }) });
        await tick();
        await ui.element('pending-orders').children[0].children.at(-1).children.find(child => child.textContent === 'Remove checkout').fire('click');
        assert.equal(ui.element('pending-orders').children.length, 1);
        assert.match(ui.element('account-status').textContent, /unavailable|Invalid checkout removal/);
    }
});

test('a refused removal remains visible while the discovered payment resumes automatic confirmation checks', async () => {
    const orderId = `paid-${'a'.repeat(32)}`;
    let found = false;
    const order = { orderId, payable: true, priceUsd: '9.00', durationDays: 30,
        amountVrsc: '4.50000000', minimumConfirmations: 6,
        candidate: { txid: 'ab'.repeat(32), outputIndex: 1 }, latestCheck: null };
    const ui = setup([identity(), balance(), () => {
        found = true;
        return Response.json({ success: false, error: 'Payment found. This checkout cannot be removed. Do not pay again.' }, { status: 409 });
    }, Response.json({ success: true, data: order })], { premiumAccount: () => account({
        pendingOrders: [{ orderId, candidate: found ? order.candidate : null, resumable: found }]
    }) });
    await tick();
    await ui.element('pending-orders').children[0].children.at(-1).children.find(child => child.textContent === 'Remove checkout').fire('click');
    await tick();
    assert.match(ui.element('account-status').textContent, /Payment found.*cannot be removed/);
    assert.match(ui.element('paid-status').textContent, /Do not pay again/);
    assert.equal(ui.element('paid-order-view').hidden, false);
    assert.equal(ui.element('pending-orders').children.length, 0);
});

test('closing during removal aborts the request and ignores a late success', async () => {
    const orderId = `paid-${'a'.repeat(32)}`;
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = setup([identity(), balance(), pending], { premiumAccount: () => account({
        pendingOrders: [{ orderId, candidate: null, resumable: false }]
    }) });
    await tick();
    const removing = ui.element('pending-orders').children[0].children.at(-1).children.find(child => child.textContent === 'Remove checkout').fire('click');
    await tick();
    const signal = ui.requests.at(-1).options.signal;
    await ui.element('login-close').fire('click');
    finish(Response.json({ success: true, data: { orderId, removed: true } }));
    await removing;
    assert.equal(signal.aborted, true);
    assert.equal(ui.element('login-dialog').open, false);
    assert.equal(ui.element('account-status').textContent, '');
});

test('expired accounts can buy and submitted payments disappear into history after activation', async () => {
    let orderId;
    let granted = false;
    const txid = 'ab'.repeat(32);
    const startsAt = Date.now();
    const endsAt = startsAt + 30 * 86400000;
    const summary = candidate => ({ orderId, payable: true, priceUsd: '9.00', durationDays: 30, minimumConfirmations: 6,
        amountVrsc: '4.50000000', candidate: candidate ? { txid, outputIndex: 1 } : null, latestCheck: null });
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
        premiumActive: true, hasUnexpiredSubscription: true, subscriptionEndsAt: endsAt,
        expiresAt: endsAt, remainingSeconds: 30 * 86400,
        history: [{ orderId, priceUsd: '9.00', amountVrsc: '4.50000000', startsAt, endsAt, status: 'active' }]
    }) : account(), paymentCheck: () => Response.json({ success: false, error: 'Detection unavailable.' }, { status: 503 }) });
    await tick();
    await ui.element('login-button').fire('click');
    assert.match(ui.element('premium-access-status').textContent, /\$9.00 for 30 days/);
    await ui.element('checkout-button').fire('click');
    await tick();
    assert.equal(ui.element('paid-invoice-qr').hidden, false);
    assert.match(ui.element('premium-status').textContent, /\$9.00 for 30 days.*4.50000000 VRSC/);
    assert.equal(ui.element('paid-manual-fallback').hidden, false);
    ui.element('paid-transaction-id').value = ` ${txid.toUpperCase()} `;
    await ui.element('paid-payment-form').fire('submit');
    assert.match(ui.element('premium-access-status').textContent, /Premium active/);
    assert.equal(ui.element('paid-manual-fallback').hidden, true);
    assert.equal(ui.element('checkout-button').hidden, true);
    assert.equal(ui.element('paid-order-view').hidden, true);
    assert.equal(ui.element('subscription-history').children.length, 1);
    assert.match(ui.element('subscription-history').textContent, /\$9.00.*4.50000000 VRSC/);
});

test('account price is estimated before purchase and automatic payment updates activate history without a TXID', async () => {
    let orderId;
    let checks = 0;
    const txid = 'ab'.repeat(32);
    const startsAt = Date.now();
    const endsAt = startsAt + 30 * 86400000;
    const summary = () => ({ orderId, payable: true, priceUsd: '9.00', durationDays: 30, minimumConfirmations: 6,
        amountVrsc: '4.50000000', candidate: checks >= 2 ? { txid, outputIndex: 1 } : null,
        latestCheck: checks >= 2 ? { status: 'matched_confirmed', confirmations: checks === 2 ? 2 : 6 } : null,
        discoveryStatus: checks >= 2 ? null : 'not_found' });
    const ui = setup([identity(), balance(), (_url, options) => {
        orderId = `paid-${JSON.parse(options.body).requestId}`;
        return Response.json({ success: true, data: summary() });
    }], {
        premiumAccount: () => checks >= 3 ? account({
            premiumActive: true, expiresAt: endsAt, remainingSeconds: 30 * 86400,
            hasUnexpiredSubscription: true, subscriptionEndsAt: endsAt,
            history: [{ orderId, priceUsd: '9.00', amountVrsc: '4.50000000', startsAt, endsAt, status: 'active' }]
        }) : account({ pendingOrders: orderId ? [{ orderId, resumable: true, candidate: summary().candidate }] : [] }),
        paymentCheck: () => { checks++; return Response.json({ success: true, data: summary() }); }
    });
    await tick();
    await ui.element('login-button').fire('click');
    assert.match(ui.element('premium-price').textContent, /\$9.00 for 30 days.*4.50000000 VRSC/);
    assert.equal(ui.quoteRequests.length, 1);
    assert.equal(ui.requests.some(request => request.url.includes('/invoice')), false);
    await ui.element('checkout-button').fire('click');
    await tick();
    assert.equal(ui.element('paid-invoice-qr').hidden, false);
    assert.equal(ui.requests.some(request => request.url === `/auth/premium-paid-orders/${orderId}/invoice`), true);
    assert.match(ui.element('paid-status').textContent, /Waiting for your payment/);
    assert.equal(ui.element('paid-manual-fallback').hidden, true);
    assert.equal(ui.element('pending-orders').children.length, 0);
    assert.match(ui.element('premium-access-status').textContent, /Follow the checkout below/);
    async function nextCheck() {
        const [id, callback] = [...ui.timers][0];
        ui.timers.delete(id);
        await callback();
    }
    await nextCheck();
    assert.equal(ui.element('paid-invoice-qr').hidden, true);
    assert.match(ui.element('paid-status').textContent, /2\/6 confirmations/);
    assert.equal(ui.element('paid-manual-fallback').hidden, true);
    await nextCheck();
    assert.match(ui.element('premium-access-status').textContent, /Premium active/);
    assert.equal(ui.element('paid-order-view').hidden, true);
    assert.equal(ui.element('subscription-history').children.length, 1);
    assert.equal(ui.timers.size, 0);
    assert.equal(ui.requests.some(request => request.url.endsWith('/submit-payment')), false);
});

test('closing the account aborts automatic detection and ignores late payment updates', async () => {
    let orderId;
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = setup([identity(), balance(), (_url, options) => {
        orderId = `paid-${JSON.parse(options.body).requestId}`;
        return Response.json({ success: true, data: { orderId, payable: true, priceUsd: '9.00', durationDays: 30,
            minimumConfirmations: 6, amountVrsc: '4.50000000', candidate: null, latestCheck: null } });
    }], { paymentCheck: () => pending });
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('checkout-button').fire('click');
    const signal = ui.paymentChecks[0].options.signal;
    await ui.element('login-close').fire('click');
    finish(Response.json({ success: true, data: { orderId, payable: true, priceUsd: '9.00', durationDays: 30,
        minimumConfirmations: 6, amountVrsc: '4.50000000', candidate: { txid: 'ab'.repeat(32), outputIndex: 1 },
        latestCheck: { status: 'matched_confirmed', confirmations: 6 }, discoveryStatus: null } }));
    await tick();
    assert.equal(signal.aborted, true);
    assert.equal(ui.element('paid-order-view').hidden, true);
    assert.equal(ui.element('paid-invoice-qr').src, undefined);
    assert.equal(ui.element('paid-manual-fallback').hidden, true);
    assert.equal(ui.timers.size, 0);
});

test('quote and discovery failures stay visible and cannot imply successful payment', async () => {
    const ui = setup([identity(), balance(), (_url, options) => Response.json({ success: true, data: {
        orderId: `paid-${JSON.parse(options.body).requestId}`, payable: true, priceUsd: '9.00', durationDays: 30,
        minimumConfirmations: 6, amountVrsc: '4.50000000', candidate: null, latestCheck: null
    } })], {
        premiumQuote: () => Response.json({ success: false, error: 'VRSC price unavailable.' }, { status: 503 }),
        paymentCheck: () => Response.json({ success: false, error: 'Detection unavailable. Do not pay again.' }, { status: 503 })
    });
    await tick();
    await ui.element('login-button').fire('click');
    assert.equal(ui.element('premium-price').textContent, 'VRSC price unavailable.');
    await ui.element('checkout-button').fire('click');
    await tick();
    assert.equal(ui.element('paid-status').textContent, 'Detection unavailable. Do not pay again.');
    assert.equal(ui.element('paid-manual-fallback').hidden, false);
    assert.doesNotMatch(ui.element('premium-access-status').textContent, /Premium active/);
    assert.equal(ui.element('subscription-history').children.length, 0);
    assert.equal(ui.timers.size, 1);
});

test('manual fallback is shown for ambiguous or expired discovery, but not an expired session', async () => {
    for (const status of ['ambiguous', 'expired', 'unauthorized']) {
        let orderId;
        const order = () => ({ orderId, payable: true, priceUsd: '9.00', durationDays: 30,
            minimumConfirmations: 6, amountVrsc: '4.50000000', candidate: null, latestCheck: null });
        const ui = setup([identity(), balance(), (_url, options) => {
            orderId = `paid-${JSON.parse(options.body).requestId}`;
            return Response.json({ success: true, data: order() });
        }], { paymentCheck: () => status === 'unauthorized'
            ? Response.json({ success: false, error: 'Login required.' }, { status: 401 })
            : Response.json({ success: true, data: { ...order(), discoveryStatus: status } }) });
        await tick();
        await ui.element('login-button').fire('click');
        await ui.element('checkout-button').fire('click');
        await tick();
        assert.equal(ui.element('paid-manual-fallback').hidden, status === 'unauthorized');
        assert.equal(ui.timers.size, 0);
    }
});

test('manual fallback is hidden and collapsed when automatic detection recovers', async () => {
    let orderId;
    let failed = true;
    const order = () => ({ orderId, payable: true, priceUsd: '9.00', durationDays: 30,
        minimumConfirmations: 6, amountVrsc: '4.50000000', candidate: null, latestCheck: null });
    const ui = setup([identity(), balance(), (_url, options) => {
        orderId = `paid-${JSON.parse(options.body).requestId}`;
        return Response.json({ success: true, data: order() });
    }], { paymentCheck: () => failed
        ? Response.json({ success: false, error: 'Detection unavailable.' }, { status: 503 })
        : Response.json({ success: true, data: { ...order(), discoveryStatus: 'not_found' } }) });
    await tick();
    await ui.element('login-button').fire('click');
    await ui.element('checkout-button').fire('click');
    await tick();
    assert.equal(ui.element('paid-manual-fallback').hidden, false);
    ui.element('paid-manual-fallback').open = true;
    failed = false;
    const [id, callback] = [...ui.timers][0];
    ui.timers.delete(id);
    await callback();
    assert.equal(ui.element('paid-manual-fallback').hidden, true);
    assert.equal(ui.element('paid-manual-fallback').open, false);
    assert.match(ui.element('paid-status').textContent, /Waiting for your payment/);
    failed = true;
    const [retryId, retry] = [...ui.timers][0];
    ui.timers.delete(retryId);
    await retry();
    assert.equal(ui.element('paid-manual-fallback').hidden, false);
    ui.element('paid-manual-fallback').open = true;
    await ui.element('login-close').fire('click');
    assert.equal(ui.element('paid-manual-fallback').hidden, true);
    assert.equal(ui.element('paid-manual-fallback').open, false);
});

test('closing during invoice display ignores late payable data and keeps the QR cleared', async () => {
    let orderId;
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = setup([identity(), balance(), (url, options) => {
        orderId = `paid-${JSON.parse(options.body).requestId}`;
        return Response.json({ success: true, data: { orderId, payable: true, priceUsd: '0.10', durationDays: 2,
            minimumConfirmations: 6, amountVrsc: '0.05000000', candidate: null } });
    }], { invoice: () => pending });
    await tick();
    await ui.element('login-button').fire('click');
    const display = ui.element('checkout-button').fire('click');
    await tick();
    const signal = ui.requests.at(-1).options.signal;
    await ui.element('login-close').fire('click');
    finish(Response.json({ success: true, data: { orderId, payable: true, qrCode: 'data:image/png;base64,test',
        deepLink: `i${'a'.repeat(33)}://x-callback-url/i${'b'.repeat(33)}/invoice` } }));
    await display;
    assert.equal(signal.aborted, true);
    assert.equal(ui.element('paid-invoice-qr').hidden, true);
    assert.equal(ui.element('paid-invoice-qr').src, undefined);
    assert.equal(ui.paymentChecks.length, 0);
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
    for (const data of [{ hasUnexpiredSubscription: true, subscriptionEndsAt: null }, { history: [{ orderId: 'preview-test' }] },
        { history: [{ orderId: `paid-${'a'.repeat(32)}`, priceUsd: '9.00', amountVrsc: '4.50000000',
            startsAt: 1000, endsAt: 1000 + 2 * 86400000, status: 'expired' }] }]) {
        const ui = setup([identity(), balance()], { premiumAccount: () => account(data) });
        await tick();
        await ui.element('login-button').fire('click');
        assert.equal(ui.element('checkout-button').hidden, true);
        assert.match(ui.element('subscription-history-status').textContent, /unavailable/);
        await ui.element('checkout-button').fire('click');
        assert.equal(ui.requests.length, 2);
    }
});

test('unsupported payable price-duration combinations cannot display an invoice or a successful checkout', async () => {
    for (const [priceUsd, durationDays] of [['9.00', 2], ['0.10', 30], ['1.50', 30]]) {
        const ui = setup([identity(), balance(), (url, options) => Response.json({ success: true, data: {
            orderId: `paid-${JSON.parse(options.body).requestId}`, payable: true, priceUsd, durationDays,
            minimumConfirmations: 6, amountVrsc: '4.50000000', candidate: null, latestCheck: null
        } })]);
        await tick();
        await ui.element('login-button').fire('click');
        await ui.element('checkout-button').fire('click');
        assert.match(ui.element('premium-status').textContent, /Invalid payable order/);
        assert.equal(ui.element('paid-order-view').hidden, true);
        assert.equal(ui.element('paid-invoice-qr').hidden, true);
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
