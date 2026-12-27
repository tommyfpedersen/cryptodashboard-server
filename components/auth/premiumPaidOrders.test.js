import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPremiumPaidOrderStore, premiumCheckMaxAge } from './premiumPaidOrders.js';
import { getPremiumQuote } from './premiumPricing.js';

function fixture() {
    const now = 1000000;
    const owner = 'i-owner';
    const records = new Map();
    const orders = ['a', 'b'].map((letter, index) => {
        const orderId = `paid-${letter.repeat(32)}`;
        const txid = (index ? 'ef' : 'ab').repeat(32);
        return { orderId, iaddress: owner, kind: 'payable', priceUsd: '0.10', durationDays: 2,
            currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV', amountVrsc: '0.05000000', amountSatoshis: '5000000',
            createdAt: now, invoice: { orderId, amountSatoshis: '5000000', currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV',
                recipient: 'i-recipient', signingIdentity: 'i-signer', invoiceVersion: 4,
                paymentTag: `x${'a'.repeat(33)}`, expiryHeight: 200,
                deepLink: `i${'a'.repeat(33)}://x-callback-url/i${'b'.repeat(33)}/invoice` },
            candidate: { txid, outputIndex: 1 }, latestCheck: { checkedAt: now, status: 'matched_confirmed',
                confirmations: 6, observedTip: 'cd'.repeat(32), blockHash: '12'.repeat(32), blockHeight: 150 } };
    });
    const ledgerKey = `premium:paid-grants:${createHash('sha256').update(owner).digest('hex')}`;
    const duration = 172800000;
    function saveOrder(order) {
        records.set(`premium:paid-orders:${order.orderId}`, JSON.stringify(order));
        records.set(`premium:payments:outputs:${order.currencyId}:${order.candidate.txid}:1`, order.orderId);
    }
    orders.forEach(saveOrder);
    const ledger = { [orders[0].orderId]: { startsAt: now, endsAt: now + duration } };
    records.set(ledgerKey, JSON.stringify(ledger));
    const client = { isReady: true, async get(key) { return records.get(key) ?? null; },
        async *scanIterator() { for (const key of records.keys()) if (key.startsWith('premium:paid-orders:')) yield key; },
        async set(key, value, options) {
            if (options?.NX && records.has(key)) return null;
            records.set(key, value); return 'OK';
        },
        async eval(script, { keys, arguments: args }) {
            if (script.includes('order.removedAt = tonumber(ARGV[3])')) {
                if (records.get(keys[1]) !== args[1]) return [-3, 'lease'];
                const value = records.get(keys[0]);
                if (!value) return [-2, 'missing'];
                const order = JSON.parse(value);
                const ledger = JSON.parse(records.get(keys[2]) ?? '{}');
                if (order.iaddress !== args[0] || order.candidate || Object.hasOwn(ledger, order.orderId) ||
                    (!order.invoice && Number(args[2]) - order.priceTimestampMs <= 300000)) return [-1, 'paid'];
                if (order.removedAt !== undefined) return [0, value];
                order.removedAt = Number(args[2]);
                records.set(keys[0], JSON.stringify(order));
                return [1, JSON.stringify(order)];
            }
            if (script.includes('order.candidate = {txid=')) {
                const order = JSON.parse(records.get(keys[0]));
                if (order.iaddress !== args[0]) return [-2, 'owner'];
                const claimed = records.get(keys[1]);
                if (claimed && claimed !== order.orderId) return [-1, 'claimed'];
                delete order.removedAt;
                order.candidate = { txid: args[1], outputIndex: Number(args[2]) };
                records.set(keys[0], JSON.stringify(order));
                records.set(keys[1], order.orderId);
                return [1, JSON.stringify(order)];
            }
            if (!script.includes('cjson.decode')) {
                if (records.get(keys[0]) !== args[0]) return 0;
                return records.delete(keys[0]) ? 1 : 0;
            }
            const incoming = JSON.parse(args[0]);
            if (keys[1]) {
                if (records.get(keys[1]) !== args[1]) return [-3, 'lease'];
                for (const key of keys.slice(2)) {
                    const previous = records.has(key) ? JSON.parse(records.get(key)) : null;
                    if (!previous || previous.iaddress !== incoming.iaddress || previous.candidate !== null) return [-3, 'payment'];
                }
            }
            const existing = records.get(keys[0]);
            if (existing) {
                const previous = JSON.parse(existing);
                if (previous.iaddress !== incoming.iaddress) return [-1, 'owner'];
                if (previous.removedAt !== undefined) return [-4, 'removed'];
                if (!script.includes('previous.invoice ~= cjson.null') || previous.invoice !== null) return [0, existing];
                if (previous.amountSatoshis !== incoming.amountSatoshis ||
                    previous.priceTimestampMs !== incoming.priceTimestampMs) return [-2, 'quote'];
            }
            records.set(keys[0], args[0]);
            return [1, args[0]];
        } };
    return { store: createPremiumPaidOrderStore(client), client, records, orders, owner, now, ledgerKey, ledger, duration, saveOrder };
}

test('checkout leases are owner-scoped and stale holders cannot release another issuer', async () => {
    const f = fixture();
    const token = 'a'.repeat(32);
    const replacement = 'b'.repeat(32);
    assert.equal(await f.store.acquireCheckoutLease(f.owner, token), true);
    assert.equal(await f.store.acquireCheckoutLease(f.owner, replacement), false);
    assert.equal(await f.store.acquireCheckoutLease('another-owner', replacement), true);
    const key = `premium:paid-checkouts:${createHash('sha256').update(f.owner).digest('hex')}`;
    f.records.set(key, replacement);
    await f.store.releaseCheckoutLease(f.owner, token);
    assert.equal(f.records.get(key), replacement);
    await f.store.releaseCheckoutLease(f.owner, replacement);
    assert.equal(f.records.has(key), false);
});

test('quote and invoice writes reject lease loss or a newly recorded predecessor payment', async () => {
    const f = fixture();
    const token = 'a'.repeat(32);
    const previous = { ...f.orders[0], candidate: null, latestCheck: null };
    const issued = { ...previous, orderId: `paid-${'c'.repeat(32)}`, priceTimestampMs: f.now,
        invoice: { ...previous.invoice, orderId: `paid-${'c'.repeat(32)}` } };
    const quote = { ...issued, invoice: null, priceTimestampMs: f.now };
    const checkout = { token, checkedOrderIds: [previous.orderId] };
    f.records.set(`premium:paid-orders:${previous.orderId}`, JSON.stringify(previous));
    await assert.rejects(f.store.prepare(quote, checkout), /Checkout changed/);
    assert.equal(await f.store.get(quote.orderId), null);
    await f.store.acquireCheckoutLease(f.owner, token);
    await f.store.prepare(quote, checkout);
    f.saveOrder(f.orders[0]);
    await assert.rejects(f.store.saveIssued(issued, checkout), /Checkout changed/);
    assert.equal((await f.store.get(quote.orderId)).invoice, null);
    f.records.set(`premium:paid-orders:${previous.orderId}`, JSON.stringify(previous));
    const key = `premium:paid-checkouts:${createHash('sha256').update(f.owner).digest('hex')}`;
    f.records.set(key, 'b'.repeat(32));
    await assert.rejects(f.store.saveIssued(issued, checkout), /Checkout changed/);
    f.records.set(key, token);
    assert.deepEqual(await f.store.saveIssued(issued, checkout), issued);
});

test('removal hides an unpaid order while retaining its invoice for replacement checks and later payment recovery', async () => {
    const f = fixture();
    const order = { ...f.orders[1], candidate: null, latestCheck: null };
    f.records.set(`premium:paid-orders:${order.orderId}`, JSON.stringify(order));
    const token = 'a'.repeat(32);
    await f.store.acquireCheckoutLease(f.owner, token);
    const removed = await f.store.removeUnpaidOrder(order, token, f.now);
    assert.deepEqual(removed.invoice, order.invoice);
    assert.equal(removed.removedAt, f.now);
    assert.equal((await f.store.getAccount(f.owner, f.now)).pendingOrders.length, 0);
    assert.equal((await f.store.getAccount(f.owner, f.now, { includeRemoved: true })).pendingOrders.length, 1);
    assert.equal((await f.store.removeUnpaidOrder(removed, token, f.now + 1)).removedAt, f.now);
    await assert.rejects(f.store.prepare({ ...order, invoice: null, priceTimestampMs: f.now }), /removed/);
    await assert.rejects(f.store.saveIssued(order), /removed/);
    const recovered = await f.store.recordCandidate(removed, { readOnly: true, premiumActivated: false,
        status: 'matched_unconfirmed', txid: f.orders[1].candidate.txid, outputIndexes: [1] });
    assert.equal(recovered.removedAt, undefined);
    assert.equal((await f.store.getAccount(f.owner, f.now)).pendingOrders.length, 1);
});

test('removal cannot hide a paid or newly recorded order and requires the current checkout lease', async () => {
    const f = fixture();
    const token = 'a'.repeat(32);
    await f.store.acquireCheckoutLease(f.owner, token);
    await assert.rejects(f.store.removeUnpaidOrder(f.orders[0], token, f.now), /cannot be removed/);
    const granted = { ...f.orders[0], candidate: null, latestCheck: null };
    f.records.set(`premium:paid-orders:${granted.orderId}`, JSON.stringify(granted));
    await assert.rejects(f.store.removeUnpaidOrder(granted, token, f.now), /cannot be removed/);
    const unpaid = { ...f.orders[1], candidate: null, latestCheck: null };
    await assert.rejects(f.store.removeUnpaidOrder(unpaid, token, f.now), /cannot be removed/);
    f.records.set(`premium:paid-orders:${unpaid.orderId}`, JSON.stringify(unpaid));
    await assert.rejects(f.store.removeUnpaidOrder(unpaid, 'b'.repeat(32), f.now), /Checkout changed/);
    assert.equal((await f.store.get(unpaid.orderId)).removedAt, undefined);
});

test('premium access needs six fresh confirmations and is suspended for reorgs or unavailable checks', async () => {
    const f = fixture();
    const original = structuredClone(f.orders[0].latestCheck);
    assert.equal((await f.store.getAccess(f.owner, f.now)).premiumActive, true);
    for (const latestCheck of [
        { ...original, confirmations: 5 },
        { ...original, checkedAt: f.now - premiumCheckMaxAge - 1 },
        { ...original, checkedAt: f.now + 1 },
        { checkedAt: f.now, status: 'orphaned', confirmations: 0, observedTip: 'cd'.repeat(32), blockHash: null, blockHeight: null },
        { checkedAt: f.now, status: 'verification_error', confirmations: null, observedTip: null, blockHash: null, blockHeight: null }
    ]) {
        f.orders[0].latestCheck = latestCheck;
        f.saveOrder(f.orders[0]);
        assert.deepEqual(await f.store.getAccess(f.owner, f.now), { premiumActive: false, expiresAt: null, remainingSeconds: 0 });
    }
    f.orders[0].latestCheck = { ...original, checkedAt: f.now - premiumCheckMaxAge };
    f.saveOrder(f.orders[0]);
    assert.equal((await f.store.getAccess(f.owner, f.now)).premiumActive, true);
    assert.equal(f.records.get(f.ledgerKey), JSON.stringify(f.ledger));
});

test('valid purchases extend remaining time but suspended grants do not confer another grant interval', async () => {
    const f = fixture();
    f.ledger[f.orders[1].orderId] = { startsAt: f.now + f.duration, endsAt: f.now + 2 * f.duration };
    f.records.set(f.ledgerKey, JSON.stringify(f.ledger));
    assert.equal((await f.store.getAccess(f.owner, f.now)).expiresAt, f.now + 2 * f.duration);
    f.orders[1].latestCheck.confirmations = 5;
    f.saveOrder(f.orders[1]);
    assert.equal((await f.store.getAccess(f.owner, f.now)).expiresAt, f.now + f.duration);
    f.orders[1].latestCheck.confirmations = 6;
    f.saveOrder(f.orders[1]);
    f.orders[0].latestCheck.confirmations = 5;
    f.saveOrder(f.orders[0]);
    assert.equal((await f.store.getAccess(f.owner, f.now)).premiumActive, false);
    f.orders[0].latestCheck.confirmations = 6;
    f.saveOrder(f.orders[0]);
    assert.equal((await f.store.getAccess(f.owner, f.now)).expiresAt, f.now + 2 * f.duration);
});

test('payable order storage survives recreation and cannot overwrite an invoice or import preview orders', async () => {
    const f = fixture();
    const issued = { ...f.orders[0], candidate: null, latestCheck: null };
    f.records.delete(`premium:paid-orders:${issued.orderId}`);
    await f.store.saveIssued(issued);
    const changed = { ...issued, invoice: { ...issued.invoice, deepLink: `${issued.invoice.deepLink}-changed` } };
    assert.deepEqual(await f.store.saveIssued(changed), issued);
    assert.deepEqual(await createPremiumPaidOrderStore(f.client).get(issued.orderId), issued);
    await assert.rejects(f.store.saveIssued({ ...issued, orderId: `preview-${'a'.repeat(32)}`, kind: 'preview' }), /Invalid payable/);
    await assert.rejects(f.store.saveIssued({ ...issued, iaddress: 'another-owner' }), /another account/);
    assert.equal(await f.store.get(`preview-${'a'.repeat(32)}`), null);
});

test('unissued quotes survive retry and restart without repricing before invoice publication', async () => {
    const f = fixture();
    const issued = { ...f.orders[0], candidate: null, latestCheck: null, priceTimestampMs: f.now };
    const preparing = { ...issued, invoice: null };
    f.records.delete(`premium:paid-orders:${preparing.orderId}`);
    await f.store.prepare(preparing);
    const restarted = createPremiumPaidOrderStore(f.client);
    const retried = await restarted.prepare({ ...preparing, amountVrsc: '0.10000000', amountSatoshis: '10000000' });
    assert.deepEqual(retried, preparing);
    assert.deepEqual(await restarted.saveIssued(issued), issued);
    assert.deepEqual(await restarted.get(issued.orderId), issued);
});

test('missing reservations and corrupt ledgers fail explicitly rather than granting access', async () => {
    const f = fixture();
    f.records.delete(`premium:payments:outputs:${f.orders[0].currencyId}:${f.orders[0].candidate.txid}:1`);
    await assert.rejects(f.store.getAccess(f.owner, f.now), /reservation is missing/);
    f.records.set(f.ledgerKey, 'not JSON');
    await assert.rejects(f.store.getAccess(f.owner, f.now), SyntaxError);
    f.client.isReady = false;
    await assert.rejects(f.store.getAccess(f.owner, f.now), /storage is unavailable/);
});

test('preview and monthly quotes round up exact native units and reject stale, future or malformed cache timestamps', async t => {
    t.mock.method(Date, 'now', () => 1000000);
    const cache = { cacheTimestampMs: 700000, allCurrenciesFromBaskets: [
        { blockchain: 'VRSC', currencyReserve: { nativeCurrencyName: 'VRSC', nativeCurrencyBasePrice: 3 } }
    ] };
    const quote = await getPremiumQuote(async () => cache);
    assert.equal(quote.amountVrsc, '0.03333334');
    assert.equal(quote.amountSatoshis, '3333334');
    const monthly = await getPremiumQuote(async () => ({
        ...cache, allCurrenciesFromBaskets: [
            { blockchain: 'VRSC', currencyReserve: { nativeCurrencyName: 'VRSC', nativeCurrencyBasePrice: 7 } }
        ]
    }), '9.00');
    assert.equal(monthly.amountVrsc, '1.28571429');
    assert.equal(monthly.amountSatoshis, '128571429');
    for (const timestamp of [699999, 1000001, '1000000']) {
        await assert.rejects(getPremiumQuote(async () => ({ ...cache, cacheTimestampMs: timestamp })), /price cache/);
        await assert.rejects(getPremiumQuote(async () => ({ ...cache, cacheTimestampMs: timestamp }), '9.00'), /price cache/);
    }
});

test('monthly grants extend legacy purchases by exactly 30 days and preserve their original history', async () => {
    const f = fixture();
    f.orders[1].priceUsd = '9.00';
    f.orders[1].durationDays = 30;
    f.saveOrder(f.orders[1]);
    const endsAt = f.now + f.duration + 30 * 86400000;
    f.ledger[f.orders[1].orderId] = { startsAt: f.now + f.duration, endsAt };
    f.records.set(f.ledgerKey, JSON.stringify(f.ledger));
    const account = await f.store.getAccount(f.owner, f.now);
    assert.equal(account.expiresAt, endsAt);
    assert.equal(account.remainingSeconds, 32 * 86400);
    assert.deepEqual(account.history.map(entry => entry.priceUsd), ['9.00', '0.10']);
    assert.equal(account.history[1].endsAt - account.history[1].startsAt, f.duration);
    f.orders[1].latestCheck.confirmations = 5;
    f.saveOrder(f.orders[1]);
    assert.equal((await f.store.getAccess(f.owner, f.now)).expiresAt, f.now + f.duration);
    assert.equal(f.records.get(f.ledgerKey), JSON.stringify(f.ledger));
});

test('grants must match their frozen plan and unsupported price-duration combinations are rejected', async () => {
    const f = fixture();
    f.ledger[f.orders[0].orderId].endsAt = f.now + 30 * 86400000;
    f.records.set(f.ledgerKey, JSON.stringify(f.ledger));
    await assert.rejects(f.store.getAccess(f.owner, f.now), /Invalid premium grant/);
    f.orders[0].priceUsd = '9.00';
    f.orders[0].durationDays = 30;
    f.saveOrder(f.orders[0]);
    assert.equal((await f.store.getAccess(f.owner, f.now)).expiresAt, f.now + 30 * 86400000);
    for (const [priceUsd, durationDays] of [['9.00', 2], ['0.10', 30], ['1.50', 30]]) {
        f.saveOrder({ ...f.orders[0], priceUsd, durationDays });
        await assert.rejects(f.store.getAccess(f.owner, f.now), /Invalid payable premium order/);
    }
});

test('account history contains only owner grants and retains unexpired paused time and pending checkouts', async () => {
    const f = fixture();
    const foreign = { ...f.orders[1], orderId: `paid-${'c'.repeat(32)}`, iaddress: 'another-owner',
        invoice: { ...f.orders[1].invoice, orderId: `paid-${'c'.repeat(32)}` } };
    f.saveOrder(foreign);
    f.orders[0].latestCheck.confirmations = 5;
    f.saveOrder(f.orders[0]);
    const result = await f.store.getAccount(f.owner, f.now);
    assert.equal(result.premiumActive, false);
    assert.equal(result.hasUnexpiredSubscription, true);
    assert.equal(result.subscriptionEndsAt, f.now + f.duration);
    assert.equal(result.history.length, 1);
    assert.equal(result.history[0].status, 'suspended');
    assert.equal(result.history[0].amountVrsc, '0.05000000');
    assert.deepEqual(result.pendingOrders.map(order => order.orderId), [f.orders[1].orderId]);
    assert.doesNotMatch(JSON.stringify(result), /another-owner|deepLink|signingIdentity|paymentTag/);
    const expired = await f.store.getAccount(f.owner, f.now + f.duration + 1);
    assert.equal(expired.hasUnexpiredSubscription, false);
    assert.equal(expired.history[0].status, 'expired');
});

test('account history sorts scheduled periods first and unpaid invoices expire after the two-minute window', async () => {
    const f = fixture();
    f.ledger[f.orders[1].orderId] = { startsAt: f.now + f.duration, endsAt: f.now + f.duration * 2 };
    f.records.set(f.ledgerKey, JSON.stringify(f.ledger));
    const scheduled = await f.store.getAccount(f.owner, f.now);
    assert.deepEqual(scheduled.history.map(entry => entry.status), ['scheduled', 'active']);
    assert.equal(scheduled.subscriptionEndsAt, f.now + f.duration * 2);
    assert.equal(scheduled.pendingOrders.length, 0);
    const orderId = `paid-${'c'.repeat(32)}`;
    const unpaid = { ...f.orders[1], orderId, invoice: { ...f.orders[1].invoice, orderId },
        candidate: null, latestCheck: null };
    for (const [age, resumable] of [[120000, true], [120001, false]]) {
        unpaid.createdAt = f.now - age;
        f.records.set(`premium:paid-orders:${orderId}`, JSON.stringify(unpaid));
        assert.equal((await f.store.getAccount(f.owner, f.now)).pendingOrders[0].resumable, resumable);
    }
});
