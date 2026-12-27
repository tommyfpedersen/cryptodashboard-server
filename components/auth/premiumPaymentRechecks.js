import { randomBytes } from 'node:crypto';
import { PaymentRecheckLeaseLost } from './premiumOrders.js';
import { verifyPremiumTransaction } from './premiumTransactionVerification.js';

export const paymentRecheckInterval = 60000;

export function createPremiumPaymentRechecker({
    store, apiUrl = process.env.VERUS_LOGIN_SERVER_API,
    invoiceServiceToken = process.env.INVOICE_SERVICE_TOKEN, fetchImpl = fetch, now = Date.now, logger = console,
    paidOrderStore
}) {
    async function recheckPaidOrders(token, signal) {
        let checked = 0;
        const seen = new Set();
        for await (const id of paidOrderStore.paymentOrderIds()) {
            if (signal?.aborted) break;
            if (seen.has(id)) continue;
            seen.add(id);
            let order;
            try {
                await store.renewRecheckLease(token);
                order = await paidOrderStore.get(id);
                if (!order) throw new Error('Payable order disappeared');
                if (!order.candidate) continue;
                const age = order.latestCheck ? now() - order.latestCheck.checkedAt : null;
                if (age !== null && age >= 0 && age < paymentRecheckInterval) continue;
                const data = await verifyPremiumTransaction({ apiUrl, invoiceServiceToken,
                    txid: order.candidate.txid, invoiceDeepLink: order.invoice.deepLink, fetchImpl, signal });
                if (signal?.aborted) break;
                if (['matched_confirmed', 'matched_unconfirmed', 'orphaned', 'before_invoice', 'expired'].includes(data.status) &&
                    data.outputIndexes[0] !== order.candidate.outputIndex) throw new Error('Paid output changed');
                if (data.status === 'matched_confirmed' && data.blockHash === undefined) throw new Error('Paid confirmation has no block evidence');
                await paidOrderStore.applyPaymentCheck(order, {
                    checkedAt: now(), status: data.status, confirmations: data.confirmations,
                    observedTip: data.observedTip, blockHash: data.blockHash ?? null, blockHeight: data.blockHeight ?? null
                }, token);
                checked++;
            } catch (error) {
                if (signal?.aborted) break;
                if (error instanceof PaymentRecheckLeaseLost) throw error;
                logger.error('Paid payment recheck failed:', error.name);
                if (order?.candidate) {
                    try {
                        await paidOrderStore.applyPaymentCheck(order, {
                            checkedAt: now(), status: 'verification_error', confirmations: null,
                            observedTip: null, blockHash: null, blockHeight: null
                        }, token);
                        checked++;
                    } catch (storageError) {
                        if (storageError instanceof PaymentRecheckLeaseLost) throw storageError;
                        logger.error('Paid verification error could not be saved:', storageError.name);
                    }
                }
            }
        }
        return checked;
    }
    async function runOnce({ signal } = {}) {
        const token = randomBytes(16).toString('hex');
        if (!await store.acquireRecheckLease(token)) return { checked: 0, skipped: true };
        let checked = 0;
        try {
            const seen = new Set();
            for await (const orderId of store.paymentObservationIds()) {
                if (signal?.aborted) break;
                if (seen.has(orderId)) continue;
                seen.add(orderId);
                let record;
                try {
                    await store.renewRecheckLease(token);
                    record = await store.getPaymentObservation(orderId);
                    if (!record) throw new Error('Recorded payment disappeared');
                    const previous = await store.getPaymentRecheck(orderId);
                    const age = previous ? now() - previous.checkedAt : null;
                    if (age !== null && age >= 0 && age < paymentRecheckInterval) continue;
                    const order = await store.get(orderId);
                    if (!order || order.iaddress !== record.iaddress || order.currencyId !== record.currencyId ||
                        order.amountSatoshis !== record.amountSatoshis || order.invoice?.invoiceVersion !== 4 ||
                        typeof order.invoice.deepLink !== 'string') {
                        throw new Error('Recorded payment order is missing or inconsistent');
                    }
                    const data = await verifyPremiumTransaction({
                        apiUrl, invoiceServiceToken, txid: record.txid, invoiceDeepLink: order.invoice.deepLink, fetchImpl, signal
                    });
                    if (signal?.aborted) break;
                    if (['matched_confirmed', 'matched_unconfirmed', 'orphaned', 'before_invoice', 'expired'].includes(data.status) &&
                        data.outputIndexes[0] !== record.outputIndex) {
                        throw new Error('Verifier changed the recorded output');
                    }
                    if (data.status === 'matched_confirmed' && data.blockHash === undefined) {
                        throw new Error('Confirmed recheck has no block evidence');
                    }
                    await store.savePaymentRecheck(record, {
                        orderId, txid: record.txid, outputIndex: record.outputIndex, checkedAt: now(),
                        status: data.status, confirmations: data.confirmations, observedTip: data.observedTip,
                        blockHash: data.blockHash ?? null, blockHeight: data.blockHeight ?? null,
                        blockChanged: data.blockHash === undefined ? null : data.blockHash !== record.blockHash
                    }, token);
                    checked++;
                } catch (error) {
                    if (signal?.aborted) break;
                    if (error instanceof PaymentRecheckLeaseLost) throw error;
                    logger.error('Premium payment recheck failed:', error.name);
                    if (record) {
                        try {
                            await store.savePaymentRecheck(record, {
                                orderId, txid: record.txid, outputIndex: record.outputIndex, checkedAt: now(),
                                status: 'verification_error', confirmations: null, observedTip: null,
                                blockHash: null, blockHeight: null, blockChanged: null
                            }, token);
                            checked++;
                        } catch (storageError) {
                            if (storageError instanceof PaymentRecheckLeaseLost) throw storageError;
                            logger.error('Premium payment recheck error could not be saved:', storageError.name);
                        }
                    }
                }
            }
            if (paidOrderStore && !signal?.aborted) checked += await recheckPaidOrders(token, signal);
            return { checked, skipped: false };
        } finally {
            await store.releaseRecheckLease(token);
        }
    }
    return { runOnce };
}

export function startPremiumPaymentRechecks(options) {
    const rechecker = createPremiumPaymentRechecker(options);
    const controller = new AbortController();
    const logger = options.logger ?? console;
    let timer;
    let pending;
    async function tick() {
        try {
            await rechecker.runOnce({ signal: controller.signal });
        } catch (error) {
            if (!controller.signal.aborted) {
                const reason = ['Premium order storage is unavailable', 'Premium payment storage is unavailable']
                    .includes(error.message) ? error.message : error.name;
                logger.error('Premium payment recheck cycle failed:', reason);
            }
        } finally {
            if (!controller.signal.aborted) {
                timer = setTimeout(() => { pending = tick(); }, paymentRecheckInterval);
                timer.unref();
            }
        }
    }
    pending = tick();
    return async function stop() {
        controller.abort();
        clearTimeout(timer);
        await pending;
    };
}
