
//import fs from 'fs/promises';
import client from '../../redisClient.js';

export async function writeToCache(fileName, dataObject) {
  const fetchingError = await client.get("fetchingerror");
  if (fetchingError === "true" || fetchingError === true || dataObject.error) {
    throw new Error(dataObject.error || "Blockchain data fetch failed; keeping the previous cache.");
  }

  await client.multi()
    .set("data", JSON.stringify(dataObject))
    .set("timestamp", String(Date.now()))
    .set("cacheready", "true")
    .exec();
}

export async function readFromCache(fileName) {
  try {
    const [result, cachetimestamp] = await client.mGet(["data", "timestamp"]);
    
    if (!result || !cachetimestamp) {
      console.warn("Cache data not ready yet");
      return {
        pbaasList: [],
        networkStatus: {},
        outofsync: true,
        cachetimestamp: "N/A",
        timeAgo: "Not cached yet"
      };
    }

    let resultParsed = JSON.parse(result);

    resultParsed.outofsync = Date.now() > (Number(cachetimestamp) + (5*60000)) ? true : false;
    resultParsed.cachetimestamp = new Date(Number(cachetimestamp)).toLocaleString();
    resultParsed.cacheTimestampMs = Number(cachetimestamp);

    // Calculate the time difference
    let now = Date.now();
    let cacheTime = Number(cachetimestamp);
    let timeDifference = now - cacheTime;
    // Convert the time difference to a human-readable format
    let timeAgo = formatTimeDifference(timeDifference);

    resultParsed.timeAgo = timeAgo;

    return resultParsed;
  } catch (error) {
    console.error("Error reading from cache:", error);
    return {
      pbaasList: [],
      networkStatus: {},
      outofsync: true,
      cachetimestamp: "Error",
      timeAgo: "Cache read error",
      error: error.message
    };
  }
}

export async function isCacheReady() {
  const [data, timestamp] = await client.mGet(["data", "timestamp"]);
  return Boolean(data && timestamp && Number.isFinite(Number(timestamp)) && Number(timestamp) > 0);
}

function formatTimeDifference(ms) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    return `${days} day${days > 1 ? 's' : ''} ago`;
  } else if (hours > 0) {
    return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  } else if (minutes > 0) {
    return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  } else {
    return `${seconds} second${seconds > 1 ? 's' : ''} ago`;
  }
}