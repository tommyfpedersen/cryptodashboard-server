import { getDetailedHealth } from '../api/api.js';

/**
 * Check if a network is online using the detailed health endpoint
 * @param {string} rpcBaseUrl - The RPC endpoint URL
 * @param {string} networkId - The network ID for the API call
 * @param {string} networkName - The network name for logging
 * @returns {Promise<boolean>} - true if online, false if offline
 */
export async function isNetworkOnline(rpcBaseUrl, networkId, networkName) {
    try {
        const networks = await getDetailedHealth(rpcBaseUrl);
        return getNetworkStatus(networks, networkId, networkName);
    } catch (error) {
        console.error(`⚠️  Network ${networkName} check failed:`, error.message);
        return false;
    }
}

/**
 * Check status of all networks
 * @param {Array} pbaasConfig - Configuration array for all networks
 * @returns {Promise<Object>} - Object with network names as keys and online status as values
 */
export async function checkAllNetworksStatus(pbaasConfig) {
    const networkStatus = {};
    const healthByApi = new Map();
    
    for (const config of pbaasConfig) {
        if (!healthByApi.has(config.rpcBaseUrl)) {
            healthByApi.set(config.rpcBaseUrl, await getDetailedHealth(config.rpcBaseUrl));
        }
        networkStatus[config.name] = getNetworkStatus(healthByApi.get(config.rpcBaseUrl), config.networkId, config.name);
    }
    
    return networkStatus;
}

function getNetworkStatus(networks, networkId, networkName) {
    const health = networks[networkId];
    if (health?.status !== 'online' && health?.status !== 'offline') {
        throw new Error(`Detailed health check has no valid status for ${networkName} (${networkId})`);
    }
    if (health.status === 'offline') {
        console.warn(`Network ${networkName} is OFFLINE: ${health.reason || health.checks?.reason || 'reported by detailed health check'}`);
    }
    return health.status === 'online';
}

/**
 * Filter pbaas array to only include online networks
 * @param {Array} pbaasList - List of pbaas data
 * @param {Object} networkStatus - Network status object from checkAllNetworksStatus
 * @returns {Array} - Filtered pbaas list with only online networks
 */
export function filterOfflineNetworks(pbaasList, networkStatus) {
    return pbaasList.filter(item => networkStatus[item.blockchain] !== false);
}
