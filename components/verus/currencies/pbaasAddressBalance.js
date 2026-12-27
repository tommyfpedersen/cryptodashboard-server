import { Router } from 'express';
import { getAddressCurrencyBalances } from '../api/api.js';
import { getPbaasConfig } from '../pbaas/pbaasConfig.js';
import { getCurrenciesInfo } from './currenciesInfo.js';

function formatAmount(units) {
    const whole = units / 100000000n;
    const fraction = (units % 100000000n).toString().padStart(8, '0');
    return `${whole}.${fraction}`;
}

export async function lookupPbaasAddressBalance(address, { networks = getPbaasConfig(), fetchImpl = fetch } = {}) {
    const results = await Promise.all(networks.map(async (network) => {
        try {
            const balances = await getAddressCurrencyBalances(network.rpcBaseUrl, network.networkId, address, { fetchImpl });
            return { network, balances };
        } catch (error) {
            console.warn(`PBaaS address balance unavailable on ${network.name}:`, error.message);
            return { network, error: true };
        }
    }));
    const unavailableNetworks = results.filter((result) => result.error).map(({ network }) => network.name);
    if (!results.length || unavailableNetworks.length === results.length) {
        throw new Error('Address balances are unavailable on all configured chains. Please try again.');
    }

    const grouped = new Map();
    for (const { network, balances } of results) {
        if (!balances) continue;
        for (const [currencyId, amount] of Object.entries(balances)) {
            const units = BigInt(amount.toFixed(8).replace('.', ''));
            if (units === 0n) continue;
            if (!grouped.has(currencyId)) {
                grouped.set(currencyId, { currencyId, totalUnits: 0n, chains: [], source: network });
            }
            const currency = grouped.get(currencyId);
            currency.totalUnits += units;
            currency.chains.push({ networkName: network.name, amount: formatAmount(units) });
        }
    }
    const currencies = [...grouped.values()];
    const currenciesInfo = getCurrenciesInfo();
    let namesUnavailable = false;
    for (let start = 0; start < currencies.length; start += 4) {
        await Promise.all(currencies.slice(start, start + 4).map(async (currency) => {
            const { source, currencyId } = currency;
            currency.currencyName = currencyId;
            try {
                const url = new URL(`${source.networkId}/multichain/getcurrency/${encodeURIComponent(currencyId)}`,
                    source.rpcBaseUrl.endsWith('/') ? source.rpcBaseUrl : `${source.rpcBaseUrl}/`);
                const response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(30000) });
                if (!response.ok) throw new Error(`Currency lookup returned HTTP ${response.status}`);
                const payload = await response.json();
                const name = payload?.result?.fullyqualifiedname || payload?.result?.name;
                if (payload?.error != null || payload?.result?.currencyid !== currencyId ||
                    typeof name !== 'string' || !name.trim()) {
                    throw new Error('Invalid currency name response');
                }
                currency.currencyName = name;
                const info = currenciesInfo.find((item) => item.currencyName === name || item.currencyAlias === name);
                if (info) currency.currencyIcon = info.currencyIcon;
            } catch (error) {
                console.warn(`PBaaS balance currency name unavailable on ${source.name}:`, error.message);
                namesUnavailable = true;
            }
        }));
    }
    return {
        currencies: currencies.map(({ totalUnits, source, ...currency }) => ({
            ...currency, total: formatAmount(totalUnits)
        })).sort((a, b) => a.currencyName.localeCompare(b.currencyName) || a.currencyId.localeCompare(b.currencyId)),
        unavailableNetworks,
        partial: unavailableNetworks.length > 0,
        namesUnavailable
    };
}

export function addBalanceUsdValues(result, cache) {
    const prices = new Map();
    const addPrice = (network, currencyId, price) => {
        if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
            const key = JSON.stringify([network, currencyId]);
            if (!prices.has(key)) prices.set(key, price);
        }
    };
    for (const basket of cache?.allCurrenciesFromBaskets || []) {
        const reserve = basket.currencyReserve;
        if (!reserve) continue;
        addPrice(basket.blockchain, reserve.currencyId, reserve.currencyPriceUSD);
        for (const currency of reserve.basketCurrencyArray || []) {
            addPrice(basket.blockchain, currency.currencyId, currency.priceUSD);
        }
    }
    const formatUsd = (value) => value.toLocaleString('en-US', {
        style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2
    });
    let pricesUnavailable = false;
    let grandTotal = 0;
    const currencies = result.currencies.map((currency) => {
            let total = 0;
            let complete = true;
            const chains = currency.chains.map((chain) => {
                const price = prices.get(JSON.stringify([chain.networkName, currency.currencyId]));
                const value = Number(chain.amount) * price;
                if (!Number.isFinite(value)) {
                    complete = false;
                    pricesUnavailable = true;
                    return { ...chain, valueUsd: 'N/A' };
                }
                total += value;
                grandTotal += value;
                return { ...chain, valueUsd: formatUsd(value) };
            });
            if (!Number.isFinite(total)) {
                complete = false;
                pricesUnavailable = true;
            }
            return { ...currency, chains, totalUsd: complete ? formatUsd(total) : 'N/A' };
        });
    if (!Number.isFinite(grandTotal)) pricesUnavailable = true;
    return {
        ...result,
        currencies,
        grandTotalUsd: Number.isFinite(grandTotal) ? formatUsd(grandTotal) : 'N/A',
        pricesUnavailable,
        pricesStale: Boolean(cache?.outofsync)
    };
}

export function createPbaasAddressBalanceRouter({ readPriceCache, ...options } = {}) {
    const router = Router();
    router.get('/', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const address = typeof req.query.address === 'string' ? req.query.address.trim() : '';
        if (!address || address.length > 128 || /[\u0000-\u001f\u007f/\\?#]/.test(address) ||
            address === '.' || address === '..') {
            return res.status(400).json({ error: 'Enter a valid address or VerusID (up to 128 characters).' });
        }
        try {
            const balances = await lookupPbaasAddressBalance(address, options);
            let cache;
            if (readPriceCache) {
                try {
                    cache = await readPriceCache('cache.json');
                } catch (error) {
                    console.warn('PBaaS balance USD prices unavailable:', error.message);
                }
            }
            const result = addBalanceUsdValues(balances, cache);
            res.render('partials/pbaasAddressBalanceRows', result, (error, html) => {
                if (error) {
                    console.error('Failed to render PBaaS address balances:', error);
                    return res.status(500).json({ error: 'Unable to display PBaaS address balances.' });
                }
                return res.json({ html });
            });
        } catch (error) {
            console.error('PBaaS address balance lookup failed:', error.message);
            return res.status(503).json({ error: 'Address balances are unavailable on all configured chains. Please try again.' });
        }
    });
    return router;
}
