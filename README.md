# cryptodashboard-server

Free to use cryptodashboard build to show stats from the Verus Protocol.

Useful for Javascript developers and can be used as a monitor for your PBaaS or currencies on the Verus Protocol.

# Requirements

1. A running Verus Node
2. A running Redis server
3. One running instance of https://github.com/tommyfpedersen/verus-rpc-node-api

# Setup

1. Run NPM install
2. Make sure you have endpoints up and running e.g. http://localhost:9009/vrsc/mining/getmininginfo and http://localhost:9009/vdex/mining/getmininginfo
3. Create .env file with the following
   API_BASE_URL=http://192.168.32.10:9009/
4. Prepare coinsupply - call e.g. http://localhost:9009/vrsc/blockchain/coinsupply/3262063 <- change the blocknumber to the latest - this can take up to an hour and you may call the endpoint a couple of times because it times out. When getting a result go on to the next step.
5. Run node cacheserver.js - this will refresh data from Verus RPC every 2 minutes and save the results in Redis.
6. Run node index.js - this will run the cryptodashboard and call the Redis server. If user inputs as address balance is used the index.js also calls additional endpoints to get the latest values.
7. Open your browser and go to the page http://localhost:3000/ and you will see the cryptodashboard.

# Notes

1. This project is still in development - missing some error handling
2. Things could be more compact and code could be more reuseably
3. If a network is absent from the cached PBaaS list (for example, because it is offline), address and reward inputs for that network are skipped with a server warning. Check the node and RPC API, then wait for the cache to refresh.

Run the user-input regression tests with `node --test components/verus/pbaas/userInput.test.js`.

The cache attempts a refresh every two minutes; an attempt is skipped if the previous refresh is still running. Refreshing the dashboard continues to show the last successful cache during updates or failures. Data older than five minutes is shown with a delayed-update warning; check the cache server logs if that warning persists.

Run the cache regression tests with `node --experimental-vm-modules --test components/cache/cache.test.js`.

An RPC response containing `"message": "fetch failed"` is a failed request, even with HTTP 200.

Network health comes from `API_BASE_URL` + `health/all/detailed`, fetched once per API server at the start of each cache update. The dashboard uses each configured network's `status` (`online` or `offline`) from the response's `networks` object. Offline chains are skipped before any chain RPC requests, including native-price, currency, basket, and block requests. Their data is omitted from cards and aggregate statistics; the network-offline warning remains. Healthy chains continue updating. A failed or malformed health check preserves the previous cache.

The API also exposes `/health` (overall status) and `/health/{networkId}` (a specific network), but these summary checks are not used to decide dashboard availability.

An online health status does not guarantee every RPC method succeeds. Individual request failures are logged with the API error message and code, such as `Parse error (code -32700)`; these require investigating that method on the RPC API rather than marking the entire chain offline.

Run RPC and health regression tests with `node --test components/verus/api/api.test.js`.

The Latest Blocks card's total value includes native-coin outputs and block rewards, but excludes the winning stake's returned principal when `validationtype` is `stake`. Verus places that staking transaction last in the block. Normal payments and change outputs remain included; this is not a net-payment volume metric. Latest Transactions still lists the winning stake transaction but shows "Staking" instead of its principal amount. Other transactions from the same address retain their numeric values.
Latest Blocks shows PoS for staking blocks and PoW for mining blocks immediately before the TX count. Block hashes display the first and last four characters. The copy icon copies the full hash and changes to a check mark on success. Clipboard access requires HTTPS or localhost; failures display an alert.

For each online network, the cache prepares the latest 300 blocks and their confirmed transactions. After the initial fetch, subsequent refreshes reuse blocks linked to the current chain; a cache-server restart fetches the window again. Latest Blocks and Latest Transactions initially send 10 entries per card to the browser. Show more loads the next 10 from Redis without fetching blocks again; Show less returns to 10. If the last displayed item is no longer in the cache, reload the page to continue. Transaction entries are ordered by descending block height, then reverse transaction order within each block (blocks do not provide individual transaction times). The block time appears only on the first transaction from each block. Values include transparent native-coin outputs and any net inflow into the shielded pool, including change; they are not net transfers. Available input/output addresses are deduplicated and displayed as the first four characters, `...`, and last four characters, with full addresses on hover. Reward senders show "Block reward"; missing or shielded addresses show "Address unavailable". Transaction hashes use the same compact display and copy control as block hashes. Unconfirmed mempool transactions are not included.

Each From/To address also has a copy icon for its full address, with a check mark and "Address copied" feedback on success. Placeholder labels do not have copy buttons. From amounts sum known input values per address, including any change, fees or staking principal; amounts are omitted if an address has missing or ambiguous inputs.
When a transaction has more than three From or To addresses, only the first three in each list are initially shown. "Show N more" expands the remaining addresses, and "Show less" collapses them again.
