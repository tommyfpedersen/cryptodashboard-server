import { getCurrenciesConfig } from '../verus/currencies/currenciesConfig.js';

export const premiumPriceUsd = '9.00';
export const premiumDurationDays = 30;

export function isSupportedPremiumPlan(priceUsd, durationDays) {
    return (priceUsd === premiumPriceUsd && durationDays === premiumDurationDays) ||
        (priceUsd === '0.10' && durationDays === 2);
}

export async function getPremiumQuote(readPriceCache, priceUsd = '0.10') {
    if (priceUsd !== '0.10' && priceUsd !== premiumPriceUsd) throw new Error('Invalid premium price');
    const cache = await readPriceCache('cache.json');
    const age = Date.now() - cache?.cacheTimestampMs;
    if (cache?.error || cache?.outofsync || !Number.isFinite(cache?.cacheTimestampMs) ||
        !Number.isFinite(age) || age < 0 || age > 5 * 60 * 1000) {
        throw new Error('VRSC price cache is missing or older than five minutes. Refresh the cache server, then try again.');
    }
    const config = getCurrenciesConfig().find(item => item.blockchain === 'VRSC');
    const price = cache.allCurrenciesFromBaskets?.find(item =>
        item.blockchain === 'VRSC' && item.currencyReserve?.nativeCurrencyName === 'VRSC'
    )?.currencyReserve?.nativeCurrencyBasePrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) throw new Error('A valid VRSC price is unavailable');
    const units = Math.ceil(Number(priceUsd) / price * 100000000);
    if (!Number.isSafeInteger(units) || units <= 0) throw new Error('Invalid premium quote');
    return {
        amountVrsc: `${Math.floor(units / 100000000)}.${String(units % 100000000).padStart(8, '0')}`,
        amountSatoshis: String(units), currencyId: config.nativeCurrencyId,
        priceTimestampMs: cache.cacheTimestampMs, priceUsdPerVrsc: price
    };
}
