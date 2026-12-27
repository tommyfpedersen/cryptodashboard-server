import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import WebSocket from 'ws';
import QRCode from 'qrcode';
import { getCurrenciesConfig } from '../verus/currencies/currenciesConfig.js';
import { getAddressCurrencyBalances } from '../verus/api/api.js';
import { premiumOrderSummary, paymentObservationSummary, PaymentTrackingConflict } from './premiumOrders.js';
import { verifyPremiumTransaction, findPremiumPayment } from './premiumTransactionVerification.js';
import { getPremiumQuote, premiumPriceUsd, premiumDurationDays } from './premiumPricing.js';
import { paidOrderSummary, premiumMinimumConfirmations } from './premiumPaidOrders.js';

const challengeLifetime = 2 * 60 * 1000;
const sessionLifetime = 24 * 60 * 60 * 1000;
const cookieName = 'cryptodashboard_login';
const maxStates = 1000;

export function createVerusLoginRouter({
    apiUrl = process.env.VERUS_LOGIN_SERVER_API,
    wsUrl = process.env.VERUS_LOGIN_SERVER_WS,
    rpcBaseUrl = process.env.API_BASE_URL,
    invoiceServiceToken = process.env.INVOICE_SERVICE_TOKEN,
    taggedInvoicePreviews = process.env.INVOICE_TAGGED_PREVIEWS === 'true',
    paymentRechecksEnabled = process.env.PREMIUM_PAYMENT_RECHECKS_ENABLED === 'true',
    premiumCheckoutEnabled = process.env.PREMIUM_CHECKOUT_ENABLED === 'true',
    readPriceCache,
    premiumOrderStore,
    premiumPaidOrderStore,
    secureCookies = process.env.NODE_ENV === 'production',
    fetchImpl = fetch,
    WebSocketImpl = WebSocket,
    makeQrCode = (value) => QRCode.toDataURL(value)
} = {}) {
    const router = Router();
    const states = new Map();
    const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: 'strict', path: '/' };

    function browserKey(req) {
        return req.headers.cookie?.split(';').map((part) => part.trim())
            .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    }

    function discard(key) {
        const state = states.get(key);
        if (!state) return;
        states.delete(key);
        clearTimeout(state.timer);
        state.socket?.terminate();
    }

    function remember(key, state, lifetime) {
        state.expiresAt = Date.now() + lifetime;
        state.timer = setTimeout(() => discard(key), lifetime);
        state.timer.unref();
        states.set(key, state);
    }

    function getState(req) {
        const key = browserKey(req);
        const state = states.get(key);
        if (state && state.expiresAt <= Date.now()) {
            discard(key);
            return undefined;
        }
        return state;
    }

    async function verifySession(token) {
        const response = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/verify-session`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(5000)
        });
        if (response.status === 401) return null;
        if (!response.ok) throw new Error(`Session verification returned HTTP ${response.status}`);
        const result = await response.json();
        if (result.success !== true ||
            typeof result.data?.iaddress !== 'string' || !result.data.iaddress.trim() ||
            typeof result.data?.name !== 'string' || !result.data.name.trim()) {
            throw new Error('Invalid session verification response');
        }
        return { iaddress: result.data.iaddress, name: result.data.name };
    }

    async function authenticatedIdentity(req, res) {
        const state = getState(req);
        if (state?.status !== 'authenticated') {
            res.status(401).json({ success: false, error: 'Not logged in.' });
            return null;
        }
        try {
            const identity = await verifySession(state.token);
            if (!identity || getState(req) !== state) {
                discard(browserKey(req));
                res.clearCookie(cookieName, cookieOptions);
                res.status(401).json({ success: false, error: 'Session expired. Please log in again.' });
                return null;
            }
            return identity;
        } catch (error) {
            console.error('Verus session verification failed:', error);
            res.status(503).json({ success: false, error: 'Session verification is unavailable. Please try again.' });
            return null;
        }
    }

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (req.method === 'POST' && req.headers.origin &&
            ![`https://${req.get('host')}`, `http://${req.get('host')}`].includes(req.headers.origin)) {
            return res.status(403).json({ success: false, error: 'Cross-origin login requests are not allowed.' });
        }
        next();
    });

    router.post('/login', async (req, res) => {
        if (!apiUrl || !wsUrl) {
            console.error('Verus login requires VERUS_LOGIN_SERVER_API and VERUS_LOGIN_SERVER_WS');
            return res.status(503).json({ success: false, error: 'Verus login is not configured.' });
        }
        discard(browserKey(req));
        if (states.size >= maxStates) {
            return res.status(503).json({ success: false, error: 'Login is busy. Please try again later.' });
        }
        const key = randomBytes(32).toString('hex');
        const state = { status: 'pending' };
        remember(key, state, challengeLifetime);
        try {
            const response = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/login`, {
                method: 'POST',
                signal: AbortSignal.timeout(15000)
            });
            if (!response.ok) throw new Error(`Login server returned HTTP ${response.status}`);
            const result = await response.json();
            const { deepLink, challengeID } = result.data || {};
            if (result.success === false || typeof challengeID !== 'string' || !challengeID ||
                typeof deepLink !== 'string' || !/^(verusid|verus|vrsc|vrsctest|https|i[a-z0-9]{33}):/i.test(deepLink)) {
                throw new Error('Invalid login challenge response');
            }
            const qrCode = await makeQrCode(deepLink);
            if (states.get(key) !== state) throw new Error('Login challenge expired');
            state.challengeID = challengeID;
            const socket = new WebSocketImpl(`${wsUrl.replace(/\/$/, '')}/awaitlogin/${encodeURIComponent(challengeID)}`);
            state.socket = socket;
            let verifying = false;
            socket.on('message', async (data) => {
                if (state.status !== 'pending' || states.get(key) !== state || verifying) return;
                verifying = true;
                try {
                    const { JWT: token } = JSON.parse(data.toString());
                    if (typeof token !== 'string' || !token) throw new Error('Login response has no token');
                    const identity = await verifySession(token);
                    if (states.get(key) !== state || state.status !== 'pending') return;
                    if (!identity) throw new Error('Login token is invalid or expired');
                    state.status = 'approved';
                    state.token = token;
                    state.identity = identity;
                    socket.close();
                } catch (error) {
                    if (states.get(key) !== state || state.status !== 'pending') return;
                    console.error('Verus login approval failed:', error.name);
                    state.status = 'error';
                    state.error = 'Login verification failed. Please try again.';
                    socket.close();
                }
            });
            socket.on('error', (error) => {
                console.error('Verus login WebSocket failed:', error);
                if (state.status !== 'pending' || verifying) return;
                state.status = 'error';
                state.error = 'Login connection failed. Please try again.';
            });
            socket.on('close', () => {
                if (state.status !== 'pending' || verifying) return;
                state.status = 'error';
                state.error = 'Login connection closed before approval. Please try again.';
            });
            res.cookie(cookieName, key, { ...cookieOptions, maxAge: challengeLifetime });
            return res.json({ success: true, qrCode, deepLink, challengeID });
        } catch (error) {
            discard(key);
            console.error('Verus login request failed:', error);
            return res.status(error.name === 'TimeoutError' ? 504 : 502)
                .json({ success: false, error: 'Unable to start Verus login. Please try again.' });
        }
    });

    router.get('/login-status/:challengeID', (req, res) => {
        const state = getState(req);
        if (!state || state.challengeID !== req.params.challengeID) {
            return res.status(404).json({ success: false, error: 'Login expired. Please try again.' });
        }
        if (state.status === 'approved') {
            const { token, identity } = state;
            discard(browserKey(req));
            const key = randomBytes(32).toString('hex');
            remember(key, { status: 'authenticated', token, identity }, sessionLifetime);
            res.cookie(cookieName, key, { ...cookieOptions, maxAge: sessionLifetime });
            return res.json({ success: true, status: 'approved', data: identity });
        }
        return res.json({ success: true, status: state.status, error: state.error });
    });

    router.get('/verify-session', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (identity) return res.json({ success: true, data: identity });
    });

    router.get('/balance', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        try {
            const config = getCurrenciesConfig().find((item) => item.blockchain === 'VRSC');
            const balances = await getAddressCurrencyBalances(rpcBaseUrl, config.networkId, identity.iaddress, { fetchImpl });
            const balance = Object.hasOwn(balances, config.nativeCurrencyId) ? balances[config.nativeCurrencyId] : 0;
            return res.json({ success: true, data: { balance } });
        } catch (error) {
            console.error('VerusID VRSC balance lookup failed:', error);
            return res.status(503).json({ success: false, error: 'VRSC balance unavailable. Please try again.' });
        }
    });

    router.post('/premium-preview', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        const state = getState(req);
        try {
            if (!invoiceServiceToken || !readPriceCache || !premiumOrderStore) throw new Error('Premium preview is not configured');
            if (state.preview?.iaddress === identity.iaddress && state.preview.expiresAt > Date.now()) {
                return res.json({ success: true, data: state.preview.data });
            }
            if (!state.previewRequest) {
                state.previewRequest = (async () => {
                    const quote = await getPremiumQuote(readPriceCache);
                    const { amountVrsc } = quote;
                    const orderId = `preview-${randomBytes(16).toString('hex')}`;
                    const response = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/invoices`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${invoiceServiceToken}` },
                        body: JSON.stringify({ orderId, amountVrsc, ...(taggedInvoicePreviews ? { invoiceVersion: 4 } : {}) }),
                        signal: AbortSignal.timeout(60000)
                    });
                    const result = await response.json();
                    if (!response.ok || result.success !== true || result.data?.orderId !== orderId ||
                        result.data?.amountSatoshis !== quote.amountSatoshis ||
                        result.data?.currencyId !== quote.currencyId ||
                        typeof result.data?.recipient !== 'string' || !result.data.recipient ||
                        typeof result.data?.signingIdentity !== 'string' || !result.data.signingIdentity ||
                        typeof result.data?.deepLink !== 'string' || !result.data.deepLink ||
                        typeof result.data?.qrString !== 'string' || !result.data.qrString ||
                        !Number.isSafeInteger(result.data?.expiryHeight) || result.data.expiryHeight < 30) {
                        throw new Error('Invoice preview generation failed');
                    }
                    if (taggedInvoicePreviews && (result.data.invoiceVersion !== 4 ||
                        typeof result.data.paymentTag !== 'string' ||
                        !/^x[1-9A-HJ-NP-Za-km-z]{33}$/.test(result.data.paymentTag))) {
                        throw new Error('Invoice service did not return a tagged v4 invoice');
                    }
                    const order = {
                        orderId, iaddress: identity.iaddress, status: 'preview',
                        paymentMatching: 'unavailable', priceUsd: '0.10', durationDays: 2, ...quote,
                        createdAt: Date.now(),
                        invoice: result.data
                    };
                    await premiumOrderStore.createPreview(order);
                    const data = premiumOrderSummary(order);
                    state.preview = { data, iaddress: identity.iaddress, expiresAt: Date.now() + 2 * 60 * 1000 };
                    return data;
                })().finally(() => { state.previewRequest = null; });
            }
            const data = await state.previewRequest;
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            if (state.preview?.iaddress !== identity.iaddress) {
                return res.status(401).json({ success: false, error: 'Session identity changed. Please log in again.' });
            }
            return res.json({ success: true, data });
        } catch (error) {
            console.error('Premium invoice preview failed:', error.message);
            const cacheError = 'VRSC price cache is missing or older than five minutes. Refresh the cache server, then try again.';
            return res.status(503).json({ success: false, error: error.message === cacheError
                ? cacheError
                : 'Premium preview unavailable. Check that fresh VRSC prices and the invoice service are available, then try again.' });
        }
    });

    const checkoutAvailable = () => premiumCheckoutEnabled && paymentRechecksEnabled;
    async function premiumAccess(req, res) {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return null;
        const state = getState(req);
        try {
            if (checkoutAvailable() && !premiumPaidOrderStore) throw new Error('Premium access store is not configured');
            const access = checkoutAvailable() ? await premiumPaidOrderStore.getAccess(identity.iaddress)
                : { premiumActive: false, expiresAt: null, remainingSeconds: 0 };
            if (typeof access?.premiumActive !== 'boolean' || !Number.isSafeInteger(access.remainingSeconds) ||
                access.remainingSeconds < 0 || (access.premiumActive
                    ? !Number.isSafeInteger(access.expiresAt) || access.remainingSeconds < 1
                    : access.expiresAt !== null || access.remainingSeconds !== 0)) {
                throw new Error('Invalid premium access response');
            }
            if (getState(req) !== state) {
                res.status(401).json({ success: false, error: 'Session expired. Please log in again.' });
                return null;
            }
            return { ...access, checkoutAvailable: checkoutAvailable() };
        } catch (error) {
            console.error('Premium tool access lookup failed:', error.name);
            res.status(503).json({ success: false, error: 'Premium access unavailable; access cannot be confirmed.' });
            return null;
        }
    }
    router.get('/premium-access', async (req, res) => {
        const access = await premiumAccess(req, res);
        if (access) res.json({ success: true, data: access });
    });
    router.requirePremium = async (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        const access = await premiumAccess(req, res);
        if (!access) return;
        if (!access.checkoutAvailable) return res.status(503).json({ success: false, error: 'Premium tools are currently disabled.' });
        if (!access.premiumActive || access.expiresAt <= Date.now()) {
            return res.status(403).json({ success: false, error: 'An active premium subscription is required.' });
        }
        next();
    };
    router.get('/premium-account', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        const state = getState(req);
        try {
            const access = premiumPaidOrderStore
                ? await premiumPaidOrderStore.getAccount(identity.iaddress)
                : { premiumActive: false, expiresAt: null, remainingSeconds: 0, subscriptionEndsAt: null,
                    hasUnexpiredSubscription: false, history: [], pendingOrders: [] };
            if (checkoutAvailable() && !premiumPaidOrderStore) throw new Error('Premium account store is not configured');
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            return res.json({ success: true, data: {
                ...access, ...(!checkoutAvailable() ? { premiumActive: false, expiresAt: null, remainingSeconds: 0 } : {}),
                checkoutAvailable: checkoutAvailable(), minimumConfirmations: premiumMinimumConfirmations
            } });
        } catch (error) {
            console.error('Premium access lookup failed:', error.name);
            return res.status(503).json({ success: false, error: 'Premium access unavailable; access cannot be confirmed.' });
        }
    });

    router.get('/premium-quote', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        const state = getState(req);
        try {
            const quote = await getPremiumQuote(readPriceCache, premiumPriceUsd);
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            return res.json({ success: true, data: {
                priceUsd: premiumPriceUsd, durationDays: premiumDurationDays, amountVrsc: quote.amountVrsc
            } });
        } catch (error) {
            console.error('Premium quote lookup failed:', error.name);
            return res.status(503).json({ success: false, error: 'VRSC premium price unavailable. Refresh status to retry.' });
        }
    });

    router.post('/premium-checkout', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        if (typeof req.body?.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(req.body.requestId) ||
            Object.keys(req.body).some(key => key !== 'requestId')) {
            return res.status(400).json({ success: false, error: 'Provide a checkout request ID only.' });
        }
        const state = getState(req);
        const checkout = { token: randomBytes(16).toString('hex'), checkedOrderIds: [] };
        let checkoutLocked = false;
        try {
            const orderId = `paid-${req.body.requestId}`;
            checkoutLocked = await premiumPaidOrderStore.acquireCheckoutLease(identity.iaddress, checkout.token);
            if (!checkoutLocked) return res.status(409).json({ success: false,
                error: 'A checkout is already being checked. Refresh status or retry; do not pay again.' });
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            let order = await premiumPaidOrderStore.get(orderId);
            if (order && order.iaddress !== identity.iaddress) return res.status(404).json({ success: false, error: 'Payable order not found.' });
            if (order?.removedAt !== undefined && !order.candidate) {
                return res.status(409).json({ success: false, error: 'This checkout was removed. Refresh status before buying premium.' });
            }
            if (!order || !order.invoice) {
                const account = await premiumPaidOrderStore.getAccount(identity.iaddress, Date.now(), { includeRemoved: true });
                if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                if (account.hasUnexpiredSubscription) return res.status(409).json({
                    success: false, error: 'Your subscription has not expired. Refresh verification instead of paying again.'
                });
                const previousOrders = account.pendingOrders.filter(pending => pending.orderId !== orderId);
                if (previousOrders.some(pending => pending.resumable)) return res.status(409).json({
                    success: false, error: 'Resume your pending checkout instead of creating another payment.'
                });
                const signal = AbortSignal.timeout(120000);
                for (const pending of previousOrders) {
                    const previous = await premiumPaidOrderStore.get(pending.orderId);
                    if (!previous || previous.iaddress !== identity.iaddress) throw new Error('Previous payable order is unavailable');
                    if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                    if (previous.candidate) return res.status(409).json({ success: false,
                        error: 'An existing payment is awaiting verification. Resume that checkout; do not pay again.' });
                    checkout.checkedOrderIds.push(previous.orderId);
                    if (!previous.invoice) continue;
                    const discovery = await findPremiumPayment({ apiUrl, invoiceServiceToken,
                        invoiceDeepLink: previous.invoice.deepLink, fetchImpl, signal });
                    if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                    if (discovery.payment) {
                        await premiumPaidOrderStore.recordCandidate(previous, discovery.payment);
                        if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                        return res.status(409).json({ success: false,
                            error: 'A payment was found for your previous checkout. Refresh status and wait for confirmation; do not pay again.' });
                    }
                    if (discovery.status !== 'expired') return res.status(409).json({ success: false,
                        error: discovery.status === 'ambiguous'
                            ? 'Multiple payments match your previous invoice. Open its checkout and submit the transaction hash; do not pay again.'
                            : 'Your previous invoice is still valid. Wait for its expiry or check its payment; do not create another invoice.' });
                }
            }
            if (!order) {
                const quote = await getPremiumQuote(readPriceCache, premiumPriceUsd);
                if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                order = await premiumPaidOrderStore.prepare({
                    orderId, iaddress: identity.iaddress, kind: 'payable', priceUsd: premiumPriceUsd, durationDays: premiumDurationDays,
                    ...quote, createdAt: Date.now(), invoice: null, candidate: null, latestCheck: null
                }, checkout);
            }
            if (!order.invoice) {
                const quoteAge = Date.now() - order.priceTimestampMs;
                if (quoteAge < 0 || quoteAge > 300000) return res.status(409).json({
                    success: false, error: 'Unissued quote expired. Create a new payable order.'
                });
                const response = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/invoices`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${invoiceServiceToken}` },
                    body: JSON.stringify({ orderId, amountVrsc: order.amountVrsc, invoiceVersion: 4 }),
                    signal: AbortSignal.timeout(60000)
                });
                const result = await response.json();
                if (!response.ok || result.success !== true) throw new Error('Payable invoice service failed');
                if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                order = await premiumPaidOrderStore.saveIssued({
                    ...order, invoice: result.data, issuedAt: Date.now()
                }, checkout);
            }
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            return res.json({ success: true, data: paidOrderSummary(order) });
        } catch (error) {
            if (error instanceof PaymentTrackingConflict) return res.status(409).json({ success: false, error: error.message });
            console.error('Payable checkout failed:', error.name);
            return res.status(503).json({ success: false, error: 'Payable checkout unavailable. Retry the same order ID; do not pay another invoice.' });
        } finally {
            if (checkoutLocked) {
                try { await premiumPaidOrderStore.releaseCheckoutLease(identity.iaddress, checkout.token); }
                catch (error) { console.error('Premium checkout lease release failed:', error.name); }
            }
        }
    });

    router.get('/premium-paid-orders/:orderId', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        const state = getState(req);
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        try {
            const order = await premiumPaidOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) return res.status(404).json({ success: false, error: 'Payable order not found.' });
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            return res.json({ success: true, data: paidOrderSummary(order) });
        } catch (error) {
            console.error('Payable order lookup failed:', error.name);
            return res.status(503).json({ success: false, error: 'Payable order unavailable.' });
        }
    });

    router.post('/premium-paid-orders/:orderId/invoice', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        const state = getState(req);
        try {
            const order = await premiumPaidOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) return res.status(404).json({ success: false, error: 'Payable order not found.' });
            const age = Date.now() - (order.issuedAt ?? order.createdAt);
            if (!order.invoice || order.candidate || order.removedAt !== undefined || age < 0 || age > 120000) return res.status(409).json({ success: false, error: 'This order cannot display a fresh payment QR. Do not repay an existing transaction.' });
            const qrCode = await makeQrCode(order.invoice.deepLink);
            const account = await premiumPaidOrderStore.getAccount(identity.iaddress);
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            if (account.hasUnexpiredSubscription || account.pendingOrders.some(pending =>
                pending.orderId !== order.orderId && pending.candidate)) {
                return res.status(409).json({ success: false,
                    error: 'An existing payment or subscription was found. Refresh status; do not pay again.' });
            }
            return res.json({ success: true, data: { orderId: order.orderId, payable: true, qrCode,
                deepLink: order.invoice.deepLink, expiryHeight: order.invoice.expiryHeight } });
        } catch (error) {
            console.error('Payable invoice display failed:', error.name);
            return res.status(503).json({ success: false, error: 'Payment QR unavailable. Do not send a second payment.' });
        }
    });

    router.post('/premium-paid-orders/:orderId/remove', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        if (req.body && (Array.isArray(req.body) || Object.keys(req.body).length)) {
            return res.status(400).json({ success: false, error: 'Checkout removal does not accept payment or invoice inputs.' });
        }
        const state = getState(req);
        const token = randomBytes(16).toString('hex');
        let locked = false;
        try {
            locked = await premiumPaidOrderStore.acquireCheckoutLease(identity.iaddress, token);
            if (!locked) return res.status(409).json({ success: false,
                error: 'A checkout is already being checked. Refresh status and retry removal.' });
            const order = await premiumPaidOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) return res.status(404).json({ success: false, error: 'Payable order not found.' });
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            if (order.candidate) return res.status(409).json({ success: false,
                error: 'This checkout has a payment awaiting verification and cannot be removed. Do not pay again.' });
            if (order.invoice) {
                const discovery = await findPremiumPayment({ apiUrl, invoiceServiceToken,
                    invoiceDeepLink: order.invoice.deepLink, fetchImpl });
                if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                if (discovery.payment) {
                    await premiumPaidOrderStore.recordCandidate(order, discovery.payment);
                    if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                    return res.status(409).json({ success: false,
                        error: 'Payment found. This checkout cannot be removed. Refresh status; do not pay again.' });
                }
                if (discovery.status !== 'expired') return res.status(409).json({ success: false,
                    error: discovery.status === 'ambiguous'
                        ? 'Multiple payments match this checkout. It cannot be removed. Submit the transaction hash manually; do not pay again.'
                        : 'This invoice is still valid. Only expired, unpaid checkouts can be removed.' });
            } else {
                const age = Date.now() - order.priceTimestampMs;
                if (!Number.isFinite(age) || age <= 300000) return res.status(409).json({ success: false,
                    error: 'This quote has not expired. Only expired, unpaid checkouts can be removed.' });
            }
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            await premiumPaidOrderStore.removeUnpaidOrder(order, token);
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            return res.json({ success: true, data: { orderId: order.orderId, removed: true } });
        } catch (error) {
            if (error instanceof PaymentTrackingConflict) return res.status(409).json({ success: false, error: error.message });
            console.error('Checkout removal failed:', error.name);
            return res.status(503).json({ success: false,
                error: 'Checkout removal unavailable. Payment status could not be safely checked. Retry; do not pay again.' });
        } finally {
            if (locked) {
                try { await premiumPaidOrderStore.releaseCheckoutLease(identity.iaddress, token); }
                catch (error) { console.error('Premium checkout lease release failed:', error.name); }
            }
        }
    });

    router.post('/premium-paid-orders/:orderId/check-payment', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        if (req.body && (Array.isArray(req.body) || Object.keys(req.body).length)) {
            return res.status(400).json({ success: false, error: 'Payment discovery does not accept transaction or invoice inputs.' });
        }
        const state = getState(req);
        try {
            let order = await premiumPaidOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) return res.status(404).json({ success: false, error: 'Payable order not found.' });
            if (!order.invoice) return res.status(409).json({ success: false, error: 'This payable invoice has not been issued yet.' });
            let discoveryStatus = null;
            if (!order.candidate) {
                const discovery = await findPremiumPayment({ apiUrl, invoiceServiceToken,
                    invoiceDeepLink: order.invoice.deepLink, fetchImpl });
                if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                discoveryStatus = discovery.status;
                if (discovery.payment) order = await premiumPaidOrderStore.recordCandidate(order, discovery.payment);
            }
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            return res.json({ success: true, data: { ...paidOrderSummary(order), discoveryStatus } });
        } catch (error) {
            if (error instanceof PaymentTrackingConflict) return res.status(409).json({ success: false, error: error.message });
            console.error('Automatic payment detection failed:', error.name);
            return res.status(503).json({ success: false,
                error: 'Automatic payment detection unavailable. Retry or submit the transaction hash manually. Do not pay again.' });
        }
    });

    router.post('/premium-paid-orders/:orderId/submit-payment', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        if (!checkoutAvailable()) return res.status(503).json({ success: false, error: 'Payable checkout is disabled.' });
        if (typeof req.body?.txid !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.txid) ||
            Object.keys(req.body).some(key => key !== 'txid')) {
            return res.status(400).json({ success: false, error: 'Provide a transaction hash only.' });
        }
        const state = getState(req);
        try {
            const order = await premiumPaidOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) return res.status(404).json({ success: false, error: 'Payable order not found.' });
            if (!order.invoice) return res.status(409).json({ success: false, error: 'This payable invoice has not been issued yet.' });
            const assessment = await verifyPremiumTransaction({ apiUrl, invoiceServiceToken,
                txid: req.body.txid, invoiceDeepLink: order.invoice.deepLink, fetchImpl });
            if (!['matched_confirmed', 'matched_unconfirmed'].includes(assessment.status)) {
                return res.status(409).json({ success: false, error: `Payment is ${assessment.status}; it cannot be submitted for activation.` });
            }
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            const stored = await premiumPaidOrderStore.recordCandidate(order, assessment);
            return res.json({ success: true, data: paidOrderSummary(stored) });
        } catch (error) {
            if (error instanceof PaymentTrackingConflict) return res.status(409).json({ success: false, error: error.message });
            console.error('Payable payment submission failed:', error.name);
            return res.status(503).json({ success: false, error: 'Payment submission unavailable. Retry the same transaction; do not pay again.' });
        }
    });

    router.post(['/premium-orders/:orderId/verify-transaction', '/premium-orders/:orderId/track-transaction'], async (req, res) => {
        const trackPayment = req.path.endsWith('/track-transaction');
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        const state = getState(req);
        if (typeof req.body?.txid !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.txid) ||
            Object.keys(req.body).some((key) => key !== 'txid')) {
            return res.status(400).json({ success: false, error: 'Provide a 64-character transaction hash only.' });
        }
        try {
            if (!premiumOrderStore || !invoiceServiceToken) throw new Error('Transaction verifier is not configured');
            const order = await premiumOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) {
                return res.status(404).json({ success: false, error: 'Premium order not found.' });
            }
            if (order.invoice?.invoiceVersion !== 4 || typeof order.invoice.deepLink !== 'string') {
                return res.status(409).json({ success: false, error: 'Transaction verification requires a tagged v4 invoice.' });
            }
            const data = await verifyPremiumTransaction({
                apiUrl, invoiceServiceToken, txid: req.body.txid, invoiceDeepLink: order.invoice.deepLink, fetchImpl
            });
            if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
            if (trackPayment) {
                if (data.status !== 'matched_confirmed') {
                    return res.status(409).json({ success: false, error: 'Only a confirmed, exact invoice match can be recorded. Check the transaction first.' });
                }
                if (!Number.isSafeInteger(data.blockHeight) || data.blockHeight < 0 ||
                    typeof data.blockHash !== 'string' || !/^[a-f0-9]{64}$/.test(data.blockHash)) {
                    throw new Error('Invalid confirmed payment block');
                }
                const saved = await premiumOrderStore.recordConfirmedPayment(order, data);
                const latestCheck = await premiumOrderStore.getPaymentRecheck(order.orderId);
                return res.json({ success: true, data: {
                    recorded: true, created: saved.created, observation: paymentObservationSummary(saved.record),
                    latestCheck, automaticRechecksEnabled: paymentRechecksEnabled
                } });
            }
            return res.json({ success: true, data: {
                txid: data.txid, readOnly: true, premiumActivated: false, status: data.status,
                confirmations: data.confirmations, outputIndexes: data.outputIndexes, observedTip: data.observedTip
            } });
        } catch (error) {
            if (error instanceof PaymentTrackingConflict) {
                return res.status(409).json({ success: false, error: error.message });
            }
            console.error('Premium transaction verification failed:', error.message);
            return res.status(503).json({ success: false, error: trackPayment
                ? 'Payment tracking unavailable. Nothing has been activated; retry safely.'
                : 'Transaction verification unavailable. Please try again.' });
        }
    });

    router.post('/premium-orders/:orderId/wallet-test', async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        const state = getState(req);
        try {
            if (!taggedInvoicePreviews || !premiumOrderStore) {
                return res.status(503).json({ success: false, error: 'Tagged invoice previews must be enabled for the wallet test.' });
            }
            const order = await premiumOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) {
                return res.status(404).json({ success: false, error: 'Premium order not found.' });
            }
            const age = Date.now() - order.createdAt;
            if (!Number.isFinite(age) || age < 0 || age > 2 * 60 * 1000) {
                return res.status(409).json({ success: false, error: 'Generate a new preview before scanning the wallet test.' });
            }
            if (order.status !== 'preview' || order.paymentMatching !== 'unavailable' ||
                order.invoice?.invoiceVersion !== 4 ||
                !/^x[1-9A-HJ-NP-Za-km-z]{33}$/.test(order.invoice.paymentTag) ||
                typeof order.invoice.deepLink !== 'string' ||
                !/^i[a-z0-9]{33}:\/\/x-callback-url\/i[a-z0-9]{33}\/[a-z0-9_-]+$/i.test(order.invoice.deepLink)) {
                return res.status(409).json({ success: false, error: 'This preview does not contain a tagged v4 test invoice.' });
            }
            const qrCode = await makeQrCode(order.invoice.deepLink);
            if (getState(req) !== state) {
                return res.status(401).json({ success: false, error: 'Session expired.' });
            }
            return res.json({ success: true, data: { orderId: order.orderId, scanOnly: true, qrCode } });
        } catch (error) {
            console.error('Wallet scan test failed:', error.message);
            return res.status(503).json({ success: false, error: 'Wallet scan test unavailable. Please try again.' });
        }
    });

    router.get(['/premium-orders/:orderId', '/premium-orders/:orderId/payment-observation'], async (req, res) => {
        const identity = await authenticatedIdentity(req, res);
        if (!identity) return;
        const state = getState(req);
        try {
            if (!premiumOrderStore) throw new Error('Premium order store is not configured');
            const order = await premiumOrderStore.get(req.params.orderId);
            if (!order || order.iaddress !== identity.iaddress) {
                return res.status(404).json({ success: false, error: 'Premium order not found.' });
            }
            if (req.path.endsWith('/payment-observation')) {
                const record = await premiumOrderStore.getPaymentObservation(order.orderId);
                if (record && record.iaddress !== identity.iaddress) throw new Error('Payment observation owner mismatch');
                const latestCheck = record ? await premiumOrderStore.getPaymentRecheck(order.orderId) : null;
                if (getState(req) !== state) return res.status(401).json({ success: false, error: 'Session expired.' });
                return res.json({ success: true, data: {
                    recorded: record !== null, observation: record ? paymentObservationSummary(record) : null,
                    latestCheck, automaticRechecksEnabled: paymentRechecksEnabled
                } });
            }
            return res.json({ success: true, data: premiumOrderSummary(order) });
        } catch (error) {
            console.error('Premium order lookup failed:', error.message);
            return res.status(503).json({ success: false, error: 'Premium order unavailable. Please try again.' });
        }
    });

    router.post('/logout', (req, res) => {
        discard(browserKey(req));
        res.clearCookie(cookieName, cookieOptions);
        return res.json({ success: true });
    });
    return router;
}
