import { writeToCache } from './components/cache/cache.js';
import { getBlockchainData } from './components/data/fetchBlockchainData.js';

/* Main data loop - no user inputs - get data from verus daemon and add to cache (redis) */
console.log("cache server running");

let syncTroubleThreshold = 1000 * 60 * 10;
let syncTimeInterval = 120000;
const refreshWarningDelay = 60 * 60 * 1000;

let pbaasStatusArray = [];
let blockchainOutofsync = false;
let updateInProgress = false;

await fetchAndUpdateData();

setInterval(async () => {
  await fetchAndUpdateData();
}, syncTimeInterval);

async function fetchAndUpdateData() {
  if (updateInProgress) {
    console.warn("Skipping cache refresh because the previous refresh is still running");
    return;
  }
  updateInProgress = true;
  const warningTimer = setTimeout(() => {
    console.warn("Cache refresh has been running for 60 minutes; waiting for it to finish before starting another refresh");
  }, refreshWarningDelay);
  try {
    console.log("get blockchain data: ");
    let getTime = Date.now();
    let fetchedData = await getBlockchainData();
    console.log("saving data to redis", (Date.now() - getTime) / 1000);


    // verusd sync check
    //add data to pbaas array if first time
    if (pbaasStatusArray.length <= 0) {
      if (fetchedData.pbaasList && fetchedData.pbaasList.length > 0) {
        fetchedData.pbaasList.forEach((pbaas) => {
          pbaasStatusArray.push({
            name: pbaas.blockchain,
            currentBlock: pbaas.blockheight,
            syncTroubleTimestamp: 0,
            syncTroubleTimestampActivated: false,
            outofsync: false,
            message: ""
          })
        })
      }
    }


    let pbaasList = fetchedData.pbaasList || [];

    if (pbaasList.length > 0) {

      pbaasList.forEach((pbaas) => {
        let pbaasStatus = pbaasStatusArray.find((item) => item.name === pbaas.blockchain);

        if (pbaasStatus && pbaas.blockchain === pbaasStatus.name) {
          if (pbaasStatus.currentBlock === pbaas.blockheight) {

            if (pbaasStatus.syncTroubleTimestampActivated === true && pbaasStatus.syncTroubleTimestamp + syncTroubleThreshold < Date.now()) {
              pbaasStatus.currentBlock = pbaasStatus.currentBlock;
              pbaasStatus.outofsync = true;
              pbaasStatus.message = pbaasStatus.name + " blockchain data may be out of sync";
            }

            if (pbaasStatus.syncTroubleTimestampActivated === false) {
              pbaasStatus.syncTroubleTimestamp = Date.now();
              pbaasStatus.syncTroubleTimestampActivated = true;
            }

          } else {
            pbaasStatus.currentBlock = pbaas.blockheight;
            pbaasStatus.outofsync = false;
            pbaasStatus.message = "";
            pbaasStatus.syncTroubleTimestampActivated = false;
            pbaasStatus.syncTroubleTimestamp = Date.now();
          }
        }

      })
    }
    
    blockchainOutofsync = false;

    const activePbaasStatuses = pbaasStatusArray.filter((status) =>
      pbaasList.some((pbaas) => pbaas.blockchain === status.name));

    activePbaasStatuses.forEach((pbaas) => {
      if (pbaas.outofsync === true) {
        blockchainOutofsync = true;
      }
    })

    fetchedData.pbaasStatusList = activePbaasStatuses;
    fetchedData.blockchainOutofsync = blockchainOutofsync;

    await writeToCache('cache.json', fetchedData);
  } catch (error) {
    console.error("Error in fetchAndUpdateData; keeping the previous cache:", error);
  } finally {
    clearTimeout(warningTimer);
    updateInProgress = false;
  }
}