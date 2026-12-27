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

Click your verified VerusID in the header to open the account overlay and log out. Each time it opens, the overlay fetches the VRSC balance held directly by your verified i-address on the VRSC network, using `API_BASE_URL`. This does not include other wallet addresses or shielded funds. An unused address can return `{ balance: 0, received: 0 }` without `currencybalance`; this valid empty response displays **0 VRSC**. Malformed responses and lookup failures are still shown explicitly without preventing logout.

The account overlay shows premium status, remaining days/hours/minutes, and **Subscription history** with paid amounts, period dates and status. **Buy premium** appears only when checkout is enabled, no purchased subscription time remains, and there is no resumable pending checkout. Paused or scheduled subscriptions still suppress buying: use **Refresh status** instead. Pending payments/checkouts can be reopened directly from the account after re-login, without copying an order ID or creating another invoice.

Preview, wallet scan tests and saved-preview controls have been removed from the normal account UI. The legacy preview/test backend endpoints and records described below remain available for diagnostics; they never activate premium.

The legacy premium-preview endpoint requests a signed invoice for **$0.10 / 2 days**, converting to VRSC with a fresh cached native price and rounding up to eight decimals. Configure `INVOICE_SERVICE_TOKEN` in the dashboard's private environment to match the login server. The login service's configured VRSC amount limits still apply. Previews are reused within a session for two minutes. Ordinary previews return only a safe summary, never a payable QR/link or service token. Payable checkout is a separate, disabled-by-default feature described below.

Run login regression tests with `node --test components/auth/*.test.js`.

Preview orders are stored server-side in Redis under `premium:orders:<orderId>` without an automatic expiry. Each record contains the verified VerusID, exact VRSC units, price snapshot and signed invoice; creation is atomic and cannot overwrite an existing order. A preview is returned only after storage succeeds. `GET /auth/premium-orders/:orderId` returns a safe summary only to the order's authenticated owner, including after re-login or a dashboard restart. Payable payloads remain private.

These records survive dashboard restarts, but disk durability depends on Redis persistence. Configure and back up Redis AOF/RDB before treating orders as durable payment records; do not flush the Redis database to refresh dashboard cache. Preview records currently require deliberate retention/cleanup.

Payment matching on preview orders remains explicitly `unavailable`: for default v3 invoices the service's `orderId` is response metadata, not an on-chain reference embedded in the invoice. Amount, recipient and time alone cannot safely attribute a payment. Preview orders never activate premium; their explicit test reservations cannot be imported into payable orders.

After deploying the updated login server, set `INVOICE_TAGGED_PREVIEWS=true` in the dashboard environment and restart it to request tagged v4 preview invoices. The default remains v3 so existing deployments keep working. Tagged previews require a v4 response with a payment tag, which is saved with the private invoice; no payment payload is exposed. Existing previews may be reused for two minutes. The login server embeds and verifies the tag in the signed invoice, but actual wallet/on-chain tag preservation and payment verification still need to be tested. `paymentMatching` remains `unavailable` until those checks and the scanner are implemented.

After a tagged preview, **Scan wallet test (do not pay)** explicitly requests a QR for that preview via `POST /auth/premium-orders/:orderId/wallet-test`. Only the authenticated owner can request it, only with tagged previews enabled and an order no more than two minutes old. Ordinary previews and order summaries still contain no payable payload. This opt-in test QR is a real invoice: scan it in Verus Mobile, inspect the amount and recipient, then cancel without sending. A wallet accepting the invoice does not prove on-chain tag preservation. Test orders never activate premium. Closing the account dialog or generating another preview clears the QR and cancels pending test requests.

The wallet-test QR encodes the SDK's **wallet deep link**, not its raw `qrString`. Verus Mobile's scanner routes the invoice URI to its invoice handler; raw invoice bytes may fall through to older payment parsers and produce “invalid parameters”. The link must have the expected chain-ID scheme and invoice callback path. Wallet-version compatibility still needs manual verification; changing QR encoding does not establish tagged-payment support.

Verus Mobile **1.1.0** can display the tagged invoice but its pinned transaction builder rejects tagged payments with `VDXF tags not fully implemented`. The [v1.1.1 GitHub release](https://github.com/VerusCoin/Verus-Mobile/releases/tag/v1.1.1) uses a newer builder with tagged-output support, but a GitHub release does not establish Play Store availability. If the Play Store only offers 1.1.0, leave tagged checkout disabled while waiting for a compatible store release. Viewing the tag alone is not proof of an on-chain payment. Do not remove the invoice tag or fall back to amount/time attribution to bypass this wallet limitation. Checkout remains disabled until a real tagged transaction and the verification flow have been validated.

After a tagged preview, **Check transaction (read-only)** accepts a transaction hash. The authenticated dashboard endpoint `POST /auth/premium-orders/:orderId/verify-transaction` uses the owner's stored invoice and privately calls the updated login server's verifier. Deploy the login-server update before restarting the dashboard. No additional environment variables are required.

If the login server's SDK JSON-RPC endpoint lacks block methods, configure its optional `INVOICE_BLOCKCHAIN_API_BASE_URL` with the dashboard's `API_BASE_URL` so it can read and validate blocks through the existing REST API. This setting belongs on the login server, not the dashboard. Without it, a missing block method is an explicit verification error, not a successful confirmation.

The verifier checks the signed mainnet invoice, raw transaction hash, one native VRSC identity output with the exact amount and tag, the containing block's active-chain membership, signature/expiry heights, and confirmations calculated from a sampled chain tip. Unconfirmed, missing, unmatched, ambiguous, orphaned, premature and expired results remain distinct. If the tip changes while checking or RPC data is malformed/unavailable, verification fails explicitly. Only direct native identity outputs are supported; conversions, cross-chain transfers and split/overpayments are not matched. The result is a point-in-time observation, not a payment claim or subscription: no orders are modified, no transactions are broadcast, and premium remains inactive. A future scanner must repeat checks, handle reorgs and atomically claim outputs before activation.

**Record confirmed payment test** is a separate, explicit storage action via `POST /auth/premium-orders/:orderId/track-transaction` with only `{txid}`. It freshly verifies the owner's stored invoice and accepts only `matched_confirmed` with one exact output and valid block evidence. Redis atomically stores the first confirmed observation under `premium:payments:observations:<orderId>` and reserves `premium:payments:outputs:<currencyId>:<txid>:<outputIndex>` for that order. Concurrent retries are idempotent; another order cannot reserve the same output, and an order cannot replace its recorded payment. Storage failures remain errors, never successful saves.

`GET /auth/premium-orders/:orderId/payment-observation` returns the saved snapshot only to the authenticated owner, including after re-login or dashboard restart, along with the latest background check and whether automatic rechecks are enabled. These keys have no TTL; durable recovery after a Redis restart requires Redis persistence and backups. Records and reservations contain preview/test observations only, not credited payments or subscriptions; existing preview orders remain unchanged. Confirmations in the original observation are the count **when first recorded**, not a live status. There is no payment-discovery scanner, broadcasting or premium activation. Cancelling a browser request does not undo a save that already reached Redis; retrying is safe. Future activation must explicitly distinguish preview tests, reverify the current chain and handle output reservations and reorgs before granting access. The read-only check continues to make no Redis writes.

The account displays the preview order ID. Keep it with the transaction hash; after re-login, **Load saved preview** restores the same owner-bound invoice summary and any saved observation without generating another invoice. Existing payments must be checked against their original order, not a newly generated preview. Loading an older order does not extend its wallet scan window or signed invoice expiry.

### Automatic checks of recorded payments

Set `PREMIUM_PAYMENT_RECHECKS_ENABLED=true` **on the dashboard** and restart it to enable background rechecks. It is disabled by default; no login-server changes or new payments are needed. The worker waits for Redis to become ready before its first startup check, then starts another pass 60 seconds after the previous pass finishes. If Redis is still connecting, the server logs that rechecks are waiting; closing the server cancels that pending start. Storage-unavailable cycle errors report the safe storage reason instead of just `Error`, without exposing invoices or service tokens. Requests are sequential and each verifier request has a 120-second timeout. Fresh checks are skipped for 60 seconds, including across dashboard replicas. Redis scanning discovers existing observation keys, so previously recorded payments need no migration or re-recording.

A shared 180-second Redis lease prevents overlapping passes; it is renewed before each observation, and every write checks lease ownership atomically. A worker that loses its lease cannot overwrite a newer worker's result or release its lease. Stopping the worker aborts its pending HTTP request. Lease expiry permits recovery after a process crash.

Each recheck uses the original stored invoice, transaction hash and reserved output. It saves only a latest point-in-time check under `premium:payments:checks:<orderId>`, leaving the original observation, preview order and output reservation untouched. Orphaned, missing, unconfirmed, ambiguous, unmatched, premature and expired results remain distinct. Reconfirmation can restore `matched_confirmed`; a different containing block is flagged relative to the original recording. RPC errors or invalid output/block evidence produce `verification_error` with **unknown**, not zero or cached-success, confirmations. Reservations are not released during reorgs, so an output cannot become available for another order.

Use **Load saved preview** to refresh the last check's timestamp, status and confirmations; the browser does not poll automatically. When rechecks are disabled, the UI says so, and any earlier check remains a timestamped snapshot. Preview monitoring is not finality, a complete audit history or entitlement management; preview payments remain inactive even after successful rechecks.

### Feature-flagged payable checkout and premium activation

Payable checkout is **off by default**. To enable it, configure both settings on the dashboard and restart:

```env
PREMIUM_PAYMENT_RECHECKS_ENABLED=true
PREMIUM_CHECKOUT_ENABLED=true
```

No additional signing credentials are needed. Use a wallet with tagged-v4 payment support (Verus Mobile 1.1.0 cannot construct these payments). Do not enable checkout until the existing signer, fixed recipient, fresh prices, Redis persistence/backups and verifier are working. Disabling either flag disables payable routes, reported premium access and the premium PBaaS Address Balance tool. Other existing dashboard tools remain public.

After login, **Buy premium** creates a new `paid-<32 hex>` order for **$9.00 / 30 days**. The authenticated `POST /auth/premium-checkout` accepts only a client-generated `{requestId}`; the server persists a frozen quote before requesting a signed v4 invoice. Redis `premium:paid-orders:<orderId>` then preserves the complete invoice before any browser can retrieve it. Concurrent requests cannot reprice an order or overwrite the winning invoice, and a retry or restart returns the same stored order to its owner. New purchases are rejected while purchased subscription time remains or a resumable checkout is pending; existing-order retries remain available. Unissued quotes older than the five-minute price window expire explicitly; the next create action uses a new order ID, since no payable invoice was ever exposed. Private signing-service idempotency remains in-memory, but an already published dashboard invoice is never regenerated. Resume an unfinished checkout from the account rather than paying another invoice.

After login or restoring a signed-in session on page load, **Your account** opens automatically when checkout is enabled and the account has no unexpired subscription. Active, paused and scheduled subscription periods do not trigger this purchase prompt, and a failed subscription lookup never implies that another purchase is needed. Opening **Your account** requests an owner-authenticated `GET /auth/premium-quote` and displays the estimated VRSC cost of **$9.00 for 30 days** without creating an invoice. The amount is fixed only when a checkout is created; existing orders retain their original amounts.

Before preparing a replacement checkout or issuing an unissued invoice, the server checks every older pending invoice belonging to that account. A discovered payment is reserved against its original order and blocks another invoice; an ambiguous match, a still-valid invoice, or any unavailable/invalid discovery also blocks replacement. A replacement is allowed only after all older issued invoices are confirmed expired with no matching payment. The two-minute QR display limit alone never authorizes another payment. An owner-specific Redis lease serializes checkout requests across replicas, and quote/invoice writes reject a lost lease or a payment recorded against an older order during the check. QR retrieval also rejects an unexpired subscription or a payment already recorded against another checkout. Existing published invoices remain immutable and their order summaries can still be retrieved by their owner.

**Buy premium** displays the owner's real wallet deep link and QR immediately via `POST /auth/premium-paid-orders/:orderId/invoice`. QR display is limited to an unsubmitted order with an invoice issued within two minutes; the signed invoice's block expiry still applies. Pay only once. While the account dialog is visible, the browser checks the selected payment and refreshes subscription status every ten seconds. It stops when the dialog closes or the payment appears in history, and pauses requests while the page is hidden.

Owner-authenticated `POST /auth/premium-paid-orders/:orderId/check-payment` uses the stored invoice, never a client-supplied invoice or transaction. The private login/payment server's authenticated `POST /invoices/find-payment` verifies the invoice signature and searches its unique payment-tag index through `getaddresstxids` and `getaddressmempool`. Confirmed discovery is bounded by the signed invoice's height range (at most 30 blocks); at most 20 distinct candidate transactions are checked. Candidates still require the exact signed tag, recipient, native amount and canonical block evidence. Missing payments remain pending; multiple matches are ambiguous and never automatically selected. RPC failures are explicit errors, not payment success.

The manual transaction-hash option stays hidden during normal checkout and after payment is detected. It appears only when automatic discovery fails, finds multiple matching payments, or reaches invoice expiry without finding a payment. In those cases, expand **Submit transaction hash manually if detection is delayed** if you already paid; do not pay again. `POST /auth/premium-paid-orders/:orderId/submit-payment` accepts only `{txid}`, freshly verifies the stored invoice and reserves one exact native output for this order. An unconfirmed exact match can be recorded, but cannot activate access. Unknown, unmatched, ambiguous, orphaned, premature or expired payments cannot be submitted as valid purchases.

Older unfinished checkouts have a **Remove checkout** button. The owner-authenticated `POST /auth/premium-paid-orders/:orderId/remove` checks the original signed invoice and permits removal only when it is expired with no matching payment; unissued quotes must be older than five minutes. A found payment is reserved on the original order instead of removing it. Active invoices, known payments, ambiguous discovery, service failures, and subscription-history entries cannot be removed. Removal shares the checkout issuance lease and atomically rejects a concurrently recorded payment. It hides the order from the account without deleting its invoice or payment record. Replacement-payment checks still include removed orders, and a subsequently discovered payment restores the order to the account. Removed orders cannot issue or display another payment invoice.

Deploy/restart **both the dashboard and the login/payment server** for automatic discovery. The login server's configured mainnet RPC must support tag-indexed address history and mempool reads. The existing leased background worker remains responsible for six-confirmation activation and reorg monitoring; recording a discovered candidate does not itself grant premium. Its normal 60-second cycle means activation can appear up to one worker cycle after the sixth confirmation.

The existing leased background worker also monitors submitted payable orders. A fresh canonical `matched_confirmed` result with **at least 6 confirmations** atomically creates one 30-day grant for a new $9.00 order in `premium:paid-grants:<SHA256(owner)>`. The same order/output cannot grant time twice. New purchases start at `max(activation time, the latest previously scheduled grant end)`. Grants retain fixed start/end times when suspended or restored; reorg recovery never adds bonus time. Output reservations use the same namespace as preview tests and are never released automatically, so test outputs cannot be credited or reused.

`GET /auth/premium-account` reports access using the owner's grant intervals and current checks. The affected interval confers access only with a canonical match, six confirmations and a successful check no older than **180 seconds** (future timestamps are invalid). Reorgs, insufficient confirmations, explicit verification errors and stale checks suspend affected access. Fresh valid checks restore the original interval if it has not expired; unrelated valid intervals remain usable. The displayed expiry includes only contiguous currently eligible intervals. Redis/configuration failures are errors, not active-premium fallbacks. No subscription is automatically renewed or charged, and no transaction is broadcast by the dashboard.

The account automatically resumes a current pending checkout or payment using its owner-bound paid summary and original invoice. Pending-checkout buttons remain available for older orders. Opening the account or using **Refresh status** updates access, remaining time and history; an open pending checkout also refreshes these automatically. History contains only granted paid subscriptions, newest period first; unpaid invoices and preview/test payments are excluded. Pending orders are discovered from retained paid records, including orders created before this UI cleanup. API access is always calculated from current stored evidence.

Previously created **$0.10 / 2-day** paid orders remain recoverable and retain their frozen price and duration. Existing grants are never resized, and history supports both plans. New orders cost **$9.00 for 30 days**, not an automatically recurring charge. Restart the dashboard server after deploying this plan change.

# Premium feature card

The **Premium** card follows **News** in the default card order. It lists **Sorting Cards**, **Create Boards** and **PBaaS Address Balance**, and displays **$9.00 USD / month**, explicitly defined as 30 days per payment. Its feature list uses premium stars instead of ordinary bullets. The information card is visible without a subscription and supports normal hiding and premium ordering/boards. The star icon appears to the left of the sidebar's **Premium group heading**, above PBaaS Address Balance; card visibility toggles remain on the right.

# Dashboard boards

Additional boards and card ordering require a verified login and **active premium**. Without access, the default board tab and **+** remain visible with normal card order and visibility. Clicking **+** opens Login / Your account instead of creating a board; renaming and deletion are unavailable. Normal sidebar visibility controls and dark mode remain available. Saved premium boards, their selected tab and their layouts are left untouched and return when access is restored, including after refresh.

With premium, tabs above the cards keep separate layouts. The first tab is **board** and imports your existing card visibility and order. Use **+** to create an empty board, then select cards from the side menu. Use the pencil icon to rename a tab; arrow keys and Home/End navigate focused tabs.

Use the cross beside a board's pencil icon to delete it after confirmation. The first board cannot be deleted, even after renaming it. Deleting the selected board returns to the first board; deleting another board leaves your current layout unchanged. Deletion removes only that board's saved layout, not the cards or other boards. If saving fails, the board is kept and an error is shown.

Board names, the selected board, card visibility and card order are saved in this browser's local storage (`dashboardBoards`) and restored after refresh. With premium, sidebar ON/OFF and card hide buttons affect only the selected board. New cards start hidden on an empty-created board unless you use ON to show all. Dark mode remains global. Existing card nodes and sidebar currency/network groups are preserved. Storage errors are shown explicitly; clearing dashboard settings also clears all boards.

# Card order

With active premium, use the six-dot handle at the top of a card to drag it anywhere in the dashboard, including across currency/network groups. Drag near the top or bottom of the viewport to scroll. Only the handle starts a drag, so card links, inputs, charts and hide buttons keep working. Losing access hides the handles, cancels pending drags and board dialogs, and restores the normal dashboard without erasing saved premium layouts.

With the handle focused, arrow keys move the card earlier/later, and Home/End move it first/last among visible cards. Escape or switching boards cancels dragging. The order is saved for the selected board and restored after refresh. Temporarily absent cards retain their saved positions; new cards follow the saved cards. Sidebar groups retain their original currency/network membership. Storage failures are reported rather than claiming the order was saved.

# Premium tools

The **Premium** menu section follows **Stats**. **PBaaS Address Balance** requires a verified login and active premium subscription. Without access, the card keeps its title and shows a locked message with **Login / Your account**, while its search form and results remain hidden.

The dashboard's `GET /pbaas-address-balance?address=...` is protected by the login router's shared premium middleware, not just a browser check. Every request re-verifies the session and uses the existing six-confirmation, canonical-chain and 180-second freshness rules before any balance RPC is made. Logged-out/revoked sessions receive 401, inactive/expired/suspended subscriptions 403, and verification/storage/configuration failures 503; none returns balance results.

Boards, ordering and the balance card share one owner-authenticated `GET /auth/premium-access` watcher for lightweight capability checks. Login/logout and account refresh update it; while unlocked, it checks at most 60 seconds later or at the subscription expiry, whichever comes first. Checks time out after ten seconds or at the known expiry, whichever comes first, and late responses cannot unlock features. Losing access clears displayed balance results and cancels pending searches; logout also clears the searched address. A balance lookup remains server-authorized even if a user modifies the page; layouts are browser-local customization, not protected blockchain data. These checks do not create invoices, submit payments or automatically renew subscriptions. Public blockchain balances remain independently available from upstream services.

Enter an address or VerusID and press Enter or Search to query every chain configured in `getPbaasConfig()` (currently VRSC, CHIPS, vARRR and vDEX). The card groups non-zero transparent balances by currency ID, showing a total and per-chain breakdown. Currency names are resolved through the RPC API; unknown currencies remain visible by ID if name resolution fails. Titles use the currency's own icon from the existing local currency metadata when available; other currencies remain text-only. Totals use eight-decimal currency units to avoid floating-point addition errors.

Balance requests and currency-name lookups each have a **30-second timeout**. Chain balance requests run in parallel, while currency names are resolved in batches of four, so this is not an overall search deadline. The account's VRSC balance uses the same 30-second balance lookup timeout. Login verification and premium-access check timeouts are unchanged.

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
