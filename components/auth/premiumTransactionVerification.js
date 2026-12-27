export const paymentVerificationStatuses = ['not_found', 'not_matched', 'ambiguous', 'matched_unconfirmed',
    'matched_confirmed', 'orphaned', 'before_invoice', 'expired'];

export async function verifyPremiumTransaction({ apiUrl, invoiceServiceToken, txid, invoiceDeepLink, fetchImpl = fetch, signal }) {
    if (!apiUrl || !invoiceServiceToken || !/^[a-f0-9]{64}$/.test(txid) || typeof invoiceDeepLink !== 'string') {
        throw new Error('Transaction verifier is not configured or input is invalid');
    }
    const timeout = AbortSignal.timeout(120000);
    const response = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/invoices/verify-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${invoiceServiceToken}` },
        body: JSON.stringify({ txid, invoiceDeepLink }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    const result = await response.json();
    if (!response.ok || result.success !== true) throw new Error('Invalid transaction verification response');
    return validateTransactionVerification(result.data, txid);
}

function validateTransactionVerification(data, txid) {
    if (data?.txid !== txid ||
        data.readOnly !== true || data.premiumActivated !== false || !paymentVerificationStatuses.includes(data.status) ||
        !Number.isSafeInteger(data.confirmations) || data.confirmations < 0 ||
        !Array.isArray(data.outputIndexes) ||
        data.outputIndexes.some(index => !Number.isSafeInteger(index) || index < 0) ||
        new Set(data.outputIndexes).size !== data.outputIndexes.length ||
        typeof data.observedTip !== 'string' || !/^[a-f0-9]{64}$/.test(data.observedTip)) {
        throw new Error('Invalid transaction verification response');
    }
    if ((['matched_confirmed', 'before_invoice', 'expired'].includes(data.status) && data.confirmations < 1) ||
        (['matched_unconfirmed', 'orphaned', 'not_found'].includes(data.status) && data.confirmations !== 0) ||
        (['matched_confirmed', 'matched_unconfirmed', 'orphaned', 'before_invoice', 'expired'].includes(data.status) &&
            data.outputIndexes.length !== 1) ||
        (['not_found', 'not_matched'].includes(data.status) && data.outputIndexes.length !== 0) ||
        (data.status === 'ambiguous' && data.outputIndexes.length < 2)) {
        throw new Error('Inconsistent transaction verification response');
    }
    if ((data.blockHeight !== undefined || data.blockHash !== undefined) &&
        (!Number.isSafeInteger(data.blockHeight) || data.blockHeight < 0 ||
            typeof data.blockHash !== 'string' || !/^[a-f0-9]{64}$/.test(data.blockHash))) {
        throw new Error('Invalid transaction verification block');
    }
    return {
        txid, readOnly: true, premiumActivated: false, status: data.status, confirmations: data.confirmations,
        outputIndexes: data.outputIndexes, observedTip: data.observedTip,
        ...(data.blockHeight !== undefined ? { blockHeight: data.blockHeight, blockHash: data.blockHash } : {})
    };
}

export async function findPremiumPayment({ apiUrl, invoiceServiceToken, invoiceDeepLink, fetchImpl = fetch, signal }) {
    if (!apiUrl || !invoiceServiceToken || typeof invoiceDeepLink !== 'string') {
        throw new Error('Payment discovery is not configured');
    }
    const timeout = AbortSignal.timeout(120000);
    const response = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/invoices/find-payment`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${invoiceServiceToken}` },
        body: JSON.stringify({ invoiceDeepLink }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    const result = await response.json();
    const data = result.data;
    if (!response.ok || result.success !== true || data?.readOnly !== true || data.premiumActivated !== false ||
        !['matched', 'not_found', 'ambiguous', 'expired'].includes(data.status) ||
        typeof data.observedTip !== 'string' || !/^[a-f0-9]{64}$/.test(data.observedTip) ||
        (data.status === 'matched' ? !data.payment : data.payment !== null)) {
        throw new Error('Invalid payment discovery response');
    }
    if (data.payment) {
        if (typeof data.payment.txid !== 'string' || !/^[a-f0-9]{64}$/.test(data.payment.txid)) {
            throw new Error('Invalid discovered transaction');
        }
        const payment = validateTransactionVerification(data.payment, data.payment.txid);
        if (!['matched_confirmed', 'matched_unconfirmed'].includes(payment.status) || payment.outputIndexes.length !== 1 ||
            payment.observedTip !== data.observedTip || (payment.status === 'matched_confirmed' && !payment.blockHash)) {
            throw new Error('Invalid discovered payment evidence');
        }
        return { status: data.status, payment };
    }
    return { status: data.status, payment: null };
}
