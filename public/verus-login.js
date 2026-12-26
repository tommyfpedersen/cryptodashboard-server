function initVerusLogin() {
    const login = document.getElementById('verus-login-button');
    const logout = document.getElementById('verus-logout-button');
    const sessionStatus = document.getElementById('verus-session-status');
    const dialog = document.getElementById('verus-login-dialog');
    const status = document.getElementById('verus-login-status');
    const qr = document.getElementById('verus-login-qr');
    const link = document.getElementById('verus-login-link');
    const retry = document.getElementById('verus-login-retry');
    const title = document.getElementById('verus-login-title');
    const loginView = document.getElementById('verus-login-view');
    const accountView = document.getElementById('verus-account-view');
    const accountName = document.getElementById('verus-account-name');
    const accountAddress = document.getElementById('verus-account-address');
    const accountBalance = document.getElementById('verus-account-balance');
    const accountStatus = document.getElementById('verus-account-status');
    const premiumStatus = document.getElementById('verus-premium-status');
    const checkoutButton = document.getElementById('verus-checkout-button');
    const refreshButton = document.getElementById('verus-premium-refresh-button');
    const accessStatus = document.getElementById('verus-premium-access-status');
    const history = document.getElementById('verus-subscription-history');
    const historyStatus = document.getElementById('verus-subscription-history-status');
    const pendingOrders = document.getElementById('verus-pending-orders');
    const paidView = document.getElementById('verus-paid-order-view');
    const paidQr = document.getElementById('verus-paid-invoice-qr');
    const paidLink = document.getElementById('verus-paid-invoice-link');
    const paidInvoiceButton = document.getElementById('verus-paid-invoice-button');
    const paidForm = document.getElementById('verus-paid-payment-form');
    const paidTxid = document.getElementById('verus-paid-transaction-id');
    const paidStatus = document.getElementById('verus-paid-status');
    const paidSubmitButton = document.getElementById('verus-paid-submit-button');
    let paidOrderId, checkoutRequestId, paidController, accessController, balanceController, controller, pollTimer;
    let checkoutAvailable = false;
    let canBuyPremium = false;
    let loggedIn = false;
    let sessionUncertain = false;

    function clearPayment() {
        paidController?.abort();
        paidOrderId = null;
        paidView.hidden = true;
        paidQr.hidden = true;
        paidQr.removeAttribute('src');
        paidLink.hidden = true;
        paidLink.removeAttribute('href');
        paidTxid.value = '';
        paidStatus.textContent = '';
        paidInvoiceButton.disabled = false;
        paidSubmitButton.disabled = false;
        checkoutButton.disabled = false;
    }

    function showIdentity(identity) {
        clearPayment();
        accessController?.abort();
        checkoutAvailable = false;
        canBuyPremium = false;
        checkoutButton.hidden = true;
        checkoutRequestId = null;
        history.replaceChildren();
        pendingOrders.replaceChildren();
        historyStatus.textContent = '';
        accessStatus.textContent = '';
        loggedIn = Boolean(identity);
        sessionUncertain = false;
        login.textContent = identity ? identity.name : 'Login with your VerusID';
        login.title = identity ? identity.iaddress : '';
        accountName.textContent = identity ? identity.name : '';
        accountAddress.textContent = identity ? identity.iaddress : '';
        accountBalance.textContent = '';
        accountBalance.hidden = !identity;
        accountStatus.textContent = '';
        logout.hidden = !identity;
        premiumStatus.textContent = '';
        document.dispatchEvent(new Event('verus-session-changed'));
    }

    async function request(url, options = {}) {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
        const result = await response.json();
        if (!response.ok || result.success !== true) throw new Error(result.error || 'Verus login request failed.');
        return result;
    }

    async function loadBalance() {
        balanceController?.abort();
        balanceController = new AbortController();
        const { signal } = balanceController;
        accountBalance.textContent = 'Loading VRSC balance...';
        try {
            const result = await request('/auth/balance', { signal });
            if (signal.aborted) return;
            if (typeof result.data?.balance !== 'number' || !Number.isFinite(result.data.balance) || result.data.balance < 0) {
                throw new Error('VRSC balance unavailable. Please try again.');
            }
            accountBalance.textContent = `Balance: ${result.data.balance.toLocaleString(undefined, { maximumFractionDigits: 8 })} VRSC`;
        } catch (error) {
            if (signal.aborted) return;
            console.error('VerusID balance lookup failed:', error);
            accountBalance.textContent = error.message;
        }
    }

    function renderSubscriptions(data) {
        const labels = { active: 'Active', scheduled: 'Scheduled', expired: 'Expired', suspended: 'Paused' };
        const rows = data.history.map(entry => {
            if (!/^paid-[a-f0-9]{32}$/.test(entry.orderId) || !Object.hasOwn(labels, entry.status) ||
                entry.priceUsd !== '0.10' || typeof entry.amountVrsc !== 'string' || !/^\d+\.\d{8}$/.test(entry.amountVrsc) ||
                !Number.isSafeInteger(entry.startsAt) || !Number.isSafeInteger(entry.endsAt) || entry.endsAt <= entry.startsAt) {
                throw new Error('Invalid subscription history response.');
            }
            const row = document.createElement('li');
            const amount = document.createElement('strong');
            amount.textContent = `$${entry.priceUsd} — ${entry.amountVrsc} VRSC`;
            const dates = document.createElement('p');
            dates.textContent = `${new Date(entry.startsAt).toLocaleString()} — ${new Date(entry.endsAt).toLocaleString()}`;
            const state = document.createElement('span');
            state.textContent = !data.checkoutAvailable && entry.status !== 'expired' ? 'Paused' : labels[entry.status];
            row.appendChild(amount);
            row.appendChild(dates);
            row.appendChild(state);
            return row;
        });
        const pending = data.pendingOrders.map(order => {
            if (!/^paid-[a-f0-9]{32}$/.test(order.orderId) || typeof order.resumable !== 'boolean') {
                throw new Error('Invalid pending checkout response.');
            }
            const row = document.createElement('li');
            const text = document.createElement('p');
            text.textContent = order.candidate ? 'Payment awaiting verification. Do not pay again.' : 'Unfinished checkout.';
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = order.candidate ? 'View payment' : 'Continue checkout';
            button.disabled = !data.checkoutAvailable;
            button.addEventListener('click', () => loadPaidOrder(order.orderId));
            row.appendChild(text);
            row.appendChild(button);
            return row;
        });
        history.replaceChildren(...rows);
        pendingOrders.replaceChildren(...pending);
        historyStatus.textContent = rows.length ? '' : 'No paid subscriptions yet.';
    }

    async function loadPremiumAccount() {
        accessController?.abort();
        accessController = new AbortController();
        const { signal } = accessController;
        checkoutAvailable = false;
        canBuyPremium = false;
        checkoutButton.hidden = true;
        refreshButton.disabled = true;
        accessStatus.textContent = 'Checking premium status...';
        historyStatus.textContent = 'Loading subscription history...';
        history.replaceChildren();
        pendingOrders.replaceChildren();
        try {
            const { data } = await request('/auth/premium-account', { signal });
            if (signal.aborted) return;
            if (typeof data?.premiumActive !== 'boolean' || typeof data.checkoutAvailable !== 'boolean' ||
                typeof data.hasUnexpiredSubscription !== 'boolean' || !Array.isArray(data.history) || !Array.isArray(data.pendingOrders) ||
                data.minimumConfirmations !== 6 || !Number.isSafeInteger(data.remainingSeconds) || data.remainingSeconds < 0 ||
                (data.subscriptionEndsAt !== null && !Number.isSafeInteger(data.subscriptionEndsAt)) ||
                (data.hasUnexpiredSubscription && data.subscriptionEndsAt === null) ||
                (data.premiumActive ? !Number.isSafeInteger(data.expiresAt) || data.remainingSeconds < 1 || !data.hasUnexpiredSubscription :
                    data.expiresAt !== null || data.remainingSeconds !== 0)) throw new Error('Invalid premium account response.');
            renderSubscriptions(data);
            checkoutAvailable = data.checkoutAvailable;
            canBuyPremium = checkoutAvailable && !data.hasUnexpiredSubscription && !data.pendingOrders.some(order => order.resumable);
            checkoutButton.hidden = !canBuyPremium;
            const days = Math.floor(data.remainingSeconds / 86400);
            const hours = Math.floor(data.remainingSeconds % 86400 / 3600);
            const minutes = Math.floor(data.remainingSeconds % 3600 / 60);
            accessStatus.textContent = data.premiumActive
                ? `Premium active until ${new Date(data.expiresAt).toLocaleString()}. Remaining: ${days} ${days === 1 ? 'day' : 'days'}, ${hours} ${hours === 1 ? 'hour' : 'hours'}, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
                : data.hasUnexpiredSubscription
                    ? `Premium is paused or scheduled. Subscription period ends ${new Date(data.subscriptionEndsAt).toLocaleString()}. Refresh status; no new payment is needed.`
                    : data.pendingOrders.some(order => order.resumable) ? 'Payment pending. Continue your existing checkout below.'
                        : data.checkoutAvailable ? 'Premium expired or not yet purchased. $0.10 for 2 days.' : 'Premium checkout is currently disabled.';
            if (paidOrderId && data.history.some(entry => entry.orderId === paidOrderId)) {
                clearPayment();
                premiumStatus.textContent = '';
            }
        } catch (error) {
            if (signal.aborted) return;
            console.error('Premium account lookup failed:', error);
            accessStatus.textContent = error.message;
            historyStatus.textContent = 'Subscription history unavailable. Refresh to retry.';
        } finally {
            if (!signal.aborted) {
                refreshButton.disabled = false;
                document.dispatchEvent(new Event('verus-premium-changed'));
            }
        }
    }

    function stopPolling() {
        clearTimeout(pollTimer);
        controller?.abort();
        controller = null;
    }
    function showError(error) {
        console.error('Verus login failed:', error);
        status.textContent = error.message;
        qr.hidden = true;
        link.hidden = true;
        retry.hidden = false;
        login.disabled = false;
    }
    async function startLogin() {
        stopPolling();
        controller = new AbortController();
        const signal = controller.signal;
        login.disabled = true;
        retry.hidden = true;
        qr.hidden = true;
        link.hidden = true;
        status.textContent = 'Requesting login QR code...';
        sessionStatus.textContent = '';
        title.textContent = 'Login with your VerusID';
        loginView.hidden = false;
        accountView.hidden = true;
        if (!dialog.open) dialog.showModal();
        try {
            const result = await request('/auth/login', { method: 'POST', signal });
            if (signal.aborted) return;
            qr.src = result.qrCode;
            qr.hidden = false;
            link.href = result.deepLink;
            link.hidden = false;
            status.textContent = 'Waiting for approval in Verus Mobile...';
            const expiresAt = Date.now() + 2 * 60 * 1000;
            async function poll() {
                try {
                    if (Date.now() >= expiresAt) throw new Error('Login expired. Please try again.');
                    const approval = await request(`/auth/login-status/${encodeURIComponent(result.challengeID)}`, { signal });
                    if (signal.aborted) return;
                    if (approval.status === 'approved') {
                        showIdentity(approval.data);
                        login.disabled = false;
                        dialog.close();
                        return;
                    }
                    if (approval.status !== 'pending') throw new Error(approval.error || 'Login was not approved.');
                    pollTimer = setTimeout(poll, 1500);
                } catch (error) { if (!signal.aborted) showError(error); }
            }
            await poll();
        } catch (error) { if (!signal.aborted) showError(error); }
    }
    function showPaidOrder(data, expectedId) {
        if (data?.payable !== true || data.orderId !== expectedId || !/^paid-[a-f0-9]{32}$/.test(data.orderId) ||
            data.priceUsd !== '0.10' || data.durationDays !== 2 || data.minimumConfirmations !== 6 ||
            typeof data.amountVrsc !== 'string' || !/^\d+\.\d{8}$/.test(data.amountVrsc)) throw new Error('Invalid payable order response.');
        paidOrderId = data.orderId;
        if (data.preparing === true) {
            checkoutRequestId = data.orderId.slice(5);
            paidView.hidden = false;
            paidInvoiceButton.disabled = true;
            paidSubmitButton.disabled = true;
            paidStatus.textContent = 'Invoice not issued yet. Refresh status and continue this checkout to retry.';
            return;
        }
        checkoutRequestId = null;
        paidView.hidden = false;
        premiumStatus.textContent = `$0.10 for 2 days — ${data.amountVrsc} VRSC.`;
        paidInvoiceButton.disabled = Boolean(data.candidate);
        if (data.candidate) paidTxid.value = data.candidate.txid;
        paidStatus.textContent = data.candidate
            ? `Payment submitted. ${!data.latestCheck ? 'Awaiting automatic verification and 6 confirmations.' :
                data.latestCheck.status === 'verification_error' ? 'Verification unavailable; awaiting a fresh check.' :
                `Waiting for activation (${data.latestCheck.confirmations}/6 confirmations).`} Do not pay again.`
            : 'Show the invoice when ready to pay.';
    }
    async function createCheckout(requestId) {
        clearPayment();
        checkoutRequestId = requestId;
        paidController = new AbortController();
        const { signal } = paidController;
        checkoutButton.disabled = true;
        premiumStatus.textContent = 'Preparing premium checkout...';
        try {
            const { data } = await request('/auth/premium-checkout', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId }), signal
            });
            if (signal.aborted) return;
            showPaidOrder(data, `paid-${requestId}`);
        } catch (error) {
            if (signal.aborted) return;
            console.error('Payable checkout failed:', error);
            if (error.message === 'Unissued quote expired. Create a new payable order.') checkoutRequestId = null;
            premiumStatus.textContent = error.message;
        } finally { if (!signal.aborted) checkoutButton.disabled = false; }
    }
    async function loadPaidOrder(orderId) {
        if (!loggedIn || !checkoutAvailable) return;
        clearPayment();
        paidController = new AbortController();
        const { signal } = paidController;
        try {
            const { data } = await request(`/auth/premium-paid-orders/${orderId}`, { signal });
            if (signal.aborted) return;
            if (data.preparing === true) { await createCheckout(orderId.slice(5)); return; }
            showPaidOrder(data, orderId);
        } catch (error) {
            if (signal.aborted) return;
            console.error('Pending checkout lookup failed:', error);
            premiumStatus.textContent = error.message;
        }
    }
    login.addEventListener('click', async () => {
        if (loggedIn || sessionUncertain) {
            title.textContent = 'Your account';
            loginView.hidden = true;
            accountView.hidden = false;
            if (!dialog.open) dialog.showModal();
            if (loggedIn) await Promise.all([loadBalance(), loadPremiumAccount()]);
        } else await startLogin();
    });
    retry.addEventListener('click', startLogin);
    refreshButton.addEventListener('click', () => loggedIn ? loadPremiumAccount() : undefined);
    checkoutButton.addEventListener('click', () => {
        if (loggedIn && canBuyPremium) return createCheckout(checkoutRequestId ?? crypto.randomUUID().replace(/-/g, ''));
    });
    paidInvoiceButton.addEventListener('click', async () => {
        if (!loggedIn || !paidOrderId || !checkoutAvailable) return;
        paidController?.abort();
        paidController = new AbortController();
        const { signal } = paidController;
        const orderId = paidOrderId;
        paidInvoiceButton.disabled = true;
        try {
            const { data } = await request(`/auth/premium-paid-orders/${orderId}/invoice`, { method: 'POST', signal });
            if (signal.aborted) return;
            if (data?.payable !== true || data.orderId !== orderId || typeof data.qrCode !== 'string' ||
                !data.qrCode.startsWith('data:image/png;base64,') || typeof data.deepLink !== 'string' ||
                !/^i[a-z0-9]{33}:\/\/x-callback-url\/i[a-z0-9]{33}\/[a-z0-9_-]+$/i.test(data.deepLink)) throw new Error('Invalid payable invoice response.');
            paidQr.src = data.qrCode;
            paidQr.hidden = false;
            paidLink.href = data.deepLink;
            paidLink.hidden = false;
            paidStatus.textContent = `Pay once, then submit the transaction hash. Invoice expires at block ${data.expiryHeight}.`;
        } catch (error) {
            if (signal.aborted) return;
            console.error('Payable invoice display failed:', error);
            paidStatus.textContent = error.message;
        } finally { if (!signal.aborted) paidInvoiceButton.disabled = false; }
    });
    paidForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!loggedIn || !paidOrderId || !checkoutAvailable) return;
        const txid = paidTxid.value.trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(txid)) { paidStatus.textContent = 'Enter a 64-character transaction hash.'; return; }
        paidController?.abort();
        paidController = new AbortController();
        const { signal } = paidController;
        const orderId = paidOrderId;
        paidSubmitButton.disabled = true;
        try {
            const { data } = await request(`/auth/premium-paid-orders/${orderId}/submit-payment`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ txid }), signal
            });
            if (signal.aborted) return;
            showPaidOrder(data, orderId);
            paidQr.hidden = true;
            paidQr.removeAttribute('src');
            paidLink.hidden = true;
            paidLink.removeAttribute('href');
            await loadPremiumAccount();
        } catch (error) {
            if (signal.aborted) return;
            console.error('Paid payment submission failed:', error);
            paidStatus.textContent = error.message;
        } finally { if (!signal.aborted) paidSubmitButton.disabled = false; }
    });
    document.getElementById('verus-login-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        stopPolling();
        balanceController?.abort();
        accessController?.abort();
        clearPayment();
        refreshButton.disabled = false;
        login.disabled = false;
    });
    logout.addEventListener('click', async () => {
        logout.disabled = true;
        try {
            await request('/auth/logout', { method: 'POST' });
            showIdentity(null);
            sessionStatus.textContent = '';
            dialog.close();
        } catch (error) {
            console.error('Verus logout failed:', error);
            accountStatus.textContent = error.message;
        } finally { logout.disabled = false; }
    });
    login.disabled = true;
    fetch('/auth/verify-session', { credentials: 'same-origin', cache: 'no-store' })
        .then(async response => {
            if (response.status === 401) { showIdentity(null); return; }
            const result = await response.json();
            if (!response.ok || result.success !== true) throw new Error(result.error || 'Unable to verify your login.');
            showIdentity(result.data);
        })
        .catch(error => {
            console.error('Verus session check failed:', error);
            sessionStatus.textContent = error.message;
            sessionUncertain = true;
            accountStatus.textContent = error.message;
            logout.hidden = false;
        })
        .finally(() => { login.disabled = false; });
}

initVerusLogin();
