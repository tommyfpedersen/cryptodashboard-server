import test from 'node:test';
import assert from 'node:assert/strict';
import { createPremiumOrderStore, PaymentTrackingConflict } from './premiumOrders.js';

function fixture() {
    const records = new Map();
    const client = {
        isReady: true,
        async set(key, value, options) {
            assert.deepEqual(options, { NX: true });
            if (records.has(key)) return null;
            records.set(key, value);
            return 'OK';
        },
        async get(key) { return records.get(key) ?? null; },
        async eval(script, { keys, arguments: args }) {
            const [orderKey, observationKey, outputKey] = keys;
            const [serializedOrder, orderId, serializedRecord] = args;
            if (records.get(orderKey) !== serializedOrder) return [-2, 'Order changed'];
            const claimedBy = records.get(outputKey);
            if (claimedBy && claimedBy !== orderId) return [-1, 'output'];
            const existing = records.get(observationKey);
            if (existing) {
                const previous = JSON.parse(existing);
                const incoming = JSON.parse(serializedRecord);
                if (previous.txid !== incoming.txid || previous.outputIndex !== incoming.outputIndex) return [-1, 'order'];
                if (claimedBy !== orderId) return [-2, 'Missing reservation'];
                return [0, existing];
            }
            if (claimedBy) return [-2, 'Missing observation'];
            records.set(observationKey, serializedRecord);
            records.set(outputKey, orderId);
            return [1, serializedRecord];
        }
    };
    const order = {
        orderId: `preview-${'a'.repeat(32)}`, iaddress: 'i-owner',
        status: 'preview', paymentMatching: 'unavailable',
        amountSatoshis: '19153459', amountVrsc: '0.19153459',
        invoice: { qrString: 'server-only' }
    };
    return { client, records, order, store: createPremiumOrderStore(client) };
}

test('preview orders survive store recreation and concurrent creation cannot overwrite them', async () => {
    const { client, order, store } = fixture();
    const results = await Promise.allSettled([
        store.createPreview(order),
        store.createPreview({ ...order, iaddress: 'another-owner' })
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.match(results.find((result) => result.status === 'rejected').reason.message, /already exists/);
    assert.deepEqual(await createPremiumOrderStore(client).get(order.orderId), order);
});

function paymentFixture() {
    const f = fixture();
    f.order.currencyId = 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV';
    f.order.invoice.invoiceVersion = 4;
    const assessment = {
        txid: 'ab'.repeat(32), readOnly: true, premiumActivated: false, status: 'matched_confirmed',
        confirmations: 2, outputIndexes: [1], blockHash: 'cd'.repeat(32), blockHeight: 150,
        observedTip: 'ef'.repeat(32)
    };
    return { ...f, assessment };
}

test('confirmed observations reserve outputs atomically and retries preserve the first snapshot', async () => {
    const { client, records, store, order, assessment } = paymentFixture();
    await store.createPreview(order);
    const results = await Promise.all([
        store.recordConfirmedPayment(order, assessment),
        store.recordConfirmedPayment(order, { ...assessment, confirmations: 5 })
    ]);
    assert.equal(results.filter(result => result.created).length, 1);
    assert.deepEqual(results[0].record, results[1].record);
    assert.equal(results[0].record.confirmations, 2);
    assert.equal(records.size, 3);
    assert.deepEqual(await createPremiumOrderStore(client).getPaymentObservation(order.orderId), results[0].record);
    assert.deepEqual(await store.get(order.orderId), order);
    const secondOrder = { ...order, orderId: `preview-${'b'.repeat(32)}`, iaddress: 'another-owner' };
    await store.createPreview(secondOrder);
    await assert.rejects(store.recordConfirmedPayment(secondOrder, assessment), PaymentTrackingConflict);
    assert.equal(await store.getPaymentObservation(secondOrder.orderId), null);
    await assert.rejects(store.recordConfirmedPayment(order, { ...assessment, txid: '12'.repeat(32) }), PaymentTrackingConflict);
    assert.equal(records.size, 4);
});

test('invalid matches, changed orders and failed storage cannot create observations', async () => {
    const { client, records, store, order, assessment } = paymentFixture();
    await store.createPreview(order);
    for (const change of [
        { status: 'matched_unconfirmed', confirmations: 0 }, { status: 'expired' },
        { outputIndexes: [0, 1] }, { confirmations: 0 }, { blockHash: null },
        { blockHash: [assessment.blockHash] }, { blockHeight: -1 }, { premiumActivated: true }
    ]) {
        await assert.rejects(store.recordConfirmedPayment(order, { ...assessment, ...change }));
        assert.equal(records.size, 1);
    }
    await assert.rejects(store.recordConfirmedPayment({ ...order, iaddress: 'changed-owner' }, assessment), /storage failed/);
    client.isReady = false;
    await assert.rejects(store.recordConfirmedPayment(order, assessment), /storage is unavailable/);
    await assert.rejects(store.getPaymentObservation(order.orderId), /storage is unavailable/);
    client.isReady = true;
    client.eval = async () => { throw new Error('Redis write failed'); };
    await assert.rejects(store.recordConfirmedPayment(order, assessment), /Redis write failed/);
    assert.equal(records.size, 1);
});

test('corrupt or partially missing observations fail explicitly instead of looking saved', async () => {
    const { records, store, order, assessment } = paymentFixture();
    await store.createPreview(order);
    assert.equal(await store.getPaymentObservation(order.orderId), null);
    await store.recordConfirmedPayment(order, assessment);
    const observationKey = `premium:payments:observations:${order.orderId}`;
    const outputKey = `premium:payments:outputs:${order.currencyId}:${assessment.txid}:1`;
    records.delete(outputKey);
    await assert.rejects(store.getPaymentObservation(order.orderId), /reservation is missing/);
    await assert.rejects(store.recordConfirmedPayment(order, assessment), /storage failed/);
    records.set(outputKey, order.orderId);
    records.set(observationKey, 'not JSON');
    await assert.rejects(store.getPaymentObservation(order.orderId), SyntaxError);
});

test('missing orders are absent, while corrupt or unavailable storage fails explicitly', async () => {
    const { client, records, order, store } = fixture();
    assert.equal(await store.get(order.orderId), null);
    assert.equal(await store.get('../other'), null);
    records.set(`premium:orders:${order.orderId}`, JSON.stringify({ ...order, status: 'paid' }));
    await assert.rejects(store.get(order.orderId), /Invalid stored premium order/);
    records.set(`premium:orders:${order.orderId}`, 'not JSON');
    await assert.rejects(store.get(order.orderId), SyntaxError);
    client.isReady = false;
    await assert.rejects(store.createPreview(order), /storage is unavailable/);
    await assert.rejects(store.get(order.orderId), /storage is unavailable/);
});

test('the preview store cannot create payable or activated orders', async () => {
    const { store, order, records } = fixture();
    await assert.rejects(store.createPreview({ ...order, status: 'paid' }), /Invalid preview order/);
    await assert.rejects(store.createPreview({ ...order, paymentMatching: 'verified' }), /Invalid preview order/);
    assert.equal(records.size, 0);
});
