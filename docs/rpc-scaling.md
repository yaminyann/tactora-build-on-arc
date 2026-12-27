# RPC rate limits: what happens and the plan to scale past them

## What happened

The public Arc endpoints answer `Request exceeds defined limit` (JSON-RPC code -32005) when too many requests come from one address. It showed up on Arc Testnet when the keeper, the indexer, the API and a test run all used `https://rpc.testnet.arc.io` from one machine: keeper ticks failed ("keeper ticks are failing: Request exceeds defined limit"), test scenarios timed out, and orders that were ready waited. Arc's documentation states no rate limit, so the number is unknown; what is known is that one endpoint refused at this load.

## Where the traffic comes from

| Source | Calls | Whose address the endpoint sees |
|---|---|---|
| Browser (each visitor) | multicall batches for balances, orders, oracle prices, a few every few seconds per open tab | the visitor's own address |
| Keeper (one per network) | each tick: order and DCA counters, one multicall for the open set, one for oracle prices, gas price when it acts, plus a WebSocket for new orders | the server |
| Indexer (one per network) | block number and a log range every interval | the server |
| API | health, platform statistics, the fee wallet balance, quote gateway (the aggregator's HTTP, not RPC) | the server |
| Test scripts | many calls in bursts | the developer's machine |

The visitors scale by themselves (each has an address); the server side is what concentrates on one address, so that is what needs the work.

## Phase 0: in the code (this change)

- **RPC pool** (`server/rpc-pool.ts`): with several URLs in `RPC_URL_Arc`, a refused request (rate limit, a node a block behind, HTTP 429 or 5xx, a refused or used-up API key with HTTP 401, 402 or 403, a timeout) goes to the next endpoint and the refused one rests for 5 s, doubling up to 2 minutes. A provider's plan limit (for example a log range the plan does not allow) skips that endpoint for that method for ten minutes. A node that has pruned the history asked for ("pruned history unavailable"; on mainnet Blockdaemon keeps only the newest blocks, seen 2026-12-28) is passed over only for log reads that old and keeps serving newer ones. A revert or bad request is thrown as it is.
- **Primary** (`RPC_PRIMARY_URL_Arc`, optional): one paid endpoint that every process tries first and returns to once it has rested, with the list as its fallback. Without it, being first in the list is not enough to be primary (see the next point).
- **Sticky and spread**: one endpoint serves a process until it fails (so a keeper does not read one block from one provider and the next from a provider that is behind), and each role starts at a different endpoint (keeper, indexer and API are different starting points), so they do not all queue on the first URL.
- **Market tape** (`server/market/tape.ts`, in the api process): the one heavy reader (a week of swap logs at start, then the newest blocks every 3 s). Its pool rotates over the endpoints instead of staying on one, so no single public endpoint takes all of it.
- **Fewer keeper reads**: the fee parameters and the keeper balance are reused for 30 s (`KEEPER_PARAMS_TTL_MS`, `KEEPER_BALANCE_TTL_MS`) instead of being read every tick.
- **Indexer interval 10 s** (was 5 s): history lags a little more, orders themselves are read from the chain by the browser and the keeper.
- **Browser**: reads go to the API's read-only proxy first (below) and, if it is down or refuses, to the providers directly; with several URLs in `VITE_RPC_URL_*` each visitor starts at a random one.
- **Fewer upstream calls inside the pool**: identical reads in flight at the same moment are merged into one, the block number, gas price and chain id are reused for a fraction of a second, and a signed transaction that reached a second endpoint after a timeout is reported as sent ("already known") instead of failing.
- **Visibility**: `/metrics` (operator) has `rpc`: per endpoint requests sent and times it refused. A rising `limited` means add endpoints or a paid key.

## Phase 1: configuration, free, do now

Arc lists these public endpoints (no key; all four answered `eth_chainId` correctly when checked). Set them in Coolify:

```
RPC_URL_Arc=https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io
VITE_RPC_URL_ARC=(the same list as RPC_URL_Arc)
KEEPER_WS_URL_ARC=wss://rpc.mainnet.arc.io
```

`RPC_URL_*` is read by `api` and the workers (restart them); `VITE_RPC_URL_*` by `web` (restart). Known behaviour of the primary endpoint (from Arc's docs): `eth_getLogs` ranges above 10,000 blocks are refused (-32012; the indexer already halves its range when refused), and pinning `toBlock` to a value from `eth_blockNumber` can hit a backend that is a block behind (-32014; the pool treats that as retry).

Measured on 2026-12-02 with a log query for one contract: Circle's primary, Blockdaemon and QuickNode accept 9,999 blocks on both networks; **dRPC's public endpoint refuses more than 100 blocks (code 35, "ranges over 100 blocks are not supported on free plan")** on both. The pool treats that as the provider's plan limit: the request goes to the next endpoint and dRPC is skipped for that method for ten minutes (it still serves everything else). The other limits of the public endpoints are not documented, so watch `/metrics` after the change.

## Adding Alchemy (or another paid endpoint) after deployment

No contract stores an RPC address and no image holds one, so this is a settings change and a restart: no contract or image is rebuilt.

1. In the stack's environment (Coolify), add the primary and keep the public list as the fallback:
   ```
   RPC_PRIMARY_URL_Arc=https://arc-mainnet.g.alchemy.com/v2/<KEY>
   ```
2. Optional, to wake the keeper on new orders: `KEEPER_WS_URL_ARC=wss://arc-mainnet.g.alchemy.com/v2/<KEY>`. A WebSocket has no failover; polling carries on if it drops.
3. Recreate the services (`docker compose up -d`, or redeploy in Coolify). `api`, `keeper-mainnet` and `indexer-mainnet` read it.
4. Check: `bun run scripts/coolify/preflight.ts <env file>` prints the primary's host (never the key) and warns if it refuses a 1,000 block log search. `/metrics` shows requests and refusals per endpoint.

The same setting is read by the mainnet scripts (`scripts/mainnet/`), so they can use the paid endpoint too. `MAINNET_RPC_URL` there is used alone, with no fallback to the servers' settings.

**Browsers:** leave `VITE_RPC_URL_ARC` on the public list. They read through `/api/rpc/arc` (the API's proxy, below), which uses the primary, so visitors benefit without seeing the key. Never put a keyed URL in a `VITE_` setting: it is written into `/env.js` for everyone.

**Which plan:** Alchemy's [`eth_getLogs` page](https://www.alchemy.com/docs/chains/ethereum/ethereum-api-endpoints/eth-get-logs) (read 2026-12-24) allows 10 blocks on the free tier and 10,000 on Pay As You Go for chains outside its named list. The app asks for up to 10,000 (the Admin bridge ledger starts at 50,000 and shrinks), so on the free tier every log read goes to the public fallbacks. That keeps working, but the paid plan is the one that helps the indexer and history.

## Phase 2: before mainnet is announced

1. **A paid or keyed provider as the primary** (above). Arc's node-providers page names Alchemy, Blockdaemon, dRPC, Goldsky and QuickNode. Plans, prices and limits are on the providers' own sites (Arc's page gives none).
2. **Keys:** the compose file gives the same primary to the API, keepers and indexers. Separate keys per role need a per-service override. A browser key is public: restrict it by domain or use a lower plan, never the server's key.
3. **Keeper WebSocket** (`KEEPER_WS_URL_ARC`) so new orders wake the keeper at once and the poll interval can be longer.
4. **Alerts**: the existing "keeper ticks are failing" alert plus a webhook (`ALERT_WEBHOOK_URL`) so an RPC problem reaches you before a trader does.

## Phase 3: when traffic grows

1. **Caching proxy for browser reads** (`POST /api/rpc/<network>`, `server/rpc-proxy.ts`, **built**): the API forwards only read methods (`eth_call`, `eth_getLogs`, `eth_blockNumber`, balances, blocks, receipts), shares each answer for a fraction of a second to a few seconds (in memory, and through Redis across API replicas when Redis is on) and merges identical requests in flight, so a thousand visitors reading the same oracle price cost one upstream call. Sending a transaction, subscriptions, debug and trace methods are refused; a log query needs one contract address (or a list of at most 10) and at most 10,000 blocks, counted to the chain head when the end is "latest" or missing (the head comes through the shared `eth_blockNumber` cache; the bounds must be block numbers, `earliest` or `latest`, so `safe`, `finalized` and `pending` are refused), which keeps one visitor from making a provider answer with a plan limit and mark `eth_getLogs` as skipped for everyone; batches are limited to 50; the origin gate and a per-client limit (`RATE_LIMIT_SCALE`) apply. The browser uses the proxy first and the providers directly as a fallback (`VITE_RPC_PROXY=false` turns it off). It also lets a keyed provider serve the browser without the key ever reaching it. Scale it by running more `api` replicas (Redis shares the answers).
2. **Keeper sharding** (`KEEPER_SHARD_COUNT`, `KEEPER_SHARD_INDEX`): order ids split across keepers, each with its own key and RPC budget. **Not available to the split workers** (M1-4): they share one leader lock per network and refuse a shard count above 1. It works only as separate `ROLE=all` processes on different keys, and it is not needed until the single keeper's reads (`docs/implementation-tracker.md` M2-3) are the limit.
3. **Your own Arc node** (Arc's "Run an Arc node" guide and node requirements) behind the pool for the keeper and indexer, so the busiest, most latency-sensitive traffic does not depend on a third party.

## What to check after each phase

- `/metrics` `rpc[].endpoints[].limited` stays near zero; `failovers` low.
- Keeper log has no "could not be sent" lines and the admin System tab shows a recent "Last tick".
- Order fills still happen within a few seconds of a trigger (check with a small order).
