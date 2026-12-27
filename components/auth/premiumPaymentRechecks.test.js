import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createPremiumPaymentRechecker, startPremiumPaymentRechecks, paymentRecheckInterval } from './premiumPaymentRechecks.js';
import { PaymentRecheckLeaseLost } from './premiumOrders.js';

const serverSource = await readFile(new URL('../../index.js', import.meta.url), 'utf8');
const startupSource = serverSource.slice(serverSource.indexOf('const server = app.listen('));

function startupFixture({ ready = false, enabled = true, checkout = true } = {}) {
    const redisClient = new EventEmitter();
    redisClient.isReady = ready;
    const server = new EventEmitter();
    const starts = [];
    const logs = [];
    const store = {};
    const paidOrderStore = {};
    let onListen;
    let stops = 0;
    runInNewContext(startupSource, {
        PORT: 0, redisClient, premiumOrderStore: store, premiumPaidOrderStore: paidOrderStore,
        process: { env: { PREMIUM_PAYMENT_RECHECKS_ENABLED: String(enabled), PREMIUM_CHECKOUT_ENABLED: String(checkout) } },
        app: { listen(port, callback) { onListen = callback; return server; } },
        console: { log(...args) { logs.push(args); } },
        startPremiumPaymentRechecks(options) { starts.push(options); return async () => { stops++; }; }
    });
    onListen();
    return { redisClient, server, starts, logs, store, paidOrderStore, get stops() { return stops; } };
}

test('server startup waits for Redis readiness and starts payment monitoring exactly once', () => {
    const f = startupFixture();
    assert.equal(f.starts.length, 0);
    assert.ok(f.logs.some(([message]) => message === 'Premium payment rechecks waiting for Redis to become ready'));
    f.redisClient.isReady = true;
    f.redisClient.emit('ready');
    f.redisClient.emit('ready');
    assert.equal(f.starts.length, 1);
    assert.equal(f.starts[0].store, f.store);
    assert.equal(f.starts[0].paidOrderStore, f.paidOrderStore);
    f.server.emit('close');
    assert.equal(f.stops, 1);
});

test('closing before Redis is ready cancels the pending payment worker start', () => {
    const f = startupFixture();
    f.server.emit('close');
    assert.equal(f.redisClient.listenerCount('ready'), 0);
    f.redisClient.isReady = true;
    f.redisClient.emit('ready');
    assert.equal(f.starts.length, 0);
    assert.equal(f.stops, 0);
});

test('ready Redis starts immediately while payment feature flags remain respected', () => {
    const f = startupFixture({ ready: true, checkout: false });
    assert.equal(f.starts.length, 1);
    assert.equal(f.starts[0].paidOrderStore, undefined);
    assert.equal(f.redisClient.listenerCount('ready'), 0);
    f.server.emit('close');
    assert.equal(f.stops, 1);
    const disabled = startupFixture({ enabled: false });
    assert.equal(disabled.starts.length, 0);
    assert.equal(disabled.redisClient.listenerCount('ready'), 0);
});

test('cycle logging explains unavailable storage without exposing arbitrary private error messages', async () => {
    for (const [message, expected] of [
        ['Premium order storage is unavailable', 'Premium order storage is unavailable'],
        ['Premium payment storage is unavailable', 'Premium payment storage is unavailable'],
        ['private-invoice and private-token must not leak', 'Error']
    ]) {
        const f = fixture();
        f.store.acquireRecheckLease = async () => { throw new Error(message); };
        const stop = startPremiumPaymentRechecks(f.options);
        try {
            await new Promise(resolve => setImmediate(resolve));
            assert.deepEqual(f.logs, [['Premium payment recheck cycle failed:', expected]]);
            assert.doesNotMatch(JSON.stringify(f.logs), /private-/);
        } finally {
            await stop();
        }
    }
});

function fixture() {
    const orderId = `preview-${'a'.repeat(32)}`;
    const record = { orderId, iaddress: 'i-owner', currencyId: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV',
        amountSatoshis: '5000000', txid: 'ab'.repeat(32), outputIndex: 1,
        blockHash: 'cd'.repeat(32), blockHeight: 150, confirmations: 29,
        status: 'observed_confirmed', previewOnly: true, premiumActivated: false, recordedAt: 1000 };
    const order = { orderId, iaddress: record.iaddress, currencyId: record.currencyId,
        amountSatoshis: record.amountSatoshis, invoice: { invoiceVersion: 4, deepLink: 'private-invoice' } };
    let lease;
    let time = 100000;
    let latest;
    let assessment = { txid: record.txid, readOnly: true, premiumActivated: false, status: 'matched_confirmed',
        outputIndexes: [1], blockHash: record.blockHash, blockHeight: 150, confirmations: 30, observedTip: 'ef'.repeat(32) };
    let fetchResult = () => Response.json({ success: true, data: assessment });
    const logs = [];
    const requests = [];
    const store = {
        async acquireRecheckLease(token) { if (lease) return false; lease = token; return true; },
        async renewRecheckLease(token) { if (lease !== token) throw new PaymentRecheckLeaseLost(); },
        async releaseRecheckLease(token) { if (lease === token) lease = undefined; },
        async *paymentObservationIds() { yield orderId; yield orderId; },
        async getPaymentObservation() { return record; },
        async getPaymentRecheck() { return latest ?? null; },
        async get() { return order; },
        async savePaymentRecheck(savedRecord, check, token) {
            assert.equal(savedRecord, record);
            if (lease !== token) throw new PaymentRecheckLeaseLost();
            latest = structuredClone(check);
        }
    };
    const options = { store, apiUrl: 'https://login.example/api', invoiceServiceToken: 'private-token',
        now: () => time, logger: { error(...args) { logs.push(args); } },
        fetchImpl: async (url, init) => {
            requests.push({ url, init });
            assert.deepEqual(JSON.parse(init.body), { txid: record.txid, invoiceDeepLink: 'private-invoice' });
            return fetchResult(init);
        } };
    return { store, record, order, options, logs, requests,
        worker: createPremiumPaymentRechecker(options),
        advance() { time += paymentRecheckInterval; },
        setAssessment(value) { assessment = value; },
        setFetch(value) { fetchResult = value; },
        replaceLease(value) { lease = value; },
        get lease() { return lease; },
        get latest() { return latest; },
        get assessment() { return assessment; } };
}

test('automatic checks preserve the original recording through orphaning and reconfirmation', async () => {
    const f = fixture();
    const original = structuredClone(f.record);
    const order = structuredClone(f.order);
    assert.deepEqual(await f.worker.runOnce(), { checked: 1, skipped: false });
    assert.equal(f.latest.confirmations, 30);
    assert.equal(f.latest.blockChanged, false);
    const confirmed = f.assessment;
    f.advance();
    f.setAssessment({ ...confirmed, status: 'orphaned', confirmations: 0, blockHash: undefined, blockHeight: undefined });
    await f.worker.runOnce();
    assert.equal(f.latest.status, 'orphaned');
    assert.equal(f.latest.confirmations, 0);
    f.advance();
    f.setAssessment({ ...confirmed, status: 'matched_unconfirmed', confirmations: 0, blockHash: undefined, blockHeight: undefined });
    await f.worker.runOnce();
    assert.equal(f.latest.status, 'matched_unconfirmed');
    f.advance();
    f.setAssessment({ ...confirmed, blockHash: '12'.repeat(32), blockHeight: 151, confirmations: 2 });
    await f.worker.runOnce();
    assert.equal(f.latest.status, 'matched_confirmed');
    assert.equal(f.latest.blockChanged, true);
    assert.deepEqual(f.record, original);
    assert.deepEqual(f.order, order);
    assert.equal(f.record.premiumActivated, false);
});

test('unknown, ambiguous and invalid verification cannot become confirmed success', async () => {
    const f = fixture();
    const valid = f.assessment;
    for (const change of [
        { status: 'not_found', confirmations: 0, outputIndexes: [], blockHash: undefined, blockHeight: undefined },
        { status: 'not_matched', outputIndexes: [] },
        { status: 'ambiguous', outputIndexes: [0, 1] },
        { status: 'expired' }, { status: 'before_invoice' }
    ]) {
        f.setAssessment({ ...valid, ...change });
        await f.worker.runOnce();
        assert.equal(f.latest.status, change.status);
        f.advance();
    }
    for (const change of [
        { outputIndexes: [2] }, { blockHash: undefined, blockHeight: undefined },
        { premiumActivated: true }, { status: 'matched_unconfirmed', confirmations: 2 }
    ]) {
        f.setAssessment({ ...valid, ...change });
        await f.worker.runOnce();
        assert.equal(f.latest.status, 'verification_error');
        assert.equal(f.latest.confirmations, null);
        assert.equal(f.latest.observedTip, null);
        f.advance();
    }
    f.setFetch(() => { throw new Error('private-invoice and private-token must not leak'); });
    await f.worker.runOnce();
    assert.equal(f.latest.status, 'verification_error');
    assert.doesNotMatch(JSON.stringify({ latest: f.latest, logs: f.logs }), /private-/);
    f.advance();
    f.setFetch(() => Response.json({ success: true, data: valid }));
    await f.worker.runOnce();
    assert.equal(f.latest.status, 'matched_confirmed');
});

test('replicas cannot overlap and fresh checks are skipped without additional RPC calls', async () => {
    const f = fixture();
    let finish;
    let started;
    const pending = new Promise(resolve => { finish = resolve; });
    const ready = new Promise(resolve => { started = resolve; });
    f.setFetch(() => { started(); return pending; });
    const first = f.worker.runOnce();
    await ready;
    assert.deepEqual(await createPremiumPaymentRechecker(f.options).runOnce(), { checked: 0, skipped: true });
    finish(Response.json({ success: true, data: f.assessment }));
    await first;
    assert.deepEqual(await createPremiumPaymentRechecker(f.options).runOnce(), { checked: 0, skipped: false });
    assert.equal(f.requests.length, 1);
    assert.equal(f.lease, undefined);
});

test('a worker that loses its lease cannot save a stale result or release another worker', async () => {
    const f = fixture();
    f.setFetch(() => {
        f.replaceLease('replacement-worker');
        return Response.json({ success: true, data: f.assessment });
    });
    await assert.rejects(f.worker.runOnce(), PaymentRecheckLeaseLost);
    assert.equal(f.latest, undefined);
    assert.equal(f.lease, 'replacement-worker');
});

test('stopping background checks aborts an in-flight request without recording a false failure', async () => {
    const f = fixture();
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    f.setFetch(init => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true });
        started();
    }));
    const stop = startPremiumPaymentRechecks(f.options);
    await ready;
    await stop();
    assert.equal(f.requests[0].init.signal.aborted, true);
    assert.equal(f.latest, undefined);
    assert.equal(f.lease, undefined);
});

test('background passes run on startup and repeat only after the 60-second interval', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture();
    const stop = startPremiumPaymentRechecks(f.options);
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.requests.length, 1);
        t.mock.timers.tick(59999);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.requests.length, 1);
        f.advance();
        t.mock.timers.tick(1);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.requests.length, 2);
    } finally {
        await stop();
    }
    t.mock.timers.tick(60000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.requests.length, 2);
});

test('paid candidates share the fenced worker and invalid or orphaned checks cannot grant access', async () => {
    const f = fixture();
    const txid = '12'.repeat(32);
    const order = { orderId: `paid-${'b'.repeat(32)}`, kind: 'payable', candidate: { txid, outputIndex: 1 },
        invoice: { deepLink: 'private-paid-invoice' }, latestCheck: null };
    const originalCandidate = structuredClone(order.candidate);
    let status = 'matched_confirmed';
    let confirmations = 5;
    let unavailable = false;
    const options = { ...f.options,
        paidOrderStore: {
            async *paymentOrderIds() { yield order.orderId; },
            async get() { return order; },
            async applyPaymentCheck(stored, check, token) {
                assert.equal(stored, order);
                assert.equal(token, f.lease);
                order.latestCheck = structuredClone(check);
                return order;
            }
        },
        fetchImpl: async (url, init) => {
            const body = JSON.parse(init.body);
            if (body.txid === f.record.txid) return Response.json({ success: true, data: f.assessment });
            assert.deepEqual(body, { txid, invoiceDeepLink: 'private-paid-invoice' });
            if (unavailable) return Response.json({ success: false }, { status: 503 });
            return Response.json({ success: true, data: { txid, readOnly: true, premiumActivated: false, status,
                confirmations, outputIndexes: [1], observedTip: 'cd'.repeat(32),
                ...(status === 'matched_confirmed' ? { blockHash: 'ef'.repeat(32), blockHeight: 150 } : {}) } });
        }
    };
    const worker = createPremiumPaymentRechecker(options);
    assert.equal((await worker.runOnce()).checked, 2);
    assert.equal(order.latestCheck.confirmations, 5);
    f.advance();
    confirmations = 6;
    await worker.runOnce();
    assert.equal(order.latestCheck.confirmations, 6);
    f.advance();
    status = 'orphaned';
    confirmations = 0;
    await worker.runOnce();
    assert.equal(order.latestCheck.status, 'orphaned');
    f.advance();
    unavailable = true;
    await worker.runOnce();
    assert.equal(order.latestCheck.status, 'verification_error');
    assert.equal(order.latestCheck.confirmations, null);
    assert.deepEqual(order.candidate, originalCandidate);
    assert.equal(f.lease, undefined);
});
