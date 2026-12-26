import { paymentVerificationStatuses } from './premiumTransactionVerification.js';

const prefix = 'premium:orders:';
const observationPrefix = 'premium:payments:observations:';
const outputPrefix = 'premium:payments:outputs:';
const checkPrefix = 'premium:payments:checks:';
const recheckLeaseKey = 'premium:payments:recheck-lease';
const leaseLifetime = 180000;
const mainnet = 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV';
const orderPattern = /^preview-[a-f0-9]{32}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const saveObservation = `
local storedOrder = redis.call('GET', KEYS[1])
local existing = redis.call('GET', KEYS[2])
local claimedBy = redis.call('GET', KEYS[3])
if storedOrder ~= ARGV[1] then return {-2, 'Order changed or unavailable'} end
if claimedBy and claimedBy ~= ARGV[2] then return {-1, 'output'} end
if existing then
    local previous = cjson.decode(existing)
    local incoming = cjson.decode(ARGV[3])
    if previous.txid ~= incoming.txid or previous.outputIndex ~= incoming.outputIndex then
        return {-1, 'order'}
    end
    if claimedBy ~= ARGV[2] then return {-2, 'Payment output reservation is missing'} end
    return {0, existing}
end
if claimedBy then return {-2, 'Payment observation is missing'} end
redis.call('SET', KEYS[2], ARGV[3])
redis.call('SET', KEYS[3], ARGV[2])
return {1, ARGV[3]}
`;

export class PaymentTrackingConflict extends Error {}
export class PaymentRecheckLeaseLost extends Error {}

const saveRecheck = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if redis.call('GET', KEYS[2]) ~= ARGV[2] or redis.call('GET', KEYS[3]) ~= ARGV[3] then return -1 end
local existing = redis.call('GET', KEYS[4])
if existing and cjson.decode(existing).checkedAt > cjson.decode(ARGV[4]).checkedAt then return -2 end
redis.call('SET', KEYS[4], ARGV[4])
return 1
`;

function validateRecheck(check) {
    if (!check || typeof check.orderId !== 'string' || !orderPattern.test(check.orderId) ||
        typeof check.txid !== 'string' || !hashPattern.test(check.txid) ||
        !Number.isSafeInteger(check.outputIndex) || check.outputIndex < 0 ||
        !Number.isSafeInteger(check.checkedAt) || check.checkedAt < 0 ||
        ![...paymentVerificationStatuses, 'verification_error'].includes(check.status)) {
        throw new Error('Invalid payment recheck');
    }
    if (check.status === 'verification_error') {
        if (check.confirmations !== null || check.observedTip !== null || check.blockHash !== null ||
            check.blockHeight !== null || check.blockChanged !== null) throw new Error('Invalid failed payment recheck');
    } else if (!Number.isSafeInteger(check.confirmations) || check.confirmations < 0 ||
        typeof check.observedTip !== 'string' || !hashPattern.test(check.observedTip) ||
        (check.blockHash !== null && (typeof check.blockHash !== 'string' || !hashPattern.test(check.blockHash))) ||
        (check.blockHeight !== null && (!Number.isSafeInteger(check.blockHeight) || check.blockHeight < 0)) ||
        ((check.blockHash === null) !== (check.blockHeight === null)) ||
        (check.blockChanged !== null && typeof check.blockChanged !== 'boolean') ||
        (check.blockHash === null ? check.blockChanged !== null : typeof check.blockChanged !== 'boolean') ||
        (['not_found', 'matched_unconfirmed', 'orphaned'].includes(check.status) && check.confirmations !== 0) ||
        (['before_invoice', 'expired'].includes(check.status) && check.confirmations < 1) ||
        (check.status === 'matched_confirmed' && (check.confirmations < 1 || check.blockHash === null ||
            typeof check.blockChanged !== 'boolean'))) {
        throw new Error('Invalid successful payment recheck');
    }
    return {
        orderId: check.orderId, txid: check.txid, outputIndex: check.outputIndex, checkedAt: check.checkedAt,
        status: check.status, confirmations: check.confirmations, observedTip: check.observedTip,
        blockHash: check.blockHash, blockHeight: check.blockHeight, blockChanged: check.blockChanged
    };
}

function validateObservation(record) {
    if (!record || !orderPattern.test(record.orderId) ||
        typeof record.iaddress !== 'string' || !record.iaddress ||
        record.currencyId !== mainnet || typeof record.amountSatoshis !== 'string' ||
        !/^[1-9]\d*$/.test(record.amountSatoshis) ||
        record.previewOnly !== true || record.premiumActivated !== false ||
        record.status !== 'observed_confirmed' || typeof record.txid !== 'string' || !hashPattern.test(record.txid) ||
        !Number.isSafeInteger(record.outputIndex) || record.outputIndex < 0 ||
        typeof record.blockHash !== 'string' || !hashPattern.test(record.blockHash) ||
        typeof record.observedTip !== 'string' || !hashPattern.test(record.observedTip) ||
        !Number.isSafeInteger(record.blockHeight) || record.blockHeight < 0 ||
        !Number.isSafeInteger(record.confirmations) || record.confirmations < 1 ||
        !Number.isSafeInteger(record.recordedAt) || record.recordedAt < 0) {
        throw new Error('Invalid stored payment observation');
    }
    return record;
}

export function createPremiumOrderStore(client) {
    return {
        async createPreview(order) {
            if (!/^preview-[a-f0-9]{32}$/.test(order.orderId) ||
                typeof order.iaddress !== 'string' || !order.iaddress ||
                order.status !== 'preview' || order.paymentMatching !== 'unavailable') {
                throw new Error('Invalid preview order');
            }
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            const saved = await client.set(`${prefix}${order.orderId}`, JSON.stringify(order), { NX: true });
            if (saved !== 'OK') throw new Error('Premium order already exists');
        },
        async get(orderId) {
            if (!/^preview-[a-f0-9]{32}$/.test(orderId)) return null;
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            const value = await client.get(`${prefix}${orderId}`);
            if (value === null) return null;
            const order = JSON.parse(value);
            if (order.orderId !== orderId || order.status !== 'preview' ||
                order.paymentMatching !== 'unavailable' || typeof order.iaddress !== 'string') {
                throw new Error('Invalid stored premium order');
            }
            return order;
        },
        async recordConfirmedPayment(order, assessment) {
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            if (!order || !orderPattern.test(order.orderId) || order.status !== 'preview' ||
                order.paymentMatching !== 'unavailable' || order.invoice?.invoiceVersion !== 4 ||
                assessment?.readOnly !== true || assessment.premiumActivated !== false ||
                assessment.status !== 'matched_confirmed' || !Array.isArray(assessment.outputIndexes) ||
                assessment.outputIndexes.length !== 1) {
                throw new Error('Only verified confirmed preview payments can be recorded');
            }
            const record = validateObservation({
                orderId: order.orderId, iaddress: order.iaddress, currencyId: order.currencyId,
                amountSatoshis: order.amountSatoshis, previewOnly: true, premiumActivated: false,
                status: 'observed_confirmed', txid: assessment.txid, outputIndex: assessment.outputIndexes[0],
                blockHash: assessment.blockHash, blockHeight: assessment.blockHeight,
                confirmations: assessment.confirmations, observedTip: assessment.observedTip, recordedAt: Date.now()
            });
            const result = await client.eval(saveObservation, {
                keys: [`${prefix}${order.orderId}`, `${observationPrefix}${order.orderId}`,
                    `${outputPrefix}${record.currencyId}:${record.txid}:${record.outputIndex}`],
                arguments: [JSON.stringify(order), order.orderId, JSON.stringify(record)]
            });
            if (result?.[0] === -1) {
                throw new PaymentTrackingConflict(result[1] === 'output'
                    ? 'This payment output is already recorded for another order.'
                    : 'This order already has a different recorded payment.');
            }
            if (!Array.isArray(result) || ![0, 1].includes(result[0]) || typeof result[1] !== 'string') {
                throw new Error('Payment observation storage failed');
            }
            const saved = validateObservation(JSON.parse(result[1]));
            if (saved.orderId !== order.orderId || saved.iaddress !== order.iaddress ||
                saved.currencyId !== record.currencyId || saved.amountSatoshis !== record.amountSatoshis ||
                saved.txid !== record.txid || saved.outputIndex !== record.outputIndex) {
                throw new Error('Stored payment observation does not match the order');
            }
            return { created: result[0] === 1, record: saved };
        },
        async getPaymentObservation(orderId) {
            if (!orderPattern.test(orderId)) throw new Error('Invalid payment observation order');
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            const value = await client.get(`${observationPrefix}${orderId}`);
            if (value === null) return null;
            const record = validateObservation(JSON.parse(value));
            if (record.orderId !== orderId) throw new Error('Stored payment observation order mismatch');
            const claimedBy = await client.get(`${outputPrefix}${record.currencyId}:${record.txid}:${record.outputIndex}`);
            if (claimedBy !== orderId) throw new Error('Stored payment output reservation is missing');
            return record;
        },
        async *paymentObservationIds() {
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            for await (const key of client.scanIterator({ MATCH: `${observationPrefix}*`, COUNT: 100 })) {
                yield key.slice(observationPrefix.length);
            }
        },
        async acquireRecheckLease(token) {
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            if (!/^[a-f0-9]{32}$/.test(token)) throw new Error('Invalid payment recheck lease');
            return await client.set(recheckLeaseKey, token, { NX: true, PX: leaseLifetime }) === 'OK';
        },
        async renewRecheckLease(token) {
            const renewed = await client.eval(
                "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end return redis.call('PEXPIRE', KEYS[1], ARGV[2])",
                { keys: [recheckLeaseKey], arguments: [token, String(leaseLifetime)] });
            if (renewed !== 1) throw new PaymentRecheckLeaseLost('Payment recheck lease was lost');
        },
        async releaseRecheckLease(token) {
            await client.eval(
                "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
                { keys: [recheckLeaseKey], arguments: [token] });
        },
        async savePaymentRecheck(record, check, token) {
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            validateObservation(record);
            const validated = validateRecheck(check);
            if (check.orderId !== record.orderId || check.txid !== record.txid || check.outputIndex !== record.outputIndex) {
                throw new Error('Payment recheck does not match the recorded output');
            }
            if (check.blockChanged !== (check.blockHash === null ? null : check.blockHash !== record.blockHash)) {
                throw new Error('Payment recheck block change is inconsistent');
            }
            const result = await client.eval(saveRecheck, {
                keys: [recheckLeaseKey, `${observationPrefix}${record.orderId}`,
                    `${outputPrefix}${record.currencyId}:${record.txid}:${record.outputIndex}`, `${checkPrefix}${record.orderId}`],
                arguments: [token, JSON.stringify(record), record.orderId, JSON.stringify(validated)]
            });
            if (result === 0) throw new PaymentRecheckLeaseLost('Payment recheck lease was lost before saving');
            if (result !== 1) throw new Error('Payment recheck storage failed or a newer check exists');
        },
        async getPaymentRecheck(orderId) {
            if (!orderPattern.test(orderId)) throw new Error('Invalid payment recheck order');
            if (!client.isReady) throw new Error('Premium order storage is unavailable');
            const value = await client.get(`${checkPrefix}${orderId}`);
            if (value === null) return null;
            const check = validateRecheck(JSON.parse(value));
            const observation = await client.get(`${observationPrefix}${orderId}`);
            const record = observation === null ? null : validateObservation(JSON.parse(observation));
            if (!record || check.orderId !== orderId || check.txid !== record.txid || check.outputIndex !== record.outputIndex) {
                throw new Error('Stored payment recheck does not match the recorded output');
            }
            if (check.blockChanged !== (check.blockHash === null ? null : check.blockHash !== record.blockHash)) {
                throw new Error('Stored payment recheck block change is inconsistent');
            }
            return check;
        }
    };
}

export function paymentObservationSummary(record) {
    return {
        orderId: record.orderId, previewOnly: true, premiumActivated: false, status: record.status,
        txid: record.txid, outputIndex: record.outputIndex, blockHash: record.blockHash,
        blockHeight: record.blockHeight, confirmations: record.confirmations,
        observedTip: record.observedTip, recordedAt: record.recordedAt
    };
}

export function premiumOrderSummary(order) {
    return {
        orderId: order.orderId,
        status: order.status,
        previewOnly: true,
        priceUsd: order.priceUsd,
        durationDays: order.durationDays,
        amountVrsc: order.amountVrsc,
        paymentMatching: order.paymentMatching,
        ...(order.invoice?.invoiceVersion === 4 ? { walletTestAvailable: true } : {})
    };
}
