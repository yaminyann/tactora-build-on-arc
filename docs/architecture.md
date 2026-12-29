# Architecture

How Tactora is built and what each part may and may not do. Checked against the code on 2026-12-19 (branch `phase-3-contract-v2`). Facts about third-party networks come from `AGENTS.md` and were researched on the dates given there; re-check them before relying on them.

Companion documents: [features.md](features.md) (what the product does and does not do), [operations.md](operations.md) (run, configure, deploy, scale, troubleshoot).

## Parts

| Part | Where | Role |
| --- | --- | --- |
| Contracts | `contracts/` | `ArcTradeOrders` (escrow, oracle checks, orders, DCA), `ArcForwarder` (EIP-712 gasless requests), `ArcBridgeReceiver` (CCTP V2 mint recipient and fee) |
| Browser app | `src/` | React 18, Vite, wagmi, viem. Reads chain state, builds transactions, the wallet signs |
| API | `server/index.ts` (`ROLE=api` or `ROLE=all`) | Quote gateway, market data, history, Agent chat, admin API, gasless relayer, read-only RPC proxy |
| Keeper worker | `server/worker.ts` with `ROLE=keeper` | Executes orders and DCA buys, one process per network |
| Indexer worker | `server/worker.ts` with `ROLE=indexer` | Writes contract events to the database, one process per network |
| Database | SQLite (`DATABASE_URL` unset) or Postgres | History, statistics, admin events, chat, strategies |
| Redis | optional, `REDIS_URL` | Leader locks, per-order claims, heartbeats, admin commands, admin and user sessions, rate limits, response cache |
| Web server | `deploy/nginx.conf` | Serves the built app, forwards `/api/*` to the API |

```
 Browser (React, wagmi, viem)
   |  wallet signs every transaction          |  /api/*
   v                                          v
 Arc RPC <---- keeper, indexer, relayer ---- API (Bun) ---- Postgres / SQLite
   ^             (server/worker.ts)            |   |
   |                    |                      |   +------ Redis (locks, sessions, cache)
   |                    v                      v
 ArcTradeOrders <--- execute(...)        KyberSwap, OpenOcean, LI.FI, SushiSwap, 0x,
 ArcForwarder        (anyone may call)   DexScreener, GeckoTerminal, Coinbase, Circle CCTP,
 ArcBridgeReceiver                       chat and speech providers
```

## Trust boundaries

| Actor | Can it take user funds? | Why |
| --- | --- | --- |
| Contract owner | No | Can pause, queue (timelocked) feed and router changes, change fee parameters inside compiled-in ceilings. Cannot withdraw escrow, upgrade, or renounce (`renounceOwnership` is disabled). See [contract-reference.md](contract-reference.md) |
| Keeper | No | Supplies swap calldata. The contract measures balance deltas against its own oracle-derived minimum, so bad calldata reverts. The keeper key only holds gas money |
| Relayer | No | Pays gas for signed create and cancel requests. `ArcForwarder` verifies the user's EIP-712 signature and only forwards the six user functions of `ArcTradeOrders` |
| API operator | No | Never holds user funds or user keys. Can refuse to quote, stop workers, change the swap fee, rotate keys. The relayer and keeper keys are hot wallets that must stay low-balance |
| Platform admin (wallet in `PLATFORM_ADMIN_ADDRESSES`) | No | Reads statistics, manages API keys and the chat model through the admin page. Cannot change the contract. Separate from the contract owner |
| Swap router (KyberSwap, OpenOcean, LI.FI, SushiSwap, 0x) | Up to the exact approved amount during one call | The order contract approves exactly the order input and resets it to zero. Targets must be on the owner's allowlist |
| KyberSwap limit order contract | Only the approved coins, only to fill an order the user signed, at its price or better | Not upgradeable. A fill needs the user's signature and KyberSwap's co-signature. KyberSwap can pause it, and the user can cancel by signature or on chain |
| Oracle (Chainlink feed) | Sets trigger and floor | Freshness, sign and round are checked. See [oracle-and-pricing.md](oracle-and-pricing.md) |

The contracts are unaudited. The owner deployed them to Arc Mainnet on 2026-12-27: `ArcTradeOrders` `0x30b00a9f79f6ea360763d61564802ea6ce6c612a`, `ArcForwarder` `0x1b6fa2f95d1a655c5447ed8258fcad362156367d`, `ArcBridgeReceiver` `0x9e6fe4897bb133b4b1597768586f329f2ba06210`. An outside audit is still open ([audit-2026-12-mainnet-readiness.md](audit-2026-12-mainnet-readiness.md), [mainnet-runbook.md](mainnet-runbook.md)).

## Contracts

| Contract | Source | Notes |
| --- | --- | --- |
| `ArcTradeOrders` | `contracts/ArcTradeOrders.sol` | Order types `LIMIT`, `STOP_LOSS`, `TAKE_PROFIT`, `STOP_LIMIT`, `TRAILING_STOP`, `OCO`, plus DCA plans. v3 adds owner setters for every operating parameter (each with a compiled-in ceiling), a flat keeper fee in USDC, optional keeper allowlist. v4 adds one immutable `trustedForwarder`. Runtime size 23,956 of 24,576 bytes, checked with `forge build --sizes` |
| `ArcForwarder` | `contracts/ArcForwarder.sol` | EIP-712 signed requests, free nonces, ERC-1271 for smart accounts, optional ERC-2612 permit. Only create and cancel order, create and cancel DCA, pause, resume |
| `ArcBridgeReceiver` | `contracts/ArcBridgeReceiver.sol` | Mint recipient of CCTP V2 deposits made with a hook. `finish(message, attestation)` mints, pays `feeBps` (owner setting, ceiling 1%, 0 today) to `treasury`, and sends the rest to the trader named in the hook |

The deployed addresses are set with the `VITE_*_ARC_MAINNET` variables (`scripts/mainnet/deploy.ts` prints them).

Escrow safety does not depend on the backend. The invariants the Foundry suite protects (277 tests in 16 suites on 2026-12-19, `contracts/test/`): exact-amount approvals reset to zero, full input spent, net output above the oracle-derived minimum, owner cannot reach escrow, cancel and expiry refund work while paused.

## Flows

### Conditional order (limit, stop-loss, take-profit, stop-limit, trailing stop, OCO)

1. The user approves the contract for the escrow amount and calls `createOrder`. The contract reads the oracle, validates the trigger, pulls the funds, emits `OrderCreated`.
2. A keeper (`server/keeper.ts`) sees the order. When `checkOrder` says it is executable, the keeper asks the quote gateway for a route with the contract as taker, simulates, and calls `execute(id, target, data)` (or `executeMany` for several).
3. The contract re-checks the trigger, approves the target for the exact input, runs the call, resets the approval, verifies the balance deltas and the minimum output, pays the protocol fee to `treasury` and the flat keeper fee to the caller, and sends the rest to the owner of the order. Fees are always USDC.
4. Any failure reverts the whole transaction and the order stays open. The user can cancel at any time. Anyone can refund an expired order.

Trailing-stop peaks and stop-limit activation are persisted only by `pokeTrailing` and `activateStop`, so a keeper must call them. DCA plans use the same execution path with a time schedule. Details: [order-types.md](order-types.md).

### Limit order for a coin without a price feed (KyberSwap)

The escrowed order contract needs an oracle price, and only a few coins on Arc have one. For the others, limit and take-profit orders are signed KyberSwap limit orders (`src/trading/kyberLimit.ts`): nothing is deposited, the user approves KyberSwap's limit order contract and signs, and the browser posts the order to KyberSwap's API. The order is rebuilt in the browser and KyberSwap's message must match it field by field before it is signed. KyberSwap's own swaps fill these orders; a fill is not guaranteed, and may be partial. Stops, trailing stops, OCO and DCA are not offered for these coins, because there is no price anyone can trust to trigger them.

### Market swap (no escrow)

The browser asks `GET /api/price` and `/api/quote`. The gateway (`server/gateway/`) queries KyberSwap, OpenOcean, LI.FI, SushiSwap and 0x (needs `ZEROEX_API_KEY`), ranks the answers and simulates firm quotes with `eth_call` unless `GATEWAY_SIMULATE=false`. Before the wallet is asked to sign, `assertSwapMatchesRequest` in `src/trading/aggregator.ts` decodes the calldata and refuses anything that does not match the request (tokens, receiver, amount, minimum return). Public Arc RPC endpoints have no `eth_simulateV1`, which is why the browser decodes instead of simulating. The platform fee is taken by the aggregator in USDC (`server/gateway/fee.ts`, `PLATFORM_FEE_BPS`, hard cap 100). Swaps made from the browser are not recorded by the order contract; the app keeps the hash locally and reports it to `POST /api/swaps` for the indexer's history.

### Gasless order

The app signs an EIP-712 request in `src/trading/gasless.ts` and posts it to `POST /api/relay/submit`. `server/relay.ts` simulates first, applies a daily cap per network (`RELAY_DAILY_TX`, default 500), a per-wallet hourly cap (`RELAY_PER_WALLET_HOURLY`, default 30) and a daily share per client network (`RELAY_PER_IP_DAILY`, default a tenth of the daily cap), then sends it from its own wallet (`RELAYER_PRIVATE_KEY_ARC`). With `REDIS_URL` the counters, the send turn and the nonce are shared (`server/relay-state.ts`), so several `api` replicas on one relayer key act as one. If the relayer is off or refuses, the app falls back to the normal wallet route. Details: [gasless.md](gasless.md).

### Bridge (CCTP V2)

Deposits to Arc: `src/trading/bridge.ts` burns USDC on the source chain, the API proxies Circle's fee and attestation routes (`/api/cctp/*`), and `POST /api/relay/mint` lets the relayer mint on Arc for the trader (only for a USDC burn addressed to Arc's token messenger). With `VITE_BRIDGE_RECEIVER_ADDRESS_*` set, deposits go through `ArcBridgeReceiver`. The reverse direction (Arc to another chain) is minted by the trader's own wallet on the other chain. `server/bridge-watch.ts` follows burns in memory (per replica) and the browser hands them over again after a restart; a burn is submitted once even when two replicas hold it. Details: [bridge.md](bridge.md).

### Agent

The Agent page runs only commands of a deterministic grammar (`src/trading/agent/parser.ts`). Plain wording goes through fixed rules (`chat.ts`, `lang.ts`) and, if an admin enabled one, a chat model (`server/agent-chat.ts`, `POST /api/agent-chat`). Whatever produced a command, the app builds a plan from live data, reads it back, waits for the user's yes, and the wallet signs each transaction. One saved conversation and the saved strategies per wallet live in the database after a wallet sign-in (`server/user-auth.ts`, `server/chat-store.ts`, `server/strategy-store.ts`). Details: [agent-station.md](agent-station.md).

## Process model

| Mode | How | Use |
| --- | --- | --- |
| Single process | `ROLE=all` (default) with `bun run server`. Keeper and indexer start inside the API. SQLite, no Redis needed | Development |
| Split | `ROLE=api` plus `server/worker.ts` with `ROLE=keeper` or `ROLE=indexer`, one process per component | `docker-compose.yml`: `api`, `keeper-mainnet`, `indexer-mainnet`, `web`, `postgres`, `redis` |

The app runs on Arc mainnet only. `server/networks.ts` holds its settings: contract address (`VITE_ORDERS_ADDRESS_ARC_MAINNET` or `_ARC`), keeper key, relayer key, WebSocket URL and the Redis names (`keeper@arc`, `indexer@arc`, order claims `item:arc:<id>`). A request that names another chain is refused. Without a contract address the workers idle and say so.

Worker behaviour (`server/worker.ts`, `server/leader.ts`):

- With `REDIS_URL`, replicas of one worker elect a leader through a Redis lock; only the leader works and the others take over when the lock expires. Per-order claims stop two keepers from sending the same fill.
- A worker that cannot start (missing key, missing address, `KEEPER_ENABLED` not `true`) retries with growing, jittered pauses and reports `startError` and `degraded` on `GET :3002/healthz`.
- The keeper loop restarts itself after an error. If no tick finishes for `WORKER_STALL_MS` (default 180000) the process exits after three checks and Docker restarts it.
- `SIGTERM` and `SIGINT` stop the work, give the lock back and exit within 10 seconds.
- Every five seconds a worker publishes a heartbeat that the admin System tab reads. The admin page can pause a component or ask the leader to restart it.

### State of the API replicas

Sessions, rate limits and the response cache live in Redis. Since M1-8 so do the relayer's counters (daily cap, a trader's hourly share, a client network's daily share), its send turn and its next nonce (`server/relay-state.ts`, keys `relay:<network>:*`), and a claim on each bridge mint, so two replicas on one relayer key do not reuse a nonce, do not double the cap, and do not mint one deposit twice. Since M2-5 so do the day's chat-model calls and voice clips (`server/shared-budget.ts`, keys `budget:<kind>:<day>`), and what an admin saves: the API keys, the chat model choice and the voice switch (`server/shared-doc.ts`, keys `doc:<name>`). Without `REDIS_URL` all of it stays in the process, which is right for one process only.

| State | Where | Effect with several replicas |
| --- | --- | --- |
| Followed bridge burns | in memory, `server/bridge-watch.ts` | Each replica follows the burns the browser handed to it, and a restart forgets them (the browser hands them over again). A burn two replicas both hold is minted once (the claim above) |
| API keys, model choice and voice switch saved from the admin page | `DATA_DIR/secrets.json`, `agent-llm.json`, `admin-settings.json` on each replica, and one shared copy per document in Redis (keys sealed with `SECRETS_ENCRYPTION_KEY`, never plain) | A save on one replica is taken by the others within `SHARED_SYNC_MS` (default 10 s). A replica that starts takes the shared copy; when Redis has none it shares its own files. A save while Redis is down stays on that replica and is sent when Redis answers |
| Daily model calls and voice clips | Redis counters per UTC day: the day, each wallet and the callers with no sign-in | One count for every replica. When Redis cannot answer, a replica counts its own calls until it can |
| Admin log, model usage totals, `/metrics` | in memory | The admin page shows the replica that answers it |
| Keys saved on the admin page and workers | the keeper and indexer workers read their own environment only | An admin-saved `ZEROEX_API_KEY` reaches the API, not the keeper: set it in the keeper's environment too |

## Network

| Capability | Arc mainnet (5042) |
| --- | --- |
| Order contract | The owner deploys it (unaudited) |
| Swaps | KyberSwap, OpenOcean, SushiSwap and LI.FI (keyless) and 0x (needs `ZEROEX_API_KEY`); the best price wins |
| Price feeds for orders | Chainlink Data Feeds (24 h heartbeat); each feed is added by the owner through the timelock |
| Tokens in the picker | About 60 aggregator-routable tokens from `GET /api/tokens` (`bases` in `src/trading/networks.ts` stay empty on purpose) |
| Market data | DexScreener pools, GeckoTerminal candles, Coinbase for BTC, ETH, EURC |

Arc's native gas token is USDC. The app shows one USDC balance from the 6-decimal ERC-20 view. Arc emits a `Transfer` log for the native gas fee from `0xfffffffffffffffffffffffffffffffffffffffe`; code that derives swaps from receipts ignores it.

## Module map

| Path | Responsibility |
| --- | --- |
| `src/App.tsx` | Hash router and page shell. Pages: Home, Markets, Trade, Dashboard, Agent, Bridge, Settings, Admin |
| `src/trading/networks.ts`, `hooks.ts`, `math.ts`, `tx.ts` | Network config, multicall reads, pure math mirrored from the contract, write and receipt handling |
| `src/trading/aggregator.ts`, `routers.ts`, `gasless.ts`, `bridge.ts`, `cctp.ts` | Quote adapter with calldata checks, router decoding, gasless signing, bridge runner and routes |
| `src/trading/kyberLimit.ts`, `useKyberLimit.ts` | KyberSwap limit orders: building, checking, signing, listing and cancelling |
| `src/trading/agent/` | Parser, engine, chat rules, strategies, voice |
| `src/wallet/` | Circle passkey smart-account provider and wagmi connector (only when `VITE_CIRCLE_CLIENT_KEY` is set) |
| `src/components/admin/` | Admin pages, one route per tab (`/admin/<tab>`) |
| `src/onchain-facts.ts`, `src/onchain-money.ts` | Chain facts and exact amount math supplied by the Arc Studio scaffold; imported widely, leave as they are |
| `server/index.ts` | HTTP server, routing, rate-limit buckets, admin and user sessions |
| `server/gateway/` | Providers (`zeroex`, `kyber`, `openocean`, `lifi`, `sushi`), ranking, circuit breakers, fee, token list |
| `server/keeper.ts`, `keeper-core.ts`, `scale.ts` | Keeper loop, pure decision helpers, cache, rate limiter, backoff |
| `server/indexer/` | Event indexer, schema (`db.ts`), paged queries, swap reports |
| `server/relay.ts`, `bridge-watch.ts` | Gasless relayer, CCTP mint relay and burn follower |
| `server/rpc-pool.ts`, `rpc-proxy.ts`, `rpc.ts` | RPC failover pool, read-only proxy for browsers, URL resolution |
| `server/market/` | DexScreener and GeckoTerminal clients, Markets board |
| `server/admin-api.ts`, `admin-auth.ts`, `user-auth.ts`, `secrets.ts` | Admin routes, wallet-signature sessions, encrypted API-key store |
| `server/agent-*.ts`, `chat-store.ts`, `strategy-store.ts` | Chat model, voice, saved conversation and strategies |
| `scripts/mainnet/`, `scripts/coolify/` | Mainnet deploy kit (dry run by default), environment generator and preflight |
