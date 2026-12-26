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
            const incoming = JSON.parse(args[0]);
            const existing = records.get(keys[0]);
            if (existing) {
                const previous = JSON.parse(existing);
                if (previous.iaddress !== incoming.iaddress) return [-1, 'owner'];
                if (previous.invoice !== null) return [0, existing];
                if (previous.amountSatoshis !== incoming.amountSatoshis ||
                    previous.priceTimestampMs !== incoming.priceTimestampMs) return [-2, 'quote'];
            }
            records.set(keys[0], args[0]);
            return [1, args[0]];
        } };
    return { store: createPremiumPaidOrderStore(client), client, records, orders, owner, now, ledgerKey, ledger, duration, saveOrder };
}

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

test('payable quotes round up exact native units and reject stale, future or malformed cache timestamps', async t => {
    t.mock.method(Date, 'now', () => 1000000);
    const cache = { cacheTimestampMs: 700000, allCurrenciesFromBaskets: [
        { blockchain: 'VRSC', currencyReserve: { nativeCurrencyName: 'VRSC', nativeCurrencyBasePrice: 3 } }
    ] };
    const quote = await getPremiumQuote(async () => cache);
    assert.equal(quote.amountVrsc, '0.03333334');
    assert.equal(quote.amountSatoshis, '3333334');
    for (const timestamp of [699999, 1000001, '1000000']) {
        await assert.rejects(getPremiumQuote(async () => ({ ...cache, cacheTimestampMs: timestamp })), /price cache/);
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
