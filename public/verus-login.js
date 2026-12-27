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
    const premiumPrice = document.getElementById('verus-premium-price');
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
    const paidManualFallback = document.getElementById('verus-paid-manual-fallback');
    const paidForm = document.getElementById('verus-paid-payment-form');
    const paidTxid = document.getElementById('verus-paid-transaction-id');
    const paidStatus = document.getElementById('verus-paid-status');
    const paidSubmitButton = document.getElementById('verus-paid-submit-button');
    let paidOrderId, checkoutRequestId, paidController, accessController, balanceController, controller, pollTimer;
    let quoteController, paymentPollController, paymentPollTimer, removalController;
    let checkoutAvailable = false;
    let canBuyPremium = false;
    let loggedIn = false;
    let sessionUncertain = false;
    const supportedPlan = (priceUsd, durationDays) =>
        (priceUsd === '9.00' && durationDays === 30) || (priceUsd === '0.10' && durationDays === 2);

    function clearPayment() {
        stopPaymentPolling();
        paidController?.abort();
        paidOrderId = null;
        paidView.hidden = true;
        paidQr.hidden = true;
        paidQr.removeAttribute('src');
        paidLink.hidden = true;
        paidLink.removeAttribute('href');
        paidTxid.value = '';
        paidManualFallback.hidden = true;
        paidManualFallback.open = false;
        paidStatus.textContent = '';
        paidInvoiceButton.disabled = false;
        paidInvoiceButton.hidden = false;
        paidSubmitButton.disabled = false;
        checkoutButton.disabled = false;
    }

    function showIdentity(identity) {
        clearPayment();
        removalController?.abort();
        accessController?.abort();
        quoteController?.abort();
        premiumPrice.textContent = '';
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
        if (!response.ok || result.success !== true) {
            const error = new Error(result.error || 'Verus login request failed.');
            error.status = response.status;
            throw error;
        }
        return result;
    }

    async function loadPremiumQuote() {
        quoteController?.abort();
        quoteController = new AbortController();
        const { signal } = quoteController;
        premiumPrice.textContent = 'Loading VRSC premium price...';
        try {
            const { data } = await request('/auth/premium-quote', { signal });
            if (signal.aborted) return;
            if (data?.priceUsd !== '9.00' || data.durationDays !== 30 ||
                typeof data.amountVrsc !== 'string' || !/^\d+\.\d{8}$/.test(data.amountVrsc) ||
                !Number.isFinite(Number(data.amountVrsc)) || Number(data.amountVrsc) <= 0) {
                throw new Error('Invalid premium price response.');
            }
            premiumPrice.textContent = `Estimated price: $${data.priceUsd} for ${data.durationDays} days — ${data.amountVrsc} VRSC. The invoice fixes the amount when you buy.`;
        } catch (error) {
            if (signal.aborted) return;
            console.error('Premium price lookup failed:', error);
            premiumPrice.textContent = error.message;
        }
    }

    function stopPaymentPolling() {
        clearTimeout(paymentPollTimer);
        paymentPollController?.abort();
        paymentPollController = null;
    }

    function startPaymentPolling(orderId) {
        stopPaymentPolling();
        paymentPollController = new AbortController();
        const { signal } = paymentPollController;
        async function poll() {
            if (signal.aborted || !loggedIn || !dialog.open || paidOrderId !== orderId) return;
            try {
                if (!document.hidden) {
                    const { data } = await request(`/auth/premium-paid-orders/${orderId}/check-payment`, { method: 'POST', signal });
                    if (signal.aborted) return;
                    if (data?.candidate === null
                        ? !['not_found', 'ambiguous', 'expired'].includes(data.discoveryStatus)
                        : ![null, 'matched'].includes(data?.discoveryStatus)) {
                        throw new Error('Invalid automatic payment update.');
                    }
                    showPaidOrder(data, orderId);
                    if (data.candidate) {
                        paidQr.hidden = true;
                        paidQr.removeAttribute('src');
                        paidLink.hidden = true;
                        paidLink.removeAttribute('href');
                    } else if (data.discoveryStatus === 'expired' || data.discoveryStatus === 'ambiguous') {
                        paidManualFallback.hidden = false;
                        paidQr.hidden = true;
                        paidQr.removeAttribute('src');
                        paidLink.hidden = true;
                        paidLink.removeAttribute('href');
                        paidStatus.textContent = data.discoveryStatus === 'expired'
                            ? 'No payment found before this invoice expired. Refresh status before starting a new checkout.'
                            : 'Multiple payments match this invoice. Submit the transaction hash manually. Do not pay again.';
                        stopPaymentPolling();
                    } else {
                        paidStatus.textContent = 'Waiting for your payment. Scan the QR with Verus Mobile and pay only once.';
                    }
                    await loadPremiumAccount();
                }
            } catch (error) {
                if (signal.aborted) return;
                console.error('Automatic payment update failed:', error);
                paidStatus.textContent = error.message;
                paidManualFallback.hidden = error.status === 401;
                if (error.status === 401) stopPaymentPolling();
            } finally {
                if (!signal.aborted && paidOrderId === orderId) paymentPollTimer = setTimeout(poll, 10000);
            }
        }
        void poll();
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
            const durationDays = entry.priceUsd === '0.10' ? 2 : 30;
            if (!/^paid-[a-f0-9]{32}$/.test(entry.orderId) || !Object.hasOwn(labels, entry.status) ||
                !supportedPlan(entry.priceUsd, durationDays) || typeof entry.amountVrsc !== 'string' || !/^\d+\.\d{8}$/.test(entry.amountVrsc) ||
                !Number.isSafeInteger(entry.startsAt) || !Number.isSafeInteger(entry.endsAt) ||
                entry.endsAt - entry.startsAt !== durationDays * 86400000) {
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
            if (order.orderId === paidOrderId) return null;
            const row = document.createElement('li');
            const text = document.createElement('p');
            text.textContent = order.candidate ? 'Payment awaiting verification. Do not pay again.' : 'Unfinished checkout.';
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = order.candidate ? 'View payment' : 'Continue checkout';
            button.disabled = !data.checkoutAvailable;
            button.addEventListener('click', () => loadPaidOrder(order.orderId));
            row.appendChild(text);
            const actions = document.createElement('div');
            actions.className = 'verus-checkout-actions';
            actions.appendChild(button);
            if (!order.candidate && !order.resumable) {
                const removeButton = document.createElement('button');
                removeButton.type = 'button';
                removeButton.textContent = 'Remove checkout';
                removeButton.disabled = !data.checkoutAvailable;
                removeButton.addEventListener('click', () => removeCheckout(order.orderId, removeButton));
                actions.appendChild(removeButton);
            }
            row.appendChild(actions);
            return row;
        });
        history.replaceChildren(...rows);
        pendingOrders.replaceChildren(...pending.filter(row => row !== null));
        historyStatus.textContent = rows.length ? '' : 'No paid subscriptions yet.';
    }

    async function removeCheckout(orderId, button) {
        if (!loggedIn || !checkoutAvailable) return;
        removalController?.abort();
        const current = new AbortController();
        removalController = current;
        const { signal } = current;
        button.disabled = true;
        accountStatus.textContent = 'Checking payment before removing checkout...';
        try {
            const { data } = await request(`/auth/premium-paid-orders/${orderId}/remove`, { method: 'POST', signal });
            if (signal.aborted) return;
            if (data?.orderId !== orderId || data.removed !== true) throw new Error('Invalid checkout removal response.');
            await loadPremiumAccount();
            if (!signal.aborted) accountStatus.textContent = 'Checkout removed.';
        } catch (error) {
            if (signal.aborted) return;
            console.error('Checkout removal failed:', error);
            await loadPremiumAccount();
            if (!signal.aborted) accountStatus.textContent = error.message;
        } finally {
            if (!signal.aborted) button.disabled = !checkoutAvailable;
            if (removalController === current) removalController = null;
        }
    }

    async function loadPremiumAccount({ openForPurchase = false } = {}) {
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
                    : data.pendingOrders.some(order => order.resumable) ? paidOrderId
                        ? 'Payment pending. Follow the checkout below; do not pay again.'
                        : 'Payment pending. Continue your existing checkout below.'
                        : data.checkoutAvailable ? 'Premium expired or not yet purchased. $9.00 for 30 days.' : 'Premium checkout is currently disabled.';
            if (openForPurchase && loggedIn && checkoutAvailable && !data.hasUnexpiredSubscription) {
                title.textContent = 'Your account';
                loginView.hidden = true;
                accountView.hidden = false;
                if (!dialog.open) dialog.showModal();
                await Promise.all([loadBalance(), loadPremiumQuote()]);
                if (signal.aborted) return;
            }
            if (paidOrderId && data.history.some(entry => entry.orderId === paidOrderId)) {
                clearPayment();
                premiumStatus.textContent = '';
            } else if (!paidOrderId && checkoutAvailable && dialog.open) {
                const pending = data.pendingOrders.find(order => order.candidate || order.resumable);
                if (pending) await loadPaidOrder(pending.orderId);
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
                        await loadPremiumAccount({ openForPurchase: true });
                        if (!signal.aborted && !loginView.hidden) dialog.close();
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
            !supportedPlan(data.priceUsd, data.durationDays) || data.minimumConfirmations !== 6 ||
            typeof data.amountVrsc !== 'string' || !/^\d+\.\d{8}$/.test(data.amountVrsc)) throw new Error('Invalid payable order response.');
        paidManualFallback.hidden = true;
        paidManualFallback.open = false;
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
        premiumStatus.textContent = `$${data.priceUsd} for ${data.durationDays} days — ${data.amountVrsc} VRSC`;
        paidInvoiceButton.disabled = Boolean(data.candidate);
        paidInvoiceButton.hidden = Boolean(data.candidate) || !paidQr.hidden;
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
        let ready = false;
        try {
            const { data } = await request('/auth/premium-checkout', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId }), signal
            });
            if (signal.aborted) return;
            showPaidOrder(data, `paid-${requestId}`);
            ready = data.preparing !== true;
        } catch (error) {
            if (signal.aborted) return;
            console.error('Payable checkout failed:', error);
            if (error.message === 'Unissued quote expired. Create a new payable order.') checkoutRequestId = null;
            premiumStatus.textContent = error.message;
        } finally { if (!signal.aborted) checkoutButton.disabled = false; }
        if (ready && paidOrderId === `paid-${requestId}`) {
            if (paidInvoiceButton.disabled) startPaymentPolling(paidOrderId);
            else await showPaymentInvoice();
        }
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
            if (data.candidate) startPaymentPolling(orderId);
            else await showPaymentInvoice();
        } catch (error) {
            if (signal.aborted) return;
            console.error('Pending checkout lookup failed:', error);
            premiumStatus.textContent = error.message;
        }
    }
    login.addEventListener('click', async () => {
        if (loggedIn || sessionUncertain) {
            if (dialog.open && !accountView.hidden) return;
            title.textContent = 'Your account';
            loginView.hidden = true;
            accountView.hidden = false;
            if (!dialog.open) dialog.showModal();
            if (loggedIn) await Promise.all([loadBalance(), loadPremiumAccount(), loadPremiumQuote()]);
        } else await startLogin();
    });
    retry.addEventListener('click', startLogin);
    refreshButton.addEventListener('click', () => loggedIn ? Promise.all([loadPremiumAccount(), loadPremiumQuote()]) : undefined);
    checkoutButton.addEventListener('click', () => {
        if (loggedIn && canBuyPremium) return createCheckout(checkoutRequestId ?? crypto.randomUUID().replace(/-/g, ''));
    });
    async function showPaymentInvoice() {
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
            paidInvoiceButton.hidden = true;
            paidStatus.textContent = `Scan with Verus Mobile and pay once. Payment is detected automatically. Invoice expires at block ${data.expiryHeight}.`;
        } catch (error) {
            if (signal.aborted) return;
            console.error('Payable invoice display failed:', error);
            paidStatus.textContent = error.message;
        } finally {
            if (!signal.aborted) {
                paidInvoiceButton.disabled = false;
                if (paidOrderId === orderId) startPaymentPolling(orderId);
            }
        }
    }
    paidInvoiceButton.addEventListener('click', showPaymentInvoice);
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
            if (paidOrderId === orderId) startPaymentPolling(orderId);
        } catch (error) {
            if (signal.aborted) return;
            console.error('Paid payment submission failed:', error);
            paidStatus.textContent = error.message;
        } finally { if (!signal.aborted) paidSubmitButton.disabled = false; }
    });
    document.getElementById('verus-login-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        stopPolling();
        if (removalController) {
            removalController.abort();
            accountStatus.textContent = '';
        }
        balanceController?.abort();
        accessController?.abort();
        quoteController?.abort();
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
            await loadPremiumAccount({ openForPurchase: true });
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
