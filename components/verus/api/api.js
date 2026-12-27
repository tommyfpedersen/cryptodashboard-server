import dotenv from 'dotenv';
dotenv.config();

export async function getDetailedHealth(rpcBaseUrl) {
    const url = new URL('health/all/detailed', rpcBaseUrl.endsWith('/') ? rpcBaseUrl : `${rpcBaseUrl}/`);
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Detailed health check failed: HTTP ${response.status}`);
    }
    const payload = await response.json();
    if (!payload?.networks || typeof payload.networks !== 'object' || Array.isArray(payload.networks) || payload.error != null) {
        throw new Error('Detailed health check returned invalid network data');
    }
    return payload.networks;
}

export async function getAddressCurrencyBalances(rpcBaseUrl, networkId, address, { fetchImpl = fetch } = {}) {
    if (!rpcBaseUrl) throw new Error('Address balance lookup requires API_BASE_URL');
    const url = new URL(`${networkId}/addressindex/getaddressbalance/${encodeURIComponent(address)}`,
        rpcBaseUrl.endsWith('/') ? rpcBaseUrl : `${rpcBaseUrl}/`);
    const response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Balance lookup returned HTTP ${response.status}`);
    const payload = await response.json();
    const balances = payload?.result?.currencybalance;
    if (payload?.error == null && balances === undefined &&
        payload?.result?.balance === 0 && payload?.result?.received === 0) {
        return {};
    }
    if (payload?.error != null || !balances || typeof balances !== 'object' || Array.isArray(balances)) {
        throw new Error('Invalid address balance response');
    }
    if (Object.values(balances).some((amount) =>
        typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount >= 1e21)) {
        throw new Error('Invalid address balance amount');
    }
    return balances;
}

export async function getMiningInfo(rpcBaseUrl, networkId) {
    return getRpcResult(rpcBaseUrl, networkId, 'mining/getmininginfo');
}

export async function getCoinSupply(rpcBaseUrl, networkId, block) {
    return getRpcResult(rpcBaseUrl, networkId, `blockchain/coinsupply/${block}`);
}

export async function getBlockSubsidy(rpcBaseUrl, networkId, block) {
    return getRpcResult(rpcBaseUrl, networkId, `mining/getblocksubsidy/${block}`);
}

export async function getBlock(rpcBaseUrl, networkId, block) {
    return getRpcResult(rpcBaseUrl, networkId, `blockchain/getblock/${block}`);
}

export async function getPeerInfo(rpcBaseUrl, networkId) {
    return getRpcResult(rpcBaseUrl, networkId, 'network/getpeerinfo/');
}

export async function getCurrencyState(rpcBaseUrl, networkId, currencyName, blockstart, blockend, blockintervals, converttocurrency) {
    return getRpcResult(rpcBaseUrl, networkId, `multichain/getcurrencystate/${currencyName}/${blockstart}/${blockend}/${blockintervals}/${converttocurrency}/`);
}

export async function getCurrency(rpcBaseUrl, networkId, currencyName) {
    return getRpcResult(rpcBaseUrl, networkId, `multichain/getcurrency/${currencyName}`);
}

export async function getMempoolInfo(rpcBaseUrl, networkId) {
    return getRpcResult(rpcBaseUrl, networkId, 'blockchain/getmempoolinfo');
}

export async function getBlockHash(rpcBaseUrl, networkId, blockHeight) {
    return getRpcResult(rpcBaseUrl, networkId, `blockchain/getblockhash/${blockHeight}`);
}

export async function getBlockData(rpcBaseUrl, networkId, blockHashOrHeight) {
    return getRpcResult(rpcBaseUrl, networkId, `blockchain/getblock/${blockHashOrHeight}`);
}

async function getRpcResult(rpcBaseUrl, networkId, endpoint) {
    try {
        const response = await fetch(`${rpcBaseUrl}${networkId}/${endpoint}`);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const payload = await response.json();
        if (payload?.error != null) {
            const rpcError = payload.error;
            const message = typeof rpcError === 'string' ? rpcError : rpcError.message || 'RPC error';
            const code = rpcError.code != null ? ` (code ${rpcError.code})` : '';
            throw new Error(`${message}${code}`);
        }
        if (payload?.message === 'fetch failed' || payload?.result == null) {
            throw new Error(payload?.message || 'RPC response has no result');
        }
        return payload.result;
    } catch (error) {
        console.warn(`RPC request failed for ${networkId}/${endpoint}:`, error.message);
        return null;
    }
}