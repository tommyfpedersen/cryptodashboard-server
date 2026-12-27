import { createHash } from 'node:crypto';
import { PaymentTrackingConflict, PaymentRecheckLeaseLost } from './premiumOrders.js';
import { paymentVerificationStatuses } from './premiumTransactionVerification.js';
import { isSupportedPremiumPlan } from './premiumPricing.js';

export const premiumMinimumConfirmations = 6;
export const premiumCheckMaxAge = 180000;
const dayMs = 24 * 60 * 60 * 1000;
const prefix = 'premium:paid-orders:';
const accountPrefix = 'premium:paid-grants:';
const mainnet = 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV';
const orderPattern = /^paid-[a-f0-9]{32}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const accountKey = owner => `${accountPrefix}${createHash('sha256').update(owner).digest('hex')}`;
const outputKey = (txid, index) => `premium:payments:outputs:${mainnet}:${txid}:${index}`;
const leaseKey = 'premium:payments:recheck-lease';
const checkoutLeaseKey = owner => `premium:paid-checkouts:${createHash('sha256').update(owner).digest('hex')}`;
const checkoutLeaseLifetime = 190000;

function validateGrant(id, grant, order) {
    if (!orderPattern.test(id) || !Number.isSafeInteger(grant?.startsAt) || grant.startsAt < 0 ||
        !Number.isSafeInteger(grant.endsAt) || grant.endsAt - grant.startsAt !== order.durationDays * dayMs) {
        throw new Error('Invalid premium grant');
    }
}

function eligibleCheck(check, now) {
    const age = check ? now - check.checkedAt : null;
    return check?.status === 'matched_confirmed' && check.confirmations >= premiumMinimumConfirmations &&
        age >= 0 && age <= premiumCheckMaxAge;
}

function validateCheck(check) {
    if (!check || !Number.isSafeInteger(check.checkedAt) || check.checkedAt < 0 ||
        ![...paymentVerificationStatuses, 'verification_error'].includes(check.status)) throw new Error('Invalid paid payment check');
    if (check.status === 'verification_error') {
        if (check.confirmations !== null || check.observedTip !== null || check.blockHash !== null || check.blockHeight !== null) {
            throw new Error('Invalid failed paid payment check');
        }
    } else if (!Number.isSafeInteger(check.confirmations) || check.confirmations < 0 ||
        typeof check.observedTip !== 'string' || !hashPattern.test(check.observedTip) ||
        (check.blockHash !== null && (typeof check.blockHash !== 'string' || !hashPattern.test(check.blockHash))) ||
        (check.blockHeight !== null && (!Number.isSafeInteger(check.blockHeight) || check.blockHeight < 0)) ||
        ((check.blockHash === null) !== (check.blockHeight === null)) ||
        (check.status === 'matched_confirmed' && (check.confirmations < 1 || check.blockHash === null))) {
        throw new Error('Invalid paid payment verification evidence');
    }
    return check;
}

function validateOrder(order) {
    if (!order || typeof order.orderId !== 'string' || !orderPattern.test(order.orderId) ||
        typeof order.iaddress !== 'string' || !order.iaddress || order.kind !== 'payable' ||
        !isSupportedPremiumPlan(order.priceUsd, order.durationDays) || order.currencyId !== mainnet ||
        typeof order.amountSatoshis !== 'string' || !/^[1-9]\d*$/.test(order.amountSatoshis) ||
        typeof order.amountVrsc !== 'string' || !/^\d+\.\d{8}$/.test(order.amountVrsc) ||
        BigInt(order.amountVrsc.replace('.', '')) !== BigInt(order.amountSatoshis) ||
        !Number.isSafeInteger(order.createdAt) || order.createdAt < 0) throw new Error('Invalid payable premium order');
    if (order.removedAt !== undefined && (!Number.isSafeInteger(order.removedAt) || order.removedAt < 0)) {
        throw new Error('Invalid checkout removal timestamp');
    }
    if (order.invoice === null) {
        if (order.candidate !== null || order.latestCheck !== null || !Number.isFinite(order.priceTimestampMs)) {
            throw new Error('Invalid preparing payable order');
        }
        return order;
    }
    if (order.invoice?.invoiceVersion !== 4 || order.invoice.orderId !== order.orderId ||
        order.invoice.currencyId !== mainnet || order.invoice.amountSatoshis !== order.amountSatoshis ||
        typeof order.invoice.recipient !== 'string' || !order.invoice.recipient ||
        typeof order.invoice.signingIdentity !== 'string' || !order.invoice.signingIdentity ||
        !/^x[1-9A-HJ-NP-Za-km-z]{33}$/.test(order.invoice.paymentTag) ||
        typeof order.invoice.deepLink !== 'string' ||
        !/^i[a-z0-9]{33}:\/\/x-callback-url\/i[a-z0-9]{33}\/[a-z0-9_-]+$/i.test(order.invoice.deepLink) ||
        !Number.isSafeInteger(order.invoice.expiryHeight) || order.invoice.expiryHeight < 30) {
        throw new Error('Invalid payable premium order');
    }
    if (order.candidate !== null && (!order.candidate || typeof order.candidate.txid !== 'string' ||
        !hashPattern.test(order.candidate.txid) || !Number.isSafeInteger(order.candidate.outputIndex) ||
        order.candidate.outputIndex < 0)) throw new Error('Invalid payable payment candidate');
    if (order.latestCheck !== null) validateCheck(order.latestCheck);
    return order;
}

const recordCandidate = `
local stored = redis.call('GET', KEYS[1])
if not stored then return {-2, 'missing'} end
local order = cjson.decode(stored)
if order.iaddress ~= ARGV[1] or order.kind ~= 'payable' then return {-2, 'owner'} end
local claimed = redis.call('GET', KEYS[2])
if claimed and claimed ~= order.orderId then return {-1, 'output'} end
if order.candidate ~= cjson.null then
    if order.candidate.txid ~= ARGV[2] or order.candidate.outputIndex ~= tonumber(ARGV[3]) then return {-1, 'order'} end
    if claimed ~= order.orderId then return {-2, 'reservation'} end
    return {0, stored}
end
if order.removedAt ~= nil then order.removedAt = nil end
order.candidate = {txid=ARGV[2], outputIndex=tonumber(ARGV[3])}
local result = cjson.encode(order)
redis.call('SET', KEYS[1], result)
redis.call('SET', KEYS[2], order.orderId)
return {1, result}
`;

const checkoutGuard = `
if KEYS[2] then
    if redis.call('GET', KEYS[2]) ~= ARGV[2] then return {-3, 'lease'} end
    for i = 3, #KEYS do
        local value = redis.call('GET', KEYS[i])
        if not value then return {-3, 'missing'} end
        local previous = cjson.decode(value)
        if previous.iaddress ~= incoming.iaddress or previous.candidate ~= cjson.null then
            return {-3, 'payment'}
        end
    end
end
`;

const prepareQuote = `
local incoming = cjson.decode(ARGV[1])
${checkoutGuard}
local existing = redis.call('GET', KEYS[1])
if existing then
    local previous = cjson.decode(existing)
    if previous.iaddress ~= incoming.iaddress then return {-1, 'owner'} end
    if previous.removedAt ~= nil then return {-4, 'removed'} end
    return {0, existing}
end
redis.call('SET', KEYS[1], ARGV[1])
return {1, ARGV[1]}
`;

const publishInvoice = `
local incoming = cjson.decode(ARGV[1])
${checkoutGuard}
local existing = redis.call('GET', KEYS[1])
if existing then
    local previous = cjson.decode(existing)
    if previous.iaddress ~= incoming.iaddress then return {-1, 'owner'} end
    if previous.removedAt ~= nil then return {-4, 'removed'} end
    if previous.invoice ~= cjson.null then return {0, existing} end
    if previous.priceUsd ~= incoming.priceUsd or previous.durationDays ~= incoming.durationDays
        or previous.amountSatoshis ~= incoming.amountSatoshis or previous.currencyId ~= incoming.currencyId
        or previous.priceTimestampMs ~= incoming.priceTimestampMs then return {-2, 'quote'} end
end
redis.call('SET', KEYS[1], ARGV[1])
return {1, ARGV[1]}
`;

const removeCheckout = `
if redis.call('GET', KEYS[2]) ~= ARGV[2] then return {-3, 'lease'} end
local stored = redis.call('GET', KEYS[1])
if not stored then return {-2, 'missing'} end
local order = cjson.decode(stored)
if order.iaddress ~= ARGV[1] or order.kind ~= 'payable' then return {-1, 'owner'} end
local value = redis.call('GET', KEYS[3])
local ledger = {}
if value then
    if not string.match(value, '^%s*{') then return {-2, 'ledger'} end
    ledger = cjson.decode(value)
end
if order.candidate ~= cjson.null or ledger[order.orderId] ~= nil then return {-1, 'paid'} end
if order.invoice == cjson.null then
    local age = tonumber(ARGV[3]) - order.priceTimestampMs
    if age <= 300000 then return {-1, 'active'} end
end
if order.removedAt ~= nil then return {0, stored} end
order.removedAt = tonumber(ARGV[3])
local result = cjson.encode(order)
redis.call('SET', KEYS[1], result)
return {1, result}
`;

const applyCheck = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return {0, 'lease'} end
local stored = redis.call('GET', KEYS[2])
if not stored or redis.call('GET', KEYS[3]) ~= ARGV[3] then return {-1, 'changed'} end
local order = cjson.decode(stored)
local expected = cjson.decode(ARGV[2])
if order.orderId ~= expected.orderId or order.iaddress ~= expected.iaddress or order.kind ~= 'payable'
    or order.priceUsd ~= expected.priceUsd or order.durationDays ~= expected.durationDays
    or order.amountSatoshis ~= expected.amountSatoshis or order.invoice.deepLink ~= expected.invoice.deepLink
    or order.candidate == cjson.null or order.candidate.txid ~= expected.candidate.txid
    or order.candidate.outputIndex ~= expected.candidate.outputIndex then return {-1, 'changed'} end
local previousTime = -1
local expectedTime = -1
if order.latestCheck ~= cjson.null then previousTime = order.latestCheck.checkedAt end
if expected.latestCheck ~= cjson.null then expectedTime = expected.latestCheck.checkedAt end
if previousTime ~= expectedTime then return {-1, 'changed'} end
local check = cjson.decode(ARGV[4])
if order.latestCheck ~= cjson.null and order.latestCheck.checkedAt > check.checkedAt then return {-1, 'newer'} end
local ledgerValue = redis.call('GET', KEYS[4])
local ledger = {}
if ledgerValue then ledger = cjson.decode(ledgerValue) end
local grant = ledger[order.orderId]
local created = false
if check.status == 'matched_confirmed' and check.confirmations >= tonumber(ARGV[5]) and not grant then
    local startsAt = check.checkedAt
    for id, previous in pairs(ledger) do
        if type(previous.startsAt) ~= 'number' or type(previous.endsAt) ~= 'number' or previous.endsAt <= previous.startsAt then
            return {-1, 'ledger'}
        end
        if previous.endsAt > startsAt then startsAt = previous.endsAt end
    end
    local endsAt = startsAt + tonumber(ARGV[6])
    if endsAt > 9007199254740991 then return {-1, 'overflow'} end
    ledger[order.orderId] = {startsAt=startsAt, endsAt=endsAt}
    created = true
end
order.latestCheck = check
local result = cjson.encode(order)
if created then redis.call('SET', KEYS[4], cjson.encode(ledger)) end
redis.call('SET', KEYS[2], result)
return {1, result}
`;

export function createPremiumPaidOrderStore(client) {
    function ready() { if (!client.isReady) throw new Error('Premium payment storage is unavailable'); }
    function validateCheckoutLease(owner, token) {
        if (typeof owner !== 'string' || !owner || typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) {
            throw new Error('Invalid premium checkout lease');
        }
    }
    function checkoutOptions(order, checkout) {
        const keys = [`${prefix}${order.orderId}`];
        const args = [JSON.stringify(order)];
        if (checkout) {
            validateCheckoutLease(order.iaddress, checkout.token);
            if (!Array.isArray(checkout.checkedOrderIds) ||
                checkout.checkedOrderIds.some(id => !orderPattern.test(id) || id === order.orderId) ||
                new Set(checkout.checkedOrderIds).size !== checkout.checkedOrderIds.length) {
                throw new Error('Invalid checked premium orders');
            }
            keys.push(checkoutLeaseKey(order.iaddress), ...checkout.checkedOrderIds.map(id => `${prefix}${id}`));
            args.push(checkout.token);
        }
        return { keys, arguments: args };
    }
    return {
        async acquireCheckoutLease(owner, token) {
            ready();
            validateCheckoutLease(owner, token);
            return await client.set(checkoutLeaseKey(owner), token, { NX: true, PX: checkoutLeaseLifetime }) === 'OK';
        },
        async releaseCheckoutLease(owner, token) {
            ready();
            validateCheckoutLease(owner, token);
            await client.eval(
                "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
                { keys: [checkoutLeaseKey(owner)], arguments: [token] });
        },
        async get(id) {
            if (!orderPattern.test(id)) return null;
            ready();
            const value = await client.get(`${prefix}${id}`);
            if (value === null) return null;
            const order = validateOrder(JSON.parse(value));
            if (order.orderId !== id) throw new Error('Payable order ID mismatch');
            return order;
        },
        async saveIssued(order, checkout) {
            ready();
            validateOrder(order);
            if (order.candidate !== null || order.latestCheck !== null) throw new Error('New payable order already has payment state');
            if (order.invoice === null) throw new Error('Cannot publish an unfinished invoice');
            if (order.removedAt !== undefined) throw new PaymentTrackingConflict('This checkout was removed.');
            const result = await client.eval(publishInvoice, checkoutOptions(order, checkout));
            if (result?.[0] === -3) throw new PaymentTrackingConflict('Checkout changed during payment checks. Refresh status; do not pay again.');
            if (result?.[0] === -1) throw new PaymentTrackingConflict('Payable order belongs to another account.');
            if (result?.[0] === -4) throw new PaymentTrackingConflict('This checkout was removed.');
            if (![0, 1].includes(result?.[0])) throw new Error('Payable invoice was not persisted or quote changed');
            const stored = validateOrder(JSON.parse(result[1]));
            if (stored.orderId !== order.orderId || stored.iaddress !== order.iaddress) throw new PaymentTrackingConflict('Payable order belongs to another account.');
            return stored;
        },
        async prepare(order, checkout) {
            ready();
            validateOrder(order);
            if (order.invoice !== null) throw new Error('Only an unissued quote can be prepared');
            if (order.removedAt !== undefined) throw new PaymentTrackingConflict('This checkout was removed.');
            const result = await client.eval(prepareQuote, checkoutOptions(order, checkout));
            if (result?.[0] === -3) throw new PaymentTrackingConflict('Checkout changed during payment checks. Refresh status; do not pay again.');
            if (result?.[0] === -1) throw new PaymentTrackingConflict('Payable order belongs to another account.');
            if (result?.[0] === -4) throw new PaymentTrackingConflict('This checkout was removed.');
            if (![0, 1].includes(result?.[0])) throw new Error('Payable quote was not persisted');
            const stored = validateOrder(JSON.parse(result[1]));
            if (stored.orderId !== order.orderId || stored.iaddress !== order.iaddress) throw new PaymentTrackingConflict('Payable order belongs to another account.');
            return stored;
        },
        async removeUnpaidOrder(order, token, now = Date.now()) {
            ready();
            validateOrder(order);
            validateCheckoutLease(order.iaddress, token);
            if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid checkout removal time');
            const result = await client.eval(removeCheckout, {
                keys: [`${prefix}${order.orderId}`, checkoutLeaseKey(order.iaddress), accountKey(order.iaddress)],
                arguments: [order.iaddress, token, String(now)]
            });
            if (result?.[0] === -3) throw new PaymentTrackingConflict('Checkout changed during removal. Refresh status; do not pay again.');
            if (result?.[0] === -1) throw new PaymentTrackingConflict('Paid, confirming, or active checkouts cannot be removed.');
            if (![0, 1].includes(result?.[0])) throw new Error('Checkout removal was not persisted');
            const stored = validateOrder(JSON.parse(result[1]));
            if (stored.orderId !== order.orderId || stored.iaddress !== order.iaddress || stored.candidate !== null ||
                stored.removedAt === undefined) throw new Error('Stored checkout removal mismatch');
            return stored;
        },
        async recordCandidate(order, assessment) {
            ready();
            validateOrder(order);
            if (!order.invoice || assessment.readOnly !== true || assessment.premiumActivated !== false ||
                !['matched_confirmed', 'matched_unconfirmed'].includes(assessment.status) ||
                typeof assessment.txid !== 'string' || !hashPattern.test(assessment.txid) ||
                !Array.isArray(assessment.outputIndexes) || assessment.outputIndexes.length !== 1 ||
                !Number.isSafeInteger(assessment.outputIndexes[0]) || assessment.outputIndexes[0] < 0) {
                throw new Error('Only an exact signed-invoice match can be submitted');
            }
            const index = assessment.outputIndexes[0];
            const result = await client.eval(recordCandidate, {
                keys: [`${prefix}${order.orderId}`, outputKey(assessment.txid, index)],
                arguments: [order.iaddress, assessment.txid, String(index)]
            });
            if (result?.[0] === -1) throw new PaymentTrackingConflict('This order or payment output already has a different reservation.');
            if (![0, 1].includes(result?.[0])) throw new Error('Payment candidate could not be persisted');
            const stored = validateOrder(JSON.parse(result[1]));
            if (stored.iaddress !== order.iaddress || stored.orderId !== order.orderId ||
                stored.candidate.txid !== assessment.txid || stored.candidate.outputIndex !== index) {
                throw new Error('Stored payment candidate mismatch');
            }
            return stored;
        },
        async *paymentOrderIds() {
            ready();
            for await (const key of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) yield key.slice(prefix.length);
        },
        async applyPaymentCheck(order, check, token) {
            ready();
            validateOrder(order);
            validateCheck(check);
            if (!order.candidate) throw new Error('Payable order has no submitted payment');
            const result = await client.eval(applyCheck, {
                keys: [leaseKey, `${prefix}${order.orderId}`, outputKey(order.candidate.txid, order.candidate.outputIndex), accountKey(order.iaddress)],
                arguments: [token, JSON.stringify(order), order.orderId, JSON.stringify(check),
                    String(premiumMinimumConfirmations), String(order.durationDays * dayMs)]
            });
            if (result?.[0] === 0) throw new PaymentRecheckLeaseLost('Paid payment check lost its lease');
            if (result?.[0] !== 1) throw new Error('Paid payment check changed concurrently or storage is inconsistent');
            return validateOrder(JSON.parse(result[1]));
        },
        async getAccess(owner, now = Date.now()) {
            ready();
            if (typeof owner !== 'string' || !owner || !Number.isSafeInteger(now) || now < 0) throw new Error('Invalid premium account query');
            const value = await client.get(accountKey(owner));
            if (value === null) return { premiumActive: false, expiresAt: null, remainingSeconds: 0 };
            const ledger = JSON.parse(value);
            if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) throw new Error('Invalid premium grant ledger');
            const intervals = [];
            for (const [id, grant] of Object.entries(ledger)) {
                const order = await this.get(id);
                if (!order || order.iaddress !== owner || !order.candidate) throw new Error('Premium grant order is missing');
                validateGrant(id, grant, order);
                const reservation = await client.get(outputKey(order.candidate.txid, order.candidate.outputIndex));
                if (reservation !== id) throw new Error('Premium grant output reservation is missing');
                if (eligibleCheck(order.latestCheck, now)) intervals.push(grant);
            }
            intervals.sort((a, b) => a.startsAt - b.startsAt);
            let expiresAt = null;
            for (const grant of intervals) {
                if (grant.startsAt <= now && grant.endsAt > now) expiresAt = Math.max(expiresAt ?? 0, grant.endsAt);
                else if (expiresAt !== null && grant.startsAt <= expiresAt) expiresAt = Math.max(expiresAt, grant.endsAt);
            }
            return { premiumActive: expiresAt !== null, expiresAt,
                remainingSeconds: expiresAt === null ? 0 : Math.ceil((expiresAt - now) / 1000) };
        },
        async getAccount(owner, now = Date.now(), { includeRemoved = false } = {}) {
            const access = await this.getAccess(owner, now);
            const value = await client.get(accountKey(owner));
            const ledger = value === null ? {} : JSON.parse(value);
            if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) throw new Error('Invalid premium grant ledger');
            const history = [];
            let subscriptionEndsAt = null;
            for (const [id, grant] of Object.entries(ledger)) {
                const order = await this.get(id);
                if (!order || order.iaddress !== owner || !order.candidate) throw new Error('Premium history order is missing');
                validateGrant(id, grant, order);
                subscriptionEndsAt = Math.max(subscriptionEndsAt ?? 0, grant.endsAt);
                history.push({
                    orderId: id, purchasedAt: order.createdAt, startsAt: grant.startsAt, endsAt: grant.endsAt,
                    amountVrsc: order.amountVrsc, priceUsd: order.priceUsd,
                    status: grant.endsAt <= now ? 'expired' : !eligibleCheck(order.latestCheck, now) ? 'suspended'
                        : grant.startsAt > now ? 'scheduled' : 'active'
                });
            }
            history.sort((a, b) => b.startsAt - a.startsAt || a.orderId.localeCompare(b.orderId));
            const pendingOrders = [];
            for await (const id of this.paymentOrderIds()) {
                const order = await this.get(id);
                if (!order) throw new Error('Payable order disappeared during account lookup');
                if (order.iaddress !== owner || Object.hasOwn(ledger, id)) continue;
                if (!includeRemoved && order.removedAt !== undefined && !order.candidate) continue;
                const age = now - (order.invoice ? order.issuedAt ?? order.createdAt : order.priceTimestampMs);
                pendingOrders.push({ ...paidOrderSummary(order), createdAt: order.createdAt,
                    resumable: order.candidate !== null || (age >= 0 && age <= (order.invoice ? 120000 : 300000)) });
            }
            pendingOrders.sort((a, b) => b.createdAt - a.createdAt || a.orderId.localeCompare(b.orderId));
            return { ...access, subscriptionEndsAt, hasUnexpiredSubscription: subscriptionEndsAt !== null && subscriptionEndsAt > now,
                history, pendingOrders };
        }
    };
}

export function paidOrderSummary(order) {
    return {
        orderId: order.orderId, payable: true, priceUsd: order.priceUsd, durationDays: order.durationDays,
        amountVrsc: order.amountVrsc, preparing: order.invoice === null, expiryHeight: order.invoice?.expiryHeight ?? null,
        minimumConfirmations: premiumMinimumConfirmations,
        candidate: order.candidate, latestCheck: order.latestCheck
    };
}
