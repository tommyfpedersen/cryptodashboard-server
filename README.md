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

# Optional VerusID login

The public dashboard supports the same Verus Mobile QR-code/deep-link flow as Collections. Add `VERUS_LOGIN_SERVER_API` and `VERUS_LOGIN_SERVER_WS` to the dashboard's `.env`, using the API and WebSocket base URLs of your existing Verus login service, then restart the dashboard server. The service must provide `POST /login`, WebSocket `/awaitlogin/:challengeID` approvals containing `JWT`, and authenticated `GET /verify-session` returning a verified `name` and `iaddress`.

Deep links may use a Verus chain-ID scheme (a 34-character identifier starting with `i`) as well as named Verus schemes.

Use HTTPS and `NODE_ENV=production` in production to enable Secure cookies. Login challenges expire after two minutes. Sessions are held in dashboard process memory for at most 24 hours, with an HttpOnly, SameSite=Strict cookie; the upstream token is never stored in browser storage or returned to the browser. Session restoration rechecks the token with the login service, including its expiry/revocation. Logout removes the local dashboard session. Restarting the dashboard logs users out; multiple dashboard instances need sticky routing or a shared session store before deployment.

Login is optional and does not change dashboard access or sync card settings between devices. With login unconfigured, the dashboard still works and clicking login displays a configuration error. The copied `collections/` folder is reference material and is not served or imported by the dashboard.

Click your verified VerusID in the header to open the account overlay and log out. Each time it opens, the overlay fetches the VRSC balance held directly by your verified i-address on the VRSC network, using `API_BASE_URL`. This does not include other wallet addresses or shielded funds. Lookup failures are shown explicitly without preventing logout. The overlay includes placeholders for buying premium and viewing monthly subscription time remaining; purchases and subscription tracking are not implemented yet.

Run login regression tests with `node --test components/auth/*.test.js`.

# Premium tools

The **Premium** menu section follows **Stats**. It is currently a section label only: the **PBaaS Address Balance** card is available to everyone without login or a subscription.

Enter an address or VerusID and press Enter or Search to query every chain configured in `getPbaasConfig()` (currently VRSC, CHIPS, vARRR and vDEX). The card groups non-zero transparent balances by currency ID, showing a total and per-chain breakdown. Currency names are resolved through the RPC API; unknown currencies remain visible by ID if name resolution fails. Titles use the currency's own icon from the existing local currency metadata when available; other currencies remain text-only. Totals use eight-decimal currency units to avoid floating-point addition errors.

Unavailable chains are explicitly listed, and totals become **subtotals** excluding those chains. If all chains fail, the card displays an error rather than an empty balance. Lookups run only on search and do not change the dashboard cache or include shielded funds.

The middle column shows native token amounts, and the right column shows estimated USD values using cached basket and reserve prices matched by currency ID and chain. USD totals sum the unrounded per-chain estimates. A final **Total** row sums available USD values across all currencies without double-counting per-currency totals. Missing or invalid prices display **N/A**; the final total excludes these balances and is enclosed in parentheses. If no prices are available, it shows **($0.00)**, meaning no priced balances, not a zero portfolio value. Token amounts remain available. Unavailable chains are excluded from totals as noted in the warning. Outdated cache prices are flagged below the results.

Run regression tests with `node --test components/verus/currencies/pbaasAddressBalance.test.js components/auth/*.test.js`.

# Notes

1. This project is still in development - missing some error handling
2. Things could be more compact and code could be more reuseably
3. If a network is absent from the cached PBaaS list (for example, because it is offline), address and reward inputs for that network are skipped with a server warning. Check the node and RPC API, then wait for the cache to refresh.

Run the user-input regression tests with `node --test components/verus/pbaas/userInput.test.js`.

The cache attempts a refresh every two minutes; an attempt is skipped if the previous refresh is still running. If a refresh, including the initial fetch, runs for 60 minutes, the cache server logs a warning and continues waiting; it does not cancel the fetch or start another one. Refreshing the dashboard continues to show the last successful cache during updates or failures. Data older than five minutes is shown with a delayed-update warning; check the cache server logs if that warning persists.

For each network's initial activity fetch, the cache server logs progress every 1,440 blocks and at completion. The reported days are the span between fetched block timestamps, not an assumed block rate.

The header shows a compact cache-update summary with warning indicators. Click it to expand or collapse delayed-update warnings, out-of-sync block heights, and offline network details. Clicking anywhere in the expanded status area also collapses it.

Run the cache regression tests with `node --experimental-vm-modules --test components/cache/cache.test.js`.

An RPC response containing `"message": "fetch failed"` is a failed request, even with HTTP 200.

Network health comes from `API_BASE_URL` + `health/all/detailed`, fetched once per API server at the start of each cache update. The dashboard uses each configured network's `status` (`online` or `offline`) from the response's `networks` object. Offline chains are skipped before any chain RPC requests, including native-price, currency, basket, and block requests. Their data is omitted from cards and aggregate statistics; the network-offline warning remains. Healthy chains continue updating. A failed or malformed health check preserves the previous cache.

The API also exposes `/health` (overall status) and `/health/{networkId}` (a specific network), but these summary checks are not used to decide dashboard availability.

An online health status does not guarantee every RPC method succeeds. Individual request failures are logged with the API error message and code, such as `Parse error (code -32700)`; these require investigating that method on the RPC API rather than marking the entire chain offline.

Run RPC and health regression tests with `node --test components/verus/api/api.test.js`.

The Latest Blocks card's total value includes native-coin outputs and block rewards, but excludes the winning stake's returned principal when `validationtype` is `stake`. Verus places that staking transaction last in the block. Normal payments and change outputs remain included; this is not a net-payment volume metric. Latest Transactions still lists the winning stake transaction but shows "Staking" instead of its principal amount. Other transactions from the same address retain their numeric values.
Latest Blocks shows PoS for staking blocks and PoW for mining blocks immediately before the TX count. Block hashes display the first and last four characters. The copy icon copies the full hash and changes to a check mark on success. Clipboard access requires HTTPS or localhost; failures display an alert.

For each online network, the cache prepares up to 46,080 blocks and their confirmed transactions. Initial loading fetches blocks sequentially and can take a long time and substantial memory; the previous successful snapshot remains available until the new one is complete. After the initial fetch, subsequent refreshes reuse blocks linked to the current chain; a cache-server restart fetches the window again. The Onchain Transactions card counts all confirmed transactions, including rewards and staking, in hourly buckets for 24 hours or daily buckets for 7 and 30 days, ending when the network tip was checked. Older cache snapshots use the cache update time instead. It uses cached block timestamps and marks incomplete history when the block window does not reach the start of the selected period; unavailable intervals are not shown as zero. The block limit does not guarantee a particular duration, and block timestamps can be out of order, so coverage is approximate. Latest Blocks and Latest Transactions initially send 10 entries per card to the browser. Show more loads the next 10 from Redis without fetching blocks again; Show less returns to 10. If the last displayed item is no longer in the cache, reload the page to continue. Transaction entries are ordered by descending block height, then reverse transaction order within each block (blocks do not provide individual transaction times). The block time appears only on the first transaction from each block. Values include transparent native-coin outputs and any net inflow into the shielded pool, including change; they are not net transfers. Available input/output addresses are deduplicated and displayed as the first four characters, `...`, and last four characters, with full addresses on hover. Reward senders show "Block reward"; missing or shielded addresses show "Address unavailable". Transaction hashes use the same compact display and copy control as block hashes. Unconfirmed mempool transactions are not included.

Each From/To address also has a copy icon for its full address, with a check mark and "Address copied" feedback on success. Placeholder labels do not have copy buttons. From amounts sum known input values per address, including any change, fees or staking principal; amounts are omitted if an address has missing or ambiguous inputs.
When a transaction has more than three From or To addresses, only the first three in each list are initially shown. "Show N more" expands the remaining addresses, and "Show less" collapses them again.
