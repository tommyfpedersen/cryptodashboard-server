import test from 'node:test';
import assert from 'node:assert/strict';
import { getAddressBalance } from '../currencies/currenciesUtils.js';
import { calculateUserMiningRewards, calculateUserStakingRewards } from './pbaasUtils.js';

test('skips user input for a missing network without calling the API', async () => {
    const data = { pbaasList: [{ blockchain: 'VRSC' }] };
    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    const warnings = [];
    globalThis.fetch = () => { throw new Error('API should not be called'); };
    console.warn = (message) => warnings.push(message);
    try {
        await getAddressBalance('vARRR', data, 'address');
        calculateUserStakingRewards('vARRR', data, '100');
        calculateUserMiningRewards('vARRR', data, '1');
        assert.deepEqual(data.pbaasList, [{ blockchain: 'VRSC' }]);
        assert.equal(warnings.length, 3);
        assert.ok(warnings.every((message) => message.includes('vARRR')));
    } finally {
        globalThis.fetch = originalFetch;
        console.warn = originalWarn;
    }
});

test('processes user input for an available network', async () => {
    const item = {
        blockchain: 'VRSC', circulatingSupply: '1,000', stakingSupply: '500',
        networkHashrate: '100', blocktime: 60, blockReward: 1, nativePrice: 2
    };
    const data = { pbaasList: [item] };
    const originalFetch = globalThis.fetch;
    let requestedUrl;
    globalThis.fetch = async (url) => {
        requestedUrl = url;
        return { json: async () => ({ result: { currencybalance: { i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV: 42 } } }) };
    };
    try {
        await getAddressBalance('VRSC', data, 'test%40');
        calculateUserStakingRewards('VRSC', data, '200');
        calculateUserMiningRewards('VRSC', data, '3');
        assert.ok(requestedUrl.endsWith('/vrsc/addressindex/getaddressbalance/test@'));
        assert.equal(item.lookupAddress, 'test@');
        assert.deepEqual(item.addressBalanceArray, [{ currencyName: 'VRSC', amount: 42 }]);
        assert.equal(item.stakingAmount, 200);
        assert.equal(item.miningHash, 3);
        assert.ok(item.stakingRewardsDaily > 0);
        assert.ok(item.miningRewardsDaily > 0);
    } finally {
        globalThis.fetch = originalFetch;
    }
});
