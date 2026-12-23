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
    let controller;
    let pollTimer;
    let balanceController;
    let loggedIn = false;
    let sessionUncertain = false;

    function showIdentity(identity) {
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
    }

    async function request(url, options = {}) {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
        const result = await response.json();
        if (!response.ok || result.success !== true) {
            throw new Error(result.error || 'Verus login request failed.');
        }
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
                } catch (error) {
                    if (!signal.aborted) showError(error);
                }
            }
            await poll();
        } catch (error) {
            if (!signal.aborted) showError(error);
        }
    }

    login.addEventListener('click', async () => {
        if (loggedIn || sessionUncertain) {
            title.textContent = 'Your account';
            loginView.hidden = true;
            accountView.hidden = false;
            if (!dialog.open) dialog.showModal();
            if (loggedIn) await loadBalance();
        } else {
            startLogin();
        }
    });
    retry.addEventListener('click', startLogin);
    document.getElementById('verus-login-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        stopPolling();
        balanceController?.abort();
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
        } finally {
            logout.disabled = false;
        }
    });

    login.disabled = true;
    fetch('/auth/verify-session', { credentials: 'same-origin', cache: 'no-store' })
        .then(async (response) => {
            if (response.status === 401) {
                showIdentity(null);
                return;
            }
            const result = await response.json();
            if (!response.ok || result.success !== true) {
                throw new Error(result.error || 'Unable to verify your login.');
            }
            showIdentity(result.data);
        })
        .catch((error) => {
            console.error('Verus session check failed:', error);
            sessionStatus.textContent = error.message;
            sessionUncertain = true;
            accountStatus.textContent = error.message;
            logout.hidden = false;
        })
        .finally(() => { login.disabled = false; });
}

initVerusLogin();
