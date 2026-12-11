
import dotenv from 'dotenv';
dotenv.config();

import { getCurrenciesConfig } from './currenciesConfig.js';
import { getMiningInfo, getCurrencyState, getCurrency } from "../api/api.js";
import { getPbaasConfig } from '../pbaas/pbaasConfig.js';
import { getCurrenciesInfo } from './currenciesInfo.js';
import { checkAllNetworksStatus } from '../pbaas/networkStatus.js';




export async function getAllCurrenciesFromBaskets(coingeckoPriceArray, checkedNetworkStatus) {
    const networkStatus = checkedNetworkStatus ?? await checkAllNetworksStatus(getPbaasConfig());
    const currenciesConfig = getCurrenciesConfig().filter((config) => networkStatus[config.blockchain] === true);
    

    const vrscBasePrice = await getNativeCurrencyBasePrice(coingeckoPriceArray, "Bridge.vETH", 0, currenciesConfig);

    //TODO make dynamic
    // calculate native currency price for each blockchain
    const nativeCurrencyArray = [
        {
            currencyName: "vrsc",
            nativeCurrencyId: "i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV",
            price: vrscBasePrice
        },
        {
            currencyName: "varrr",
            nativeCurrencyId: "iExBJfZYK7KREDpuhj6PzZBzqMAKaFg7d2",
            price: await getNativeCurrencyBasePrice(coingeckoPriceArray, "Bridge.vARRR", vrscBasePrice, currenciesConfig)
        },
        {
            currencyName: "vdex",
            nativeCurrencyId: "iHog9UCTrn95qpUBFCZ7kKz7qWdMA8MQ6N",
            price: await getNativeCurrencyBasePrice(coingeckoPriceArray, "Bridge.vDEX", vrscBasePrice, currenciesConfig)
        },
        {
            currencyName: "chips",
            nativeCurrencyId: "iJ3WZocnjG9ufv7GKUA4LijQno5gTMb7tP",
            price: await getNativeCurrencyBasePrice(coingeckoPriceArray, "Bridge.CHIPS", vrscBasePrice, currenciesConfig)
        },

    ];

    let currencyArray = [];
    let currencyReserve = {};
    let currencyVolume24Hours = {};
    let currencyVolume7Days = {};
    let currencyVolume30Days = {};

    for (let i = 0; i < currenciesConfig.length; i++) {
        let currency = {};
        let nativeCurrencyBasePrice = 0;

        nativeCurrencyArray.map((item) => {
            if (item.nativeCurrencyId === currenciesConfig[i].nativeCurrencyId) {
                nativeCurrencyBasePrice = item.price;

                // console.log("item.price", item.price)
            }
        })

        /* Get latest block */
        const miningInfo = await getMiningInfo(currenciesConfig[i].rpcBaseUrl, currenciesConfig[i].networkId);

        if (miningInfo) {
            const currentBlock = miningInfo.blocks;

            currencyReserve = await getCurrencyReserves(currenciesConfig[i], coingeckoPriceArray, nativeCurrencyBasePrice, vrscBasePrice);
            currencyVolume24Hours = await getCurrencyVolume(currenciesConfig[i], currentBlock - 1440, currentBlock, 60, nativeCurrencyBasePrice);
            currencyVolume7Days = await getCurrencyVolume(currenciesConfig[i], currentBlock - 1440 * 7, currentBlock, 1440, nativeCurrencyBasePrice);
            currencyVolume30Days = await getCurrencyVolume(currenciesConfig[i], currentBlock - 1440 * 30, currentBlock, 1440, nativeCurrencyBasePrice);

            currency.blockchain = currenciesConfig[i].blockchain;
            currency.name = currenciesConfig[i].currencyName;
            currency.type = "Basket"
            currency.currencyReserve = currencyReserve;
            currency.currencyReserveBasketValueUSD = currencyReserve.basketValueAnchorCurrencyUSD;
            currency.currencyVolume24Hours = currencyVolume24Hours;
            currency.currencyVolume7Days = currencyVolume7Days;
            currency.currencyVolume30Days = currencyVolume30Days;
            currencyArray.push(currency);
        }
    }

    return currencyArray;
}

export async function getNativeCurrencyBasePrice(coingeckoPriceArray, baseCurrencyName, vrscBasePrice, currenciesConfig = getCurrenciesConfig()) {
    let currencyConfig = currenciesConfig.find(item => item.currencyName === baseCurrencyName);
    let nativeCurrencyBasketPrice = 0;

    if (currencyConfig && currencyConfig.rpcBaseUrl) {
        let currencyReserves = await getCurrencyReserves(currencyConfig, coingeckoPriceArray, "5", vrscBasePrice);
        nativeCurrencyBasketPrice = currencyReserves.nativeCurrencyBasketPrice;
    }

    return nativeCurrencyBasketPrice;
}

export async function getCurrencyReserves(currencyConfig, coingeckoPriceArray, nativeCurrencyBasePrice, vrscBasePrice) {

    let blockchain = currencyConfig.blockchain;
    let nativeCurrencyId = currencyConfig.nativeCurrencyId;
    let currencyName = currencyConfig.currencyName;
    let currencyId = "";
    let anchorCurrencyId = currencyConfig.anchorCurrencyId;
    let anchorCurrencyName = currencyConfig.anchorCurrencyName;
    let anchorPriceDominance = currencyConfig.anchorPriceDominance;
    let secondaryAnchorCurrencyId = currencyConfig.secondaryAnchorCurrencyId;
    let secondaryAnchorCurrencyName = currencyConfig.secondaryAnchorCurrencyName;
    let secondaryPriceDominance = currencyConfig.secondaryPriceDominance;
    let rpcBaseUrl = currencyConfig.rpcBaseUrl;
    let currencyStartBlock = 0;
    let currencyInPreconversion = false;
    let currencyIcon = currencyConfig.currencyIcon;
    let currencyScale = currencyConfig.currencyScale || [];
    let currencyNote = currencyConfig.note === undefined ? "" : currencyConfig.note;

    const currenciesInfo = getCurrenciesInfo();

    let result = {};

    // Guard against undefined rpcBaseUrl
    if (!rpcBaseUrl) {
        console.warn(`Warning: No RPC URL configured for currency ${currencyName}`);
        return {
            basketCurrencyArray: [],
            nativeCurrencyBasketPrice: 0,
            nativeCurrencyBasePrice: 0,
            nativeCurrencyName: blockchain,
            basketReserveValueNativeCurrency: 0,
            basketReserveValueNativeCurrencyUSD: 0,
            basketValueAnchorCurrencyUSD: 0,
            anchorCurrencyName: anchorCurrencyName,
            currencyName: currencyName,
            currencyId: "",
            currencySupply: 0,
            currencyPriceUSD: 0,
            currencyPriceNative: 0,
            currencyStartBlock: 0,
            currencyInPreconversion: false,
            currencyIcon: currencyIcon,
            currencyNote: currencyNote,
        };
    }

    const miningInfo = await getMiningInfo(rpcBaseUrl, currencyConfig.networkId);

    let getcurrency = null;
    try {
        getcurrency = await getCurrency(rpcBaseUrl, currencyConfig.networkId, currencyName);
    } catch (error) {
        console.error("Error fetching currency:", currencyName, error);
    }

    let basketCurrencyArray = [];


    let nativeCurrencyReserve = 0;
    let nativeCurrencyWeight = 0;
    let nativeCurrencyBasketPrice = 0;

    let anchorReserve = 0;
    let anchorWeight = 0;
    let secondaryAnchorReserve = 0;
    let secondaryAnchorWeight = 0;

    let anchorCurrencyFromCoingeckoPriceArray = coingeckoPriceArray.find(item => item.currencyId === anchorCurrencyId)?.price || 0;
    let secondaryAnchorCurrencyFromCoingeckoPriceArray = coingeckoPriceArray.find(item => item.currencyId === secondaryAnchorCurrencyId)?.price || 0;

    let currencySupply = getcurrency ? getcurrency.bestcurrencystate.supply : 0;

    if (miningInfo && getcurrency) {
        currencyStartBlock = getcurrency.startblock;
        currencyInPreconversion = getcurrency.startblock < miningInfo.blocks ? false : true;

        ///    console.log(currencyInPreconversion, currencyStartBlock, miningInfo.blocks, rpcBaseUrl)

        let currencyIdArray = Object.values(getcurrency.currencies);
        let currencyNames = Object.entries(getcurrency.currencynames);
        currencyId = getcurrency.currencyid;


        //estimate preconversion date
        //  const currencyInfo = await getCurrency(pbaasConfig[i].rpcBaseUrl, pbaasConfig[i].name)
        // estimatedCurrencyLaunchDate = getcurrency.startblock > miningInfo.blocks ? ( getcurrency.startblock-miningInfo.blocks * getPbaasConfig().filter((elm)=>elm.name === blockchain)[0]?. ) : '';


        /* find anchor value*/
        currencyIdArray.forEach((currencyId) => {
            currencyNames.forEach((item) => {

                if (item[0] === currencyId) {
                    getcurrency.bestcurrencystate.reservecurrencies.forEach((reservesCurrency) => {
                        if (reservesCurrency.currencyid === nativeCurrencyId) {
                            nativeCurrencyReserve = reservesCurrency.reserves;
                            nativeCurrencyWeight = reservesCurrency.weight;
                        }
                        if (reservesCurrency.currencyid === anchorCurrencyId) {
                            anchorReserve = reservesCurrency.reserves;
                            anchorWeight = reservesCurrency.weight;
                        }
                        if (reservesCurrency.currencyid === secondaryAnchorCurrencyId) {
                            secondaryAnchorReserve = reservesCurrency.reserves;
                            secondaryAnchorWeight = reservesCurrency.weight;
                        }
                    })
                }
            })
        })

        currencyIdArray.forEach((currencyId) => {
            currencyNames.forEach((item) => {
                let currency = {}

                if (item[0] === currencyId) {
                    getcurrency.bestcurrencystate.reservecurrencies.forEach((reservesCurrency) => {
                        if (reservesCurrency.currencyid === currencyId) {
                            currency.reserves = reservesCurrency.reserves;
                            currency.weight = reservesCurrency.weight * 100;
                            currency.priceinreserve = reservesCurrency.priceinreserve;
                            currency.origin = currencyName;
                            currency.network = blockchain;
                            currency.price = Math.round((anchorReserve * 1 / anchorWeight / 100) / (currency.reserves * 1 / currency.weight) * 100000000) / 100000000;
                            currency.pricePrefix = anchorCurrencyName;
                            currency.priceNativeCurrency = Math.round((nativeCurrencyReserve * 1 / currency.weight) / (currency.reserves * 1 / currency.weight) * 100000000) / 100000000;
                            currency.priceUSD = currency.price;

                            if (anchorPriceDominance === "coingecko") {
                                currency.priceUSD = currency.price * anchorCurrencyFromCoingeckoPriceArray;
                            }

                            if (currencyId === anchorCurrencyId) {
                                currency.price = Math.round((secondaryAnchorReserve * 1 / secondaryAnchorWeight) / (anchorReserve * 1 / anchorWeight) * 100000000) / 100000000;
                                currency.pricePrefix = anchorCurrencyName;

                                if (secondaryAnchorCurrencyId === nativeCurrencyId && secondaryPriceDominance === "native") {
                                    currency.price = currency.price * nativeCurrencyBasePrice;
                                }

                                if (anchorCurrencyId === nativeCurrencyId && secondaryPriceDominance === "native") {

                                    currency.price = nativeCurrencyBasePrice;
                                }
                                currency.priceUSD = currency.price;

                                if (secondaryPriceDominance === "coingecko") {
                                    currency.price = secondaryAnchorCurrencyFromCoingeckoPriceArray * currency.price;
                                    currency.priceUSD = currency.price;

                                    if (currencyScale.length > 0) {
                                        currencyScale.forEach((item) => {
                                            if (item.currencyId === secondaryAnchorCurrencyId) {
                                                currency.priceUSD = currency.priceUSD * item.scale;

                                            }
                                        })
                                    }
                                }
                            }

                            if (currencyId === secondaryAnchorCurrencyId) {
                                currency.price = Math.round((anchorReserve * 1 / anchorWeight / 100) / (currency.reserves * 1 / currency.weight) * 100000000) / 100000000;
                                currency.pricePrefix = secondaryAnchorCurrencyName;

                                if (anchorPriceDominance === "coingecko") {
                                    currency.price = anchorCurrencyFromCoingeckoPriceArray * currency.price;
                                }

                                if (anchorCurrencyId === nativeCurrencyId) {
                                    currency.price = currency.price * nativeCurrencyBasePrice;
                                }

                                currency.priceUSD = currency.price;
                            }


                            if (reservesCurrency.currencyid === nativeCurrencyId) {
                                nativeCurrencyBasketPrice = Math.round((anchorReserve * 1 / anchorWeight) / (nativeCurrencyReserve * 1 / nativeCurrencyWeight) * 100000000) / 100000000;

                                if (anchorPriceDominance === "coingecko") {
                                    nativeCurrencyBasketPrice = nativeCurrencyBasketPrice * anchorCurrencyFromCoingeckoPriceArray;

                                }

                                if (anchorPriceDominance === "native" && secondaryPriceDominance === "native" && nativeCurrencyId !== "i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV" && anchorCurrencyId === "i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV") {
                                    nativeCurrencyBasketPrice = nativeCurrencyBasketPrice * vrscBasePrice;
                                    currency.price = nativeCurrencyBasketPrice;
                                    currency.priceUSD = currency.price;
                                }
                            }

                            currency.reservePriceUSD = currency.priceUSD * currency.reserves;
                            currency.weight = Math.round(reservesCurrency.weight * 100);
                        }


                        if (coingeckoPriceArray.length > 0) {
                            coingeckoPriceArray.forEach((price) => {
                                if (price.currencyId === currencyId) {
                                    currency.coingeckoprice = price.price;// Math.round(price.price * 10000) / 10000;
                                }
                            })
                        }
                    })
                    currency.currencyId = currencyId;
                    currency.currencyName = item[1];
                    let currenciesInfoArray = currenciesInfo.filter(item =>item.currencyName === currency.currencyName);
                    if(currenciesInfoArray.length > 0){
                        currency.currencyAlias = currenciesInfoArray[0].currencyAlias;
                    }
                    basketCurrencyArray.push(currency);
                }
            })
        })
    }
    result.basketCurrencyArray = basketCurrencyArray;
    result.nativeCurrencyBasketPrice = nativeCurrencyBasketPrice;
    result.nativeCurrencyBasePrice = nativeCurrencyBasePrice;
    result.nativeCurrencyName = blockchain;
    result.basketReserveValueNativeCurrency = nativeCurrencyReserve * (1 / nativeCurrencyWeight);
    result.basketReserveValueNativeCurrencyUSD = nativeCurrencyReserve * (1 / nativeCurrencyWeight) * nativeCurrencyBasketPrice;
    result.basketValueAnchorCurrencyUSD = anchorReserve * (1 / anchorWeight) * anchorCurrencyFromCoingeckoPriceArray;

    if (anchorCurrencyId === nativeCurrencyId && anchorPriceDominance === "native") {
        result.basketValueAnchorCurrencyUSD = anchorReserve * (1 / anchorWeight) * nativeCurrencyBasePrice;
    }

    if (anchorPriceDominance === "native" && secondaryPriceDominance === "native" && nativeCurrencyId !== "i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV" && anchorCurrencyId === "i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV") {
        result.basketValueAnchorCurrencyUSD = (nativeCurrencyReserve * (1 / nativeCurrencyWeight) * nativeCurrencyBasePrice);
    }

    result.anchorCurrencyName = anchorCurrencyName;
    result.currencyName = currencyName;
    result.currencyId = currencyId;
    result.currencySupply = currencySupply;
    result.currencyPriceUSD = (nativeCurrencyReserve * (1 / nativeCurrencyWeight) * nativeCurrencyBasePrice) / currencySupply;
    result.currencyPriceNative = (nativeCurrencyReserve * (1 / nativeCurrencyWeight) * nativeCurrencyBasePrice) / currencySupply / nativeCurrencyBasePrice;
    result.currencyStartBlock = currencyStartBlock;
    result.currencyInPreconversion = currencyInPreconversion;
    result.currencyIcon = currencyIcon;
    result.currencyNote = currencyNote;

    return result;
}

export async function getCurrencyVolume(currencyConfig, fromBlock, toBlock, interval, nativeCurrencyBasePrice) {
    let result = {};
    let totalVolume = 0;
    let volumeArray = [];

    let rpcBaseUrl = currencyConfig.rpcBaseUrl;
    let networkId = currencyConfig.networkId;
    let currencyName = currencyConfig.currencyName;
    let converttocurrency = currencyConfig.blockchain;

    const currencyState = await getCurrencyState(rpcBaseUrl, networkId, currencyName, fromBlock, toBlock, interval, converttocurrency);

    if (currencyState && currencyState.length > 0) {
        currencyState.map((item) => {

            if (item.conversiondata) {
                let volume = item.conversiondata.volumethisinterval;
                volumeArray.push({
                    height: item.height,
                    blocktime: item.blocktime,
                    volume: volume * nativeCurrencyBasePrice
                });
            }
            if (item.totalvolume) {
                totalVolume = item.totalvolume;
            }
        })
    }

    result.totalVolume = totalVolume;
    result.totalVolumeUSD = totalVolume * nativeCurrencyBasePrice;
    result.volumeCurrency = converttocurrency;
    result.volumeArray = volumeArray;

    return result;
}