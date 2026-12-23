import dotenv from 'dotenv';
dotenv.config();

import { getPbaasConfig } from './pbaasConfig.js';
import { getCurrenciesConfig } from './../currencies/currenciesConfig.js';

import { getMiningInfo, getCoinSupply, getCurrency, getBlockSubsidy, getBlock, getPeerInfo, getMempoolInfo } from "../api/api.js";
import { calculateMiningRewards, calculateStakingRewards } from './pbaasUtils.js';
import { checkAllNetworksStatus, filterOfflineNetworks } from './networkStatus.js';
import { getLatestBlockActivity } from './blockUtils.js';
import { json } from 'express';


export async function getAllPbaasStatus() {
    const pbaasConfig = getPbaasConfig();
    let pbaasStatusArray = [];
  

     for (let i = 0; i < pbaasConfig.length; i++) {
        let result = {};
        result.name = pbaasConfig[i].name;
        result.online = false;
        result.statusMessage = "Updating and syncing node...";

        const miningInfo = await getMiningInfo(pbaasConfig[i].rpcBaseUrl, pbaasConfig[i].networkId);
        if (miningInfo) {
            result.online = true;
            result.blocks = miningInfo.blocks;
            result.statusMessage = "Node Running";
        }

        pbaasStatusArray.push(result);

     }

     return pbaasStatusArray;
}


export async function getAllPbaas(allCurrenciesFromBaskets, checkedNetworkStatus) {
    const pbaasConfig = getPbaasConfig();
    const currenciesConfig = getCurrenciesConfig();
    
    // Check network status for all networks
    const networkStatus = checkedNetworkStatus ?? await checkAllNetworksStatus(pbaasConfig);

    let pbaasArray = [];

    for (let i = 0; i < pbaasConfig.length; i++) {
        if (networkStatus[pbaasConfig[i].name] === false) continue;
        const currentCurrenciesFromBasket = allCurrenciesFromBaskets.filter((item) => { return item.blockchain === pbaasConfig[i].name });

        let nativePrice = 0;
        let basketReservesList = [];
        let basketReservesValueUSD = 0;
        let basketVolume24HoursList = [];
        let basketVolume24HoursUSD = 0;
        let basketVolume7DaysList = [];
        let basketVolume7DaysUSD = 0;
        let basketVolume30DaysList = [];
        let basketVolume30DaysUSD = 0;


        if (currentCurrenciesFromBasket.length > 0) {
            nativePrice = currentCurrenciesFromBasket[0].currencyReserve.nativeCurrencyBasePrice;

            // basket reserves
            currentCurrenciesFromBasket.forEach((item) => {
                basketReservesValueUSD = basketReservesValueUSD + item.currencyReserveBasketValueUSD;
                basketReservesList.push({
                    blockchain: item.blockchain,
                    name: item.name,
                    currencyId: item.currencyReserve.currencyId,
                    currencyReserveBasketValueUSD: item.currencyReserveBasketValueUSD,
                    currencyVolume24Hours: item.currencyVolume24Hours.volumeArray,
                    currencyVolume24HoursUSD: item.currencyVolume24Hours.totalVolumeUSD,
                    currencyVolume7Days: item.currencyVolume7Days.volumeArray,
                    currencyVolume7DaysUSD: item.currencyVolume7Days.totalVolumeUSD,
                    currencyVolume30Days: item.currencyVolume30Days.volumeArray,
                    currencyVolume30DaysUSD: item.currencyVolume30Days.totalVolumeUSD,
                    basketCurrencyArray: item.currencyReserve.basketCurrencyArray,
                    basketReserveValueNativeCurrencyUSD: item.currencyReserve.basketReserveValueNativeCurrencyUSD,
                    currencySupply: item.currencyReserve.currencySupply,
                    currencyPriceUSD: item.currencyReserve.currencyPriceUSD
                })
            })

            // sort by name
            basketReservesList.sort((a, b) => {
            const nameA = a.name.toUpperCase(); // ignore upper and lowercase
            const nameB = b.name.toUpperCase(); // ignore upper and lowercase
            if (nameA < nameB) {
                return -1;
            }
            if (nameA > nameB) {
                return 1;
            }
            
            // names must be equal
            return 0;
            });
            

            // 24 hours Volume
            currentCurrenciesFromBasket.forEach((item) => {
                basketVolume24HoursUSD = basketVolume24HoursUSD + item.currencyVolume24Hours.totalVolumeUSD;
                basketVolume24HoursList.push({
                    blockchain: item.blockchain,
                    name: item.name,
                    basketVolumeValueUSD: Math.round(item.currencyVolume24Hours.totalVolumeUSD).toLocaleString()
                })
            })
            basketVolume24HoursUSD = Math.round(basketVolume24HoursUSD).toLocaleString();
            basketVolume24HoursList.sort((a, b) => parseFloat(b.basketVolumeValueUSD.replace(/,/g, '')) - parseFloat(a.basketVolumeValueUSD.replace(/,/g, '')));

            // 7 days Volume
            currentCurrenciesFromBasket.forEach((item) => {
                basketVolume7DaysUSD = basketVolume7DaysUSD + item.currencyVolume7Days.totalVolumeUSD;
                basketVolume7DaysList.push({
                    blockchain: item.blockchain,
                    name: item.name,
                    basketVolumeValueUSD: Math.round(item.currencyVolume7Days.totalVolumeUSD).toLocaleString()
                })
            })
            basketVolume7DaysUSD = Math.round(basketVolume7DaysUSD).toLocaleString();
            basketVolume7DaysList.sort((a, b) => parseFloat(b.basketVolumeValueUSD.replace(/,/g, '')) - parseFloat(a.basketVolumeValueUSD.replace(/,/g, '')));

            // 30 days Volume
            currentCurrenciesFromBasket.forEach((item) => {
                basketVolume30DaysUSD = basketVolume30DaysUSD + item.currencyVolume30Days.totalVolumeUSD;
                basketVolume30DaysList.push({
                    blockchain: item.blockchain,
                    name: item.name,
                    basketVolumeValueUSD: Math.round(item.currencyVolume30Days.totalVolumeUSD).toLocaleString()
                })
            })
            basketVolume30DaysUSD = Math.round(basketVolume30DaysUSD).toLocaleString();
            basketVolume30DaysList.sort((a, b) => parseFloat(b.basketVolumeValueUSD.replace(/,/g, '')) - parseFloat(a.basketVolumeValueUSD.replace(/,/g, '')));
        }

        const miningInfo = await getMiningInfo(pbaasConfig[i].rpcBaseUrl, pbaasConfig[i].networkId);
        const activityAsOfMs = Date.now();
        const currencyInfo = await getCurrency(pbaasConfig[i].rpcBaseUrl, pbaasConfig[i].networkId, pbaasConfig[i].name)
        const marketCapStats = miningInfo ? await getMarketCapStats(miningInfo, currencyInfo, pbaasConfig[i], nativePrice) : { circulatingSupply: 0, marketCap: 0, fullyDilutedMarketCap: 0, circulatingSupplyPercentage: 0, maxSupply: pbaasConfig.maxSupply };
        const blockAndFeePoolRewards = miningInfo ? await getBlockAndFeePoolRewards(miningInfo, pbaasConfig[i]) : { blockReward: 0, feeReward: 0, averageblockfees: 0, blockLastSend: "", stakingSupply: 0 };
        const mempoolInfo = await getMempoolInfo(pbaasConfig[i].rpcBaseUrl, pbaasConfig[i].networkId);
        
        const { latestBlocks, latestTransactions } = miningInfo
            ? await getLatestBlockActivity(pbaasConfig[i].rpcBaseUrl, pbaasConfig[i].networkId, miningInfo.blocks)
            : { latestBlocks: [], latestTransactions: [] };

        // Provide defaults for calculations when miningInfo is missing
        const blockheight = miningInfo ? miningInfo.blocks : 0;
        const blocktime = currencyInfo ? currencyInfo.blocktime : 0;
        const networkHashrate = miningInfo ? (Math.round(miningInfo.networkhashps) / 1000000000).toFixed(0).toLocaleString() : "0";
        const stakingSupply = miningInfo ? miningInfo.stakingsupply : 0;
        const networkhashps = miningInfo ? miningInfo.networkhashps : 0;

        // Initialize default reward values
        let stakingRewards = { stakingApy: 0, stakingPct: 0, stakingAmount: 0, stakingRewardsDaily: 0, stakingRewardsDailyUSD: 0, stakingRewardsMonthly: 0, stakingRewardsMonthlyUSD: 0, stakingRewardsYearly: 0, stakingRewardsYearlyUSD: 0, oneDailyStakeAmount: 0, oneMonthlyStakeAmount: 0, oneYearlyStakeAmount: 0, oneDailyStakeAmountUSD: 0, oneMonthlyStakeAmountUSD: 0, oneYearlyStakeAmountUSD: 0 };
        let miningRewards = { miningHash: 0, miningRewardsDaily: 0, miningRewardsDailyUSD: 0, miningRewardsMonthly: 0, miningRewardsMonthlyUSD: 0, miningRewardsYearly: 0, miningRewardsYearlyUSD: 0, oneDailyMiningHashReward: 0, oneMonthlyMiningHashReward: 0, oneYearlyMiningHashReward: 0 };

        if (currencyInfo && miningInfo) {
            stakingRewards = calculateStakingRewards(blocktime, blockAndFeePoolRewards.blockReward, marketCapStats.circulatingSupply, stakingSupply, 100, nativePrice)
            miningRewards = calculateMiningRewards(blocktime, blockAndFeePoolRewards.blockReward, networkhashps, 1, nativePrice)
        }

        let basketReservesListSortByValue = [...basketReservesList];
        let currenciesOnBlockchain = currenciesConfig.filter((currency) => {
            return currency.blockchain === pbaasConfig[i].name
        })

        pbaasArray.push({
                blockchain: pbaasConfig[i].name,
                blockheight: blockheight,
                blocktime: blocktime,
                networkHashrate: networkHashrate,
                currenciesCount: currenciesOnBlockchain.length,
                marketCap: Math.round(marketCapStats.marketCap).toLocaleString(),
                fullyDilutedMarketCap: Math.round(marketCapStats.fullyDilutedMarketCap).toLocaleString(),
                circulatingSupplyPercentage: Math.round(marketCapStats.circulatingSupplyPercentage),
                circulatingSupply: Math.round(marketCapStats.circulatingSupply).toLocaleString(),
                maxSupply: Math.round(marketCapStats.maxSupply).toLocaleString(),
                priceAddrToAddr: pbaasConfig[i].priceAddrToAddr,
                priceBasketToReserve: pbaasConfig[i].priceBasketToReserve,
                priceReserveToReserve: pbaasConfig[i].priceReserveToReserve,
                priceId1RefNotYours: pbaasConfig[i].priceId1RefNotYours,
                priceId1RefYours: pbaasConfig[i].priceId1RefYours,
                priceId2RefAllYours: pbaasConfig[i].priceId2RefAllYours,
                priceId3RefAllYours: pbaasConfig[i].priceId3RefAllYours == null ? "" : pbaasConfig[i].priceId3RefAllYours,
                priceSubId: pbaasConfig[i].priceSubId,
                priceStorage: pbaasConfig[i].priceStorage,
                priceCurrency: pbaasConfig[i].priceCurrency,
                pricePbaas: pbaasConfig[i].pricePbaas == null ? "" : Math.round(pbaasConfig[i].pricePbaas).toLocaleString(),

                priceAddrToAddrUSD: Math.round(pbaasConfig[i].priceAddrToAddr * nativePrice).toLocaleString(),
                priceId1RefNotYoursUSD: Math.round(pbaasConfig[i].priceId1RefNotYours * nativePrice).toLocaleString(),
                priceId1RefYoursUSD: Math.round(pbaasConfig[i].priceId1RefYours * nativePrice).toLocaleString(),
                priceId2RefAllYoursUSD: Math.round(pbaasConfig[i].priceId2RefAllYours * nativePrice).toLocaleString(),
                priceId3RefAllYoursUSD: pbaasConfig[i].priceId3RefAllYours == null ? "" : Math.round(pbaasConfig[i].priceId3RefAllYours * nativePrice).toLocaleString(),
                priceSubIdUSD: Math.round(pbaasConfig[i].priceSubId * nativePrice).toLocaleString(),
                priceStorageUSD: Math.round(pbaasConfig[i].priceStorage * nativePrice).toLocaleString(),
                priceCurrencyUSD: Math.round(pbaasConfig[i].priceCurrency * nativePrice).toLocaleString(),
                pricePbaasUSD: pbaasConfig[i].pricePbaas == null ? "" : Math.round(pbaasConfig[i].pricePbaas * nativePrice).toLocaleString(),

                basketReservesList: basketReservesList,
                basketReservesListSortByValue: basketReservesListSortByValue.sort((a, b) => (b.currencyReserveBasketValueUSD - a.currencyReserveBasketValueUSD)),
                basketReservesValueUSD: basketReservesValueUSD,
                basketVolume24HoursList: basketVolume24HoursList,
                basketVolume24HoursUSD: basketVolume24HoursUSD,
                basketVolume7DaysList: basketVolume7DaysList,
                basketVolume7DaysUSD: basketVolume7DaysUSD,
                basketVolume30DaysList: basketVolume30DaysList,
                basketVolume30DaysUSD: basketVolume30DaysUSD,
                icon: pbaasConfig[i].icon,
                links: pbaasConfig[i].links,

                blockReward: blockAndFeePoolRewards.blockReward,
                feeReward: blockAndFeePoolRewards.feeReward,
                averageblockfees: blockAndFeePoolRewards.averageblockfees,
                blockRewardUSD: (Math.round(blockAndFeePoolRewards.blockReward * nativePrice * 10000) / 10000).toFixed(4).toLocaleString(),
                feeRewardUSD: (Math.round(blockAndFeePoolRewards.feeReward * nativePrice * 10000) / 10000).toFixed(4).toLocaleString(),
                averageblockfeesUSD: (Math.round(blockAndFeePoolRewards.averageblockfees * nativePrice * 10000) / 10000).toFixed(4).toLocaleString(),
                blockLastSend: blockAndFeePoolRewards.blockLastSend,
                stakingApy: (stakingRewards.stakingApy).toFixed(2).toLocaleString(),
                stakingPct: Math.round(stakingRewards.stakingPct),
                stakingSupply: Math.round(blockAndFeePoolRewards.stakingSupply).toLocaleString(),
                stakingAmount: stakingRewards.stakingAmount,
                stakingRewardsDaily: stakingRewards.stakingRewardsDaily,
                stakingRewardsDailyUSD: stakingRewards.stakingRewardsDailyUSD,
                stakingRewardsMonthly: stakingRewards.stakingRewardsMonthly,
                stakingRewardsMonthlyUSD: stakingRewards.stakingRewardsMonthlyUSD,
                stakingRewardsYearly: stakingRewards.stakingRewardsYearly,
                stakingRewardsYearlyUSD: stakingRewards.stakingRewardsYearlyUSD,
                stakingRewardsOneDailyStakeAmount: stakingRewards.oneDailyStakeAmount,
                stakingRewardsOneMonthlyStakeAmount: stakingRewards.oneMonthlyStakeAmount,
                stakingRewardsOneYearlyStakeAmount: stakingRewards.oneYearlyStakeAmount,
                stakingRewardsOneDailyStakeAmountUSD: stakingRewards.oneDailyStakeAmountUSD,
                stakingRewardsOneMonthlyStakeAmountUSD: stakingRewards.oneMonthlyStakeAmountUSD,
                stakingRewardsOneYearlyStakeAmountUSD: stakingRewards.oneYearlyStakeAmountUSD,
                stakingNote: pbaasConfig[i].stakingNote,

                miningHash: miningRewards.miningHash,
                miningRewardsDaily: miningRewards.miningRewardsDaily,
                miningRewardsDailyUSD: miningRewards.miningRewardsDailyUSD,
                miningRewardsMonthly: miningRewards.miningRewardsMonthly,
                miningRewardsMonthlyUSD: miningRewards.miningRewardsMonthlyUSD,
                miningRewardsYearly: miningRewards.miningRewardsYearly,
                miningRewardsYearlyUSD: miningRewards.miningRewardsYearlyUSD,
                miningRewardsOneDailyMiningHashReward: miningRewards.oneDailyMiningHashReward,
                miningRewardsOneMonthlyMiningHashReward: miningRewards.oneMonthlyMiningHashReward,
                miningRewardsOneYearlyMiningHashReward: miningRewards.oneYearlyMiningHashReward,

                mempoolSize: mempoolInfo ? mempoolInfo.size : 0,
                mempoolBytes: mempoolInfo ? mempoolInfo.bytes : 0,
                mempoolUsage: mempoolInfo ? mempoolInfo.usage : 0,
                
                latestBlocks: latestBlocks,
                latestTransactions: latestTransactions,
                activityAsOfMs: activityAsOfMs,

                nativePrice: nativePrice

            })
    }


    // pbaasArray.push(apyArray);

    // sort pbaas list by market cap
//    pbaasArray.sort((a, b) => parseFloat(b.networkHashrate.replace(/,/g, '')) - parseFloat(a.networkHashrate.replace(/,/g, '')));

    // Filter out offline networks from the array
    pbaasArray = filterOfflineNetworks(pbaasArray, networkStatus);

    // Add network status to the return object so frontend can display warnings
    return { 
        pbaasList: pbaasArray, 
        networkStatus: networkStatus 
    };
}

export async function getBlockAndFeePoolRewards(miningInfo, pbaasConfig) {
    let result = {};
    result.blockLastSend = "";
    result.block = 0;
    let blockFeeReward = 0;
    let feeReward = "";

    if (miningInfo) {
        const peerinfo = await getPeerInfo(pbaasConfig.rpcBaseUrl, pbaasConfig.networkId);
        if (Array.isArray(peerinfo) && peerinfo.length > 0) {
            result.blockLastSend = new Date(peerinfo[0].lastsend * 1000).toLocaleString();
            result.block = miningInfo.blocks;
            result.stakingSupply = miningInfo.stakingsupply;
            result.networkhashps = miningInfo.networkhashps;
            const block = await getBlock(pbaasConfig.rpcBaseUrl, pbaasConfig.networkId, miningInfo.blocks);
            const blocksubsidy = await getBlockSubsidy(pbaasConfig.rpcBaseUrl, pbaasConfig.networkId, miningInfo.blocks);
            block.tx[0].vout.map((item) => {
                blockFeeReward = blockFeeReward + item.value;
            })
            feeReward = Math.round((blockFeeReward - blocksubsidy?.miner) * 100000000) / 100000000;
            result.blockReward = blocksubsidy.miner;
            result.feeReward = feeReward;
            result.averageblockfees = miningInfo.averageblockfees
        }
    }

    return result;
}

// export async function calculateStakingRewards(blocktime, blockReward, totalSupply, stakingSupply, stakingAmountUnencoded, vrscPrice) {
//     let result = {};
//     let stakingAmount = 100;
//     if (stakingAmountUnencoded) {
//         stakingAmount = decodeURIComponent(stakingAmountUnencoded);
//     }
//     result.stakingAmount = stakingAmount;
//     result.stakingPct = stakingSupply / totalSupply * 100;
//     let apy = (24 * (3600 / blocktime) / 2) * blockReward * 365 / stakingSupply;
//     result.stakingApy = Math.round(apy * 10000) / 100;

//     result.rewardsDaily = Math.round(apy * stakingAmount / 365 * 10000) / 10000;
//     result.rewardsDailyUSD = Math.round(apy * stakingAmount / 365 * vrscPrice * 10000) / 10000;

//     result.rewardsMonthly = Math.round(apy * stakingAmount / 12 * 10000) / 10000;
//     result.rewardsMonthlyUSD = Math.round(apy * stakingAmount / 12 * vrscPrice * 10000) / 10000;

//     result.rewardsYearly = Math.round(apy * stakingAmount * 10000) / 10000;
//     result.rewardsYearlyUSD = Math.round(apy * stakingAmount * vrscPrice * 10000) / 10000;

//     result.oneDailyStakeAmount = Math.round(blockReward / apy * 365);
//     result.oneMonthlyStakeAmount = Math.round(blockReward / apy * 12);
//     result.oneYearlyStakeAmount = Math.round(blockReward / apy);
//     result.oneDailyStakeAmountUSD = Math.round(blockReward / apy * 365 * vrscPrice);
//     result.oneMonthlyStakeAmountUSD = Math.round(blockReward / apy * 12 * vrscPrice);
//     result.oneYearlyStakeAmountUSD = Math.round(blockReward / apy * vrscPrice);

//     return result;
// }

// export async function calculateMiningRewards(blocktime, blockReward, networkHashPerSecond, vrscMiningHashUnencoded, vrscPrice) {
//     let result = {};
//     let vrscMiningHash = 1;
//     if (vrscMiningHashUnencoded) {
//         vrscMiningHash = decodeURIComponent(vrscMiningHashUnencoded);
//     }

//     result.vrscMiningHash = vrscMiningHash;
//     let apy = (24 * (3600 / blocktime) / 2) * blockReward * 365 / networkHashPerSecond * 1000000;

//     result.rewardsDaily = Math.round(apy * vrscMiningHash / 365 * 10000) / 10000;
//     result.rewardsDailyUSD = Math.round(apy * vrscMiningHash / 365 * vrscPrice * 10000) / 10000;
//     result.rewardsMonthly = Math.round(apy * vrscMiningHash / 12 * 10000) / 10000;
//     result.rewardsMonthlyUSD = Math.round(apy * vrscMiningHash / 12 * vrscPrice * 10000) / 10000;
//     result.rewardsYearly = Math.round(apy * vrscMiningHash * 10000) / 10000;
//     result.rewardsYearlyUSD = Math.round(apy * vrscMiningHash * vrscPrice * 10000) / 10000;

//     result.oneDailyMiningHashReward = Math.round(blockReward / apy * 365);
//     result.oneMonthlyMiningHashReward = Math.round(blockReward / apy * 12);
//     result.oneYearlyMiningHashReward = Math.round(blockReward / apy);

//     return result;
// }


export async function getMarketCapStats(miningInfo, currencyInfo, pbaasConfig, nativeBasePrice) {
    let result = {};
    let circulatingSupply = 0;
    let circulatingSupplyPercentage = 0;
    let halvingCounter = 0;

    // Return empty result if miningInfo is null
    if (!miningInfo) {
        result.totalSupply = "syncing";
        result.circulatingSupply = "syncing";
        result.circulatingSupplyPercentage = "syncing";
        result.marketCap = "syncing";
        result.maxSupply = pbaasConfig.maxSupply;
        result.fullyDilutedMarketCap = "syncing";
        return result;
    }

    if (currencyInfo) {

        if (currencyInfo.preallocations) {
           // console.log("preallocations - " + pbaasConfig.name)

            /*    let currentEraFound = false;
                let blockCounter = 0;
                let eraBlockCounter = 0;
                let blockHeight = miningInfo.blocks;
                let rewardCounter = 0;
        
        
                currencyInfo.eras.forEach((era, index) => {
        
                    if (currentEraFound === true) {
                        return;
                    }
        
                    rewardCounter = era.reward;
        
                    if (blockHeight < era.eraend && era.eraend !== 0) {
                        circulatingSupply = circulatingSupply + (blockHeight - eraBlockCounter) * rewardCounter / 100000000;
                        halvingCounter = halvingCounter + era.halving;
                        currentEraFound = true;
                        console.log("low blockheight eraBlockCounter", eraBlockCounter, "circulatingSupply", circulatingSupply, "blockHeight", blockHeight, "rewardCounter", rewardCounter)
                        return;
                    }
        
                    if (blockHeight > era.eraend && era.eraend !== 0) {
                        eraBlockCounter = eraBlockCounter + (era.eraend - eraBlockCounter);
                        circulatingSupply = circulatingSupply + era.eraend * rewardCounter / 100000000;
                        halvingCounter = halvingCounter + era.halving;
                        console.log("high blockheight eraBlockCounter", eraBlockCounter, "circulatingSupply", circulatingSupply, "blockHeight", blockHeight, "rewardCounter", rewardCounter)
                        return;
                    }
        
                    if (era.eraend === 0) {
        
        
        
                        let blockHeightIsBiggerThanHalving = true;
                        let rewardCounter = era.reward;
                        let halvingCounter = era.halving;
        
                        console.log("blockHeight", blockHeight, "era.reward", era.reward)
        
                        if (blockHeight < era.halving) {
                            circulatingSupply = circulatingSupply + blockHeight * rewardCounter / 100000000;
                        } 
                        if(blockHeight > era.halving) {
                            while (blockHeightIsBiggerThanHalving) {
        
                                if (blockHeight > halvingCounter) {
                                    circulatingSupply = circulatingSupply + era.halving * rewardCounter / 100000000;
                                    halvingCounter = halvingCounter + era.halving;
                                    rewardCounter = rewardCounter / 2;
                                 console.log(index, "era.halving", era.halving, "halvingCounter", halvingCounter, "circulatingSupply", circulatingSupply, "rewardCounter", rewardCounter);
                                  //  halving = halving + era.halving;
        
                                } else {
                                    let deltaHeight = blockHeight - era.halving;
                                    console.log( "blockHeight",blockHeight,"deltaHeight", deltaHeight, "era.halving", era.halving,  "circulatingSupply", circulatingSupply, "rewardCounter", rewardCounter);
                                    circulatingSupply = circulatingSupply + deltaHeight * rewardCounter / 100000000;
                                    console.log("--> circulatingSupply", circulatingSupply)
                                    blockHeightIsBiggerThanHalving = false;
                                }
                            }
                        }
        
        
                    }
        
        
                })*/

            // result.circulatingSupply = circulatingSupply;
            // result.circulatingSupplyPercentage = circulatingSupply / pbaasConfig.maxSupply * 100;
            // result.marketCap = circulatingSupply * pbaasConfig.nativeBasePrice;
            // result.maxSupply = pbaasConfig.maxSupply;
            // result.fullyDilutedMarketCap = pbaasConfig.maxSupply * pbaasConfig.nativeBasePrice;

            circulatingSupply = pbaasConfig.maxSupply * 0.99
            result.circulatingSupply = circulatingSupply;
            result.circulatingSupplyPercentage = circulatingSupply / pbaasConfig.maxSupply * 100;
            result.marketCap = circulatingSupply * nativeBasePrice;
            result.maxSupply = pbaasConfig.maxSupply;
            result.fullyDilutedMarketCap = pbaasConfig.maxSupply * nativeBasePrice;


        } else {
            const coinSupplyInfo = await getCoinSupply(pbaasConfig.rpcBaseUrl, pbaasConfig.networkId, miningInfo.blocks);
            if (coinSupplyInfo) {
                let circulatingSupply = coinSupplyInfo.total;
                if (coinSupplyInfo.result === "success") {
                    result.totalSupply = circulatingSupply;
                    result.circulatingSupply = circulatingSupply;
                    result.circulatingSupplyPercentage = circulatingSupply / pbaasConfig.maxSupply * 100;
                    result.marketCap = circulatingSupply * nativeBasePrice;
                    result.maxSupply = pbaasConfig.maxSupply;
                    result.fullyDilutedMarketCap = pbaasConfig.maxSupply * nativeBasePrice;
                }
            }
            else {
                result.totalSupply = "syncing";
                result.circulatingSupply = "syncing";
                result.circulatingSupplyPercentage = "syncing";
                result.marketCap = "syncing";
                result.maxSupply = "syncing";
                result.fullyDilutedMarketCap = "syncing";
            }
        }
    }
    return result;
}