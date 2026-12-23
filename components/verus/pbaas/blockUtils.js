import { getBlockData } from "../api/api.js";

const currencyNames = new Map([["i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV", "VRSC"]]);
const activityBlockCache = new Map();
const activityBlockLimit = 60 * 24; // 24 hours worth of blocks assuming 1 block per minute
//const activityBlockLimit = 60 * 6; // 6 hours worth of blocks assuming 1 block per minute
//const activityBlockLimit = 32 * 24 * 60; // 32 days worth of blocks assuming 1 block per minute

/**
 * Get the latest N blocks with transaction summary
 * @param {string} rpcBaseUrl - Base RPC URL
 * @param {string} networkId - Network ID (vrsc, varrr, etc)
 * @param {number} currentBlockHeight - Current block height
 * @param {number} limit - Number of blocks to fetch (default 10)
 * @returns {Promise<Array>} - Array of block summaries
 */
export async function getLatestBlocks(
  rpcBaseUrl,
  networkId,
  currentBlockHeight,
  limit = 10,
) {
  const blocks = await getRecentBlockData(
    rpcBaseUrl,
    networkId,
    currentBlockHeight,
    limit,
  );
  return blocks.map(processBlockData);
}

export async function getLatestBlockActivity(
  rpcBaseUrl,
  networkId,
  currentBlockHeight,
) {
  const cacheKey = JSON.stringify([rpcBaseUrl, networkId]);
  const cachedBlocks = activityBlockCache.get(cacheKey) || new Map();
  const isInitialFetch = cachedBlocks.size === 0;
  const totalBlocks = Math.min(activityBlockLimit, currentBlockHeight + 1);
  let earliestTime = Infinity;
  let latestTime = -Infinity;
  let timedBlocks = 0;
  const blocks = [];
  function logProgress(status) {
    const span =
      timedBlocks >= 2
        ? `${((latestTime - earliestTime) / 86400).toFixed(2)} days`
        : "unavailable";
    console.log(
      `Initial activity fetch ${networkId} ${status}: ${blocks.length}/${totalBlocks} blocks; timestamp span ${span}`,
    );
  }
  if (isInitialFetch) logProgress("started");
  for (
    let height = currentBlockHeight;
    height >= 0 && blocks.length < activityBlockLimit;
    height--
  ) {
    const previousBlock = blocks[blocks.length - 1];
    const cached = cachedBlocks.get(height);
    const expectedHash = previousBlock?.previousblockhash;
    let block;
    if (
      typeof expectedHash === "string" &&
      expectedHash &&
      cached?.hash === expectedHash
    ) {
      block = cached;
    } else {
      block = await getBlockData(rpcBaseUrl, networkId, height);
      if (!block)
        throw new Error(`Block ${height} unavailable for ${networkId}`);
      if (block.height != null && block.height !== height) {
        throw new Error(
          `Unexpected block height ${block.height} for ${networkId}; expected ${height}`,
        );
      }
      if (expectedHash && block.hash && block.hash !== expectedHash) {
        throw new Error(
          `Block chain changed while fetching ${networkId} block ${height}`,
        );
      }
      block = { ...block, height };
    }
    blocks.push(block);
    if (isInitialFetch) {
      if (Number.isFinite(block.time) && block.time > 0) {
        earliestTime = Math.min(earliestTime, block.time);
        latestTime = Math.max(latestTime, block.time);
        timedBlocks++;
      }
      if (blocks.length % 1440 === 0 && blocks.length < totalBlocks) {
        logProgress("in progress");
      }
    }
  }
  const transactions = [];
  const seen = new Set();
  function appendTransactions(block) {
    for (const tx of [...(block.tx || [])].reverse()) {
      if (!tx || typeof tx.txid !== "string" || !Array.isArray(tx.vout)) {
        throw new Error(
          `Transaction details unavailable in ${networkId} block ${block.height}`,
        );
      }
      if (seen.has(tx.txid)) continue;
      seen.add(tx.txid);
      const inputs = tx.vin || [];
      const isReward = inputs.some((input) => input.coinbase != null);
      const fromAddresses = isReward
        ? ["Block reward"]
        : [
            ...new Set(
              inputs.flatMap((input) => {
                const addresses = getInputAddresses(input);
                return addresses?.length ? addresses : ["Address unavailable"];
              }),
            ),
          ];
      const fromAddressValues = new Map();
      const fromAddressValuesUnavailable = new Set();
      if (!isReward) {
        for (const input of inputs) {
          const addresses = getInputAddresses(input);
          const amount = input.value ?? input.prevout?.value;
          if (
            addresses.length !== 1 ||
            typeof amount !== "number" ||
            !Number.isFinite(amount) ||
            amount < 0
          ) {
            addresses.forEach((address) =>
              fromAddressValuesUnavailable.add(address),
            );
            continue;
          }
          const [address] = addresses;
          fromAddressValues.set(
            address,
            (fromAddressValues.get(address) || 0) + amount,
          );
        }
      }
      const toAddresses = [...new Set(tx.vout.flatMap(getOutputAddresses))];
      const toAddressValues = new Map();
      const toAddressCurrencyValues = new Map();
      const toAddressValuesUnavailable = new Set();
      for (const output of tx.vout) {
        const addresses = getOutputAddresses(output);
        if (addresses.length !== 1) {
          addresses.forEach((address) =>
            toAddressValuesUnavailable.add(address),
          );
          continue;
        }
        const [address] = addresses;
        if (output.value > 0) {
          toAddressValues.set(
            address,
            (toAddressValues.get(address) || 0) + output.value,
          );
        }
        const feePoolCurrencyValues =
          output.scriptPubKey?.feepool?.currencyvalues;
        if (
          feePoolCurrencyValues &&
          typeof feePoolCurrencyValues === "object"
        ) {
          const addressCurrencyValues =
            toAddressCurrencyValues.get(address) || new Map();
          for (const [currencyId, amount] of Object.entries(
            feePoolCurrencyValues,
          )) {
            if (
              typeof amount !== "number" ||
              !Number.isFinite(amount) ||
              amount === 0
            )
              continue;
            addressCurrencyValues.set(
              currencyId,
              (addressCurrencyValues.get(currencyId) || 0) + amount,
            );
          }
          if (addressCurrencyValues.size)
            toAddressCurrencyValues.set(address, addressCurrencyValues);
        }
      }
      const isStaking = isWinningStakeTransaction(block, tx);
      const shieldedInflow =
        typeof tx.valueBalance === "number" && Number.isFinite(tx.valueBalance)
          ? Math.max(0, -tx.valueBalance)
          : 0;
      transactions.push({
        block: block.height,
        hash: tx.txid,
        isStaking,
        value: (
          tx.vout.reduce((total, output) => total + (output.value || 0), 0) +
          shieldedInflow
        ).toFixed(8),
        hasShieldedInflow: shieldedInflow > 0,
        time: getRelativeTime(block.time),
        fromAddresses: fromAddresses.length
          ? fromAddresses
          : ["Address unavailable"],
        fromSenders: fromAddresses.map((address) => ({
          address,
          value:
            !fromAddressValuesUnavailable.has(address) &&
            fromAddressValues.has(address)
              ? fromAddressValues.get(address).toFixed(8)
              : null,
        })),
        toAddresses: toAddresses.length ? toAddresses : ["Address unavailable"],
        toRecipients: toAddresses.map((address) => {
          const amount = toAddressValues.get(address);
          const currencyValues = [
            ...(toAddressCurrencyValues.get(address) || []),
          ].map(([currencyId, currencyAmount]) => ({
            value: currencyAmount.toFixed(8),
            currency: currencyNames.get(currencyId) || currencyId,
          }));
          const recipient = {
            address,
            value:
              !isStaking &&
              !toAddressValuesUnavailable.has(address) &&
              amount > 0
                ? amount.toFixed(8)
                : null,
          };
          if (
            !isStaking &&
            !toAddressValuesUnavailable.has(address) &&
            currencyValues.length
          ) {
            recipient.currencyValues = currencyValues;
          }
          return recipient;
        }),
      });
    }
  }
  for (const block of blocks) {
    appendTransactions(block);
  }
  activityBlockCache.set(
    cacheKey,
    new Map(blocks.map((block) => [block.height, block])),
  );
  if (isInitialFetch) logProgress("complete");
  return {
    latestBlocks: blocks.map(processBlockData),
    latestTransactions: transactions,
  };
}

function isWinningStakeTransaction(block, tx) {
  return (
    block.validationtype === "stake" &&
    block.tx.length > 1 &&
    tx === block.tx[block.tx.length - 1]
  );
}

function getInputAddresses(input) {
  if (typeof input.address === "string" && input.address)
    return [input.address];
  if (Array.isArray(input.addresses) && input.addresses.length)
    return input.addresses;
  return getOutputAddresses(input.prevout || {});
}

function getOutputAddresses(output) {
  const scriptPubKey = output.scriptPubKey;
  if (typeof scriptPubKey?.address === "string" && scriptPubKey.address) {
    return [scriptPubKey.address];
  }
  const addresses = Array.isArray(scriptPubKey?.addresses)
    ? scriptPubKey.addresses
    : [];
  if (scriptPubKey?.spendableoutput === true) return addresses.slice(0, 1);
  return addresses;
}

async function getRecentBlockData(
  rpcBaseUrl,
  networkId,
  currentBlockHeight,
  limit,
) {
  const blocks = [];

  // Fetch the most recent N blocks
  for (let i = 0; i < limit; i++) {
    const blockHeight = currentBlockHeight - i;
    if (blockHeight < 0) break;

    const blockData = await getBlockData(rpcBaseUrl, networkId, blockHeight);

    if (blockData) {
      blocks.push({ ...blockData, height: blockData.height ?? blockHeight });
    }
  }

  return blocks;
}

/**
 * Process raw block data into a summary format
 * @param {Object} blockData - Raw block data from API
 * @returns {Object} - Processed block summary
 */
function processBlockData(blockData) {
  const txCount = blockData.tx ? blockData.tx.length : 0;
  const isStakeBlock = blockData.validationtype === "stake";
  let totalValueSent = 0;

  // Include block reward outputs alongside normal transaction outputs.
  if (blockData.tx && blockData.tx.length > 0) {
    for (let i = 0; i < blockData.tx.length; i++) {
      const tx = blockData.tx[i];
      // Verus places the winning stake transaction last; its value is returned principal.
      if (isWinningStakeTransaction(blockData, tx)) continue;
      if (tx.vout) {
        tx.vout.forEach((output) => {
          totalValueSent += output.value || 0;
        });
      }
    }
  }

  const rewardType = isStakeBlock ? "Staked" : "Mined";

  // Calculate time ago
  const blockTime = blockData.time || Math.floor(Date.now() / 1000);
  const timeAgo = getRelativeTime(blockTime);

  return {
    height: blockData.height,
    txCount: txCount,
    totalValueSent: totalValueSent.toFixed(8),
    rewardType: rewardType,
    time: timeAgo,
    timestamp: blockTime,
    hash: blockData.hash,
    difficulty: blockData.difficulty || 0,
    size: blockData.size || 0,
    miner: blockData.miner || "Unknown",
  };
}

/**
 * Convert timestamp to relative time string
 * @param {number} timestamp - Unix timestamp
 * @returns {string} - Relative time (e.g., "5 mins ago", "2 hours ago")
 */
export function getRelativeTime(timestamp) {
  const now = Math.floor(Date.now() / 1000);
  const diff = now - timestamp;

  if (diff < 60) {
    return `${diff} sec ago`;
  } else if (diff < 3600) {
    const mins = Math.floor(diff / 60);
    return `${mins} min${mins > 1 ? "s" : ""} ago`;
  } else if (diff < 86400) {
    const hours = Math.floor(diff / 3600);
    return `${hours} hour${hours > 1 ? "s" : ""} ago`;
  } else {
    const days = Math.floor(diff / 86400);
    return `${days} day${days > 1 ? "s" : ""} ago`;
  }
}
