import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import WebSocket from 'ws';
import QRCode from 'qrcode';
import { getCurrenciesConfig } from '../verus/currencies/currenciesConfig.js';
import { getAddressCurrencyBalances } from '../verus/api/api.js';

const challengeLifetime = 2 * 60 * 1000;
const sessionLifetime = 24 * 60 * 60 * 1000;
const cookieName = 'cryptodashboard_login';
const maxStates = 1000;

export function createVerusLoginRouter({
    apiUrl = process.env.VERUS_LOGIN_SERVER_API,
    wsUrl = process.env.VERUS_LOGIN_SERVER_WS,
    rpcBaseUrl = process.env.API_BASE_URL,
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

    router.post('/logout', (req, res) => {
        discard(browserKey(req));
        res.clearCookie(cookieName, cookieOptions);
        return res.json({ success: true });
    });
    return router;
}
