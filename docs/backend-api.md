# Backend API

The backend is a small Bun HTTP server (`server/index.ts`). In development Vite proxies `/api/*` to it and strips the prefix, so the browser calls `/api/price` and the server sees `/price`. Endpoints are `GET` and return JSON (the `POST`s are `/agent-chat`, `/swaps` and the admin chat-model routes below). Most send `cache-control: no-store`; the `/market/*` routes allow a short public cache.

## Endpoints

### `GET /health`

Provider and keeper status for the UI.

```json
{
  "ok": true,
  "zeroEx": { "configured": true, "chains": [5042] },
  "keeper": { "enabled": true, "running": true, "network": "arc", "keeperAddress": "0x...",
              "lastTick": 1794408379561, "lastError": null, "executed": 0,
              "shard": { "index": 0, "count": 1 }, "openOrders": 0, "openDcas": 0, "backedOff": 0, "notes": [] },
  "automationProviders": [ { "id": "local-keeper", "name": "...", "state": "active", "summary": "...", "evidence": "..." } ]
}
```

`/health` also reports `agentChat` (`{ "enabled": true, "mode": ... }` when a chat model is switched on) and `platformFee` (`{ "bps": 30 }` or `null`). Operators additionally get `platformFee.recipient` and `platformFeeProblem` (why a configured fee was turned off).

### `POST /agent-chat`

Optional. Body `{ "text": string (1 to 300 chars), "tokens": string[] (symbols, at most 80), "quote": string }`. Returns `{ "reply": string, "command": string | null }`, where `command` is a single line that already passed the strict command parser. Errors: `503 AGENT_CHAT_DISABLED` (not configured), `400 INPUT_INVALID`, `413` (body over 4 KB), `429 AGENT_CHAT_BUDGET` (daily budget used) or `RATE_LIMITED`, `502 AGENT_CHAT_UNAVAILABLE` (the model did not answer). See [agent-station.md](agent-station.md).

### Platform admin routes

Two kinds of credential open `/admin/*`: the `ADMIN_TOKEN` bearer (break-glass) and a **wallet session token** from signing in. Without either, `403 FORBIDDEN`. The platform admin wallets are the ones listed in `PLATFORM_ADMIN_ADDRESSES`.

| Route | Purpose |
| --- | --- |
| `GET /admin/auth/status` | Public. `{ configured }` only: whether any platform admin is set. The same answer for every caller and every `address`, so nobody can ask which wallets are admins (M3-3) |
| `GET /admin/auth/challenge?address=&chainId=` | Public, rate-limited. For any address returns `{ message, nonce }`: an EIP-4361 message naming the site, the address and the chain (`chainId` is the wallet's, if it is an Arc chain); whether the address is an admin is not checked here. `403 ORIGIN_NOT_ALLOWED` for a browser on a site that is not in `ALLOWED_ORIGINS`, `403 ORIGIN_NOT_SET` on a public host while `ALLOWED_ORIGINS` is empty ([admin-panel.md](admin-panel.md), The sign-in message) |
| `POST /admin/auth/login` | Body `{ address, nonce, signature }`. Checks the signature against the stored message and returns `{ token, address, expiresAt }` (8 hours). A wallet that is not an admin and a wallet whose signature does not match get the same `401 SIGNATURE_INVALID` with the same message. A challenge works once and expires after 5 minutes. The same origin check applies (`403`) |
| `POST /admin/auth/logout` | Ends the session |
| `GET /admin/session` | `{ kind: 'wallet' or 'token', address, expiresAt }` for a valid credential |
| `GET /admin/news` | Every entry, drafts included |
| `POST /admin/news` | Create: `{ kind: "announcement" or "changelog", date, title, summary, category, points, link: { label, href } or null, soon, pinned, published }`. Links are pages of this site or https |
| `PUT` / `DELETE /admin/news/<id>` | Edit or delete one entry. `404 NOT_FOUND` for an unknown id |
| `GET /admin/platform/stats?days=30&users=100` | Statistics from the indexer (see [admin-panel.md](admin-panel.md)): a running total read in pages, so a long history costs a first read once and then about 15 ms. `503 INDEXER_DISABLED` without the indexer. Cached 20 s |
| `GET /admin/secrets` | Which API keys are set and where from (`admin`, `env`, `none`) plus the last four characters of keys saved here. Never the key |
| `PUT /admin/secrets/<NAME>` | Body `{ value }`. Saves an encrypted key. `409 SECRETS_DISABLED` without `SECRETS_ENCRYPTION_KEY`. Names: `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `AGENT_LLM_API_KEY`, `ZEROEX_API_KEY` |
| `DELETE /admin/secrets/<NAME>` | Removes a saved key; the environment value, if any, is used again |

Sign-in accepts plain wallets (EOA signatures) only. Sessions live in memory, so a restart signs everyone out. Login routes have their own rate limit.

### Admin chat-model routes (operator only)

Need an admin credential (see above), otherwise `403 FORBIDDEN`. They configure which model answers `POST /agent-chat`. Provider keys are read from the server environment and are never returned: the responses only say whether a key is present.

| Route | Purpose |
| --- | --- |
| `GET /admin/agent-llm` | Saved config, the providers with `keyPresent` and cost notes, today's usage and the remaining daily budget |
| `PUT /admin/agent-llm` | Save `{ enabled, primary: {provider, model}, fallback?: {provider, model} }`. Rejects `enabled: true` without a valid primary. Persisted in `DATA_DIR/agent-llm.json` |
| `POST /admin/agent-llm/test` | Send one fixed sample message through `{ provider, model }` and report `ok`, latency and the parsed command |
| `GET /admin/agent-llm/models?provider=openrouter` | Cheapest live models from OpenRouter's catalogue (free first, then up to about $1.20 per million tokens), cached one hour. Other providers return their presets |

Providers: `openrouter`, `openai`, `gemini` (keys `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) and `custom` (`AGENT_LLM_URL`, `AGENT_LLM_MODEL`, `AGENT_LLM_API_KEY`). With a fallback set, `/agent-chat` tries the primary and uses the fallback only when the primary errors, times out or is out of quota; the reply carries `"via": "primary" | "fallback"`. The strict command parser still validates whatever either model returns.

### `GET /market/token`, `GET /market/candles` and `GET /market/trades`

Free market data for any token the picker lists. The chain itself is read first (every swap, `server/market/tape.ts`, see [markets.md](markets.md)), then DexScreener (which pool, liquidity) and GeckoTerminal (longer candle history). No keys. Query: `chainId`, `token` (address), and for candles `tf` (`1m`, `5m`, `15m`, `1h`, `4h`, `1D`, `1W`).

- `/market/token` returns `{ "market": {...} | null, "stats": {...} | null }`. `market.live` is true when price and 24h figures came from the chain; `stats` has `high`, `low`, `trades`, `buys`, `sells` (chain only, else `null`) and `fdvUsd`. `null` market means no liquid pool, or `"reason": "unsupported_chain"` (a chain other than Arc).
- `/market/candles` returns `{ market, candles, stale, source, day }`. `source` is `onchain`, `onchain+geckoterminal` or `geckoterminal`. `day` is the 24 hour high and low (`null` while unknown). `stale: true` means cached candles were served because the upstream budget or the upstream itself was unavailable. `{ market: null, candles: [], reason: "no_pool" }` means there is nothing to chart.
- `/market/trades` returns `{ trades, indexed, symbol, quoteSymbol, reason? }`: the newest trades of the token's pool (time, side, priceUsd, amount, valueUsd, tx). `indexed: false` means the pool cannot be read from the chain (`reason: "no_pool"` when there is none).
- Responses are cached per pair, not per visitor: a fresh answer for a few seconds, a stale one while it refreshes (`SwrCache`, plus an nginx micro-cache), so upstream calls do not grow with visitors. GeckoTerminal calls are limited to `GECKO_CALLS_PER_MIN` (default 5, about what the upstream allows without a key). `503 CHART_BUSY` (with `retry-after`) only for a chart neither the chain nor the cache has; other upstream failure returns `502 MARKET_DATA_UNAVAILABLE`.
- Pool ids are validated as a 20-byte address or a 32-byte id (newer DexScreener pools) before they are put in an upstream URL.

### `GET /market/sparks` and `GET /market/spark`

The day line, 24 hour high and low of the listed markets (`?chainId=5042`; `spark` also takes `token`). `sparks` answers `{ "sparks": { "0x...": { "points": [...], "high": 1.2, "low": 1.1 } }, "waiting": ["0x..."] }`; `waiting` are markets the server has not read yet. `spark` answers one market, with `"busy": true` when it could not be read just now. The server reads the markets in the background, one at a time (`server/market/sparks.ts`), and keeps them in `DATA_DIR/market-sparks.json` (and Redis).

### `GET /news`

Public. `{ announcements, changelog }` as written in the admin, published entries only: announcements with pinned ones first, then newest; the changelog newest first. Cached a few seconds (`cache-control: public, max-age=30`). `503 NEWS_UNAVAILABLE` when the database is not open. The app shows the built-in entries if this fails.

### `GET /tokens?chainId=5042`

The tradable token list for the swap picker, from KyberSwap's public registry (keyless), cached 10 minutes with the last good list served if the registry is down. Only whitelisted tokens that are not flagged honeypot or fee-on-transfer are kept; text is sanitised and logos must be https. A few tokens the registry does not whitelist are added by hand from the issuer's own published address (`ISSUER_TOKENS` in `server/gateway/tokens.ts`: GBPA, XAUM, syrupUSDC). Chains without a registry return `{ "tokens": [] }`. Being listed means the aggregator can route the token, not that it is safe.

```json
{ "tokens": [ { "address": "0xbef5...", "symbol": "EURC", "name": "EURC", "decimals": 6, "logoURI": "https://..." } ] }
```

### `GET /admin-events?limit=200`

Owner actions from the indexer (`ConfigQueued`, `ConfigCancelled`, `TokenConfigured`, `SwapTargetSet`, `KeeperFeeSet`, `MinOrderQuoteSet`, `Paused`, `Unpaused`, ownership events), newest first. Public chain data; the Admin page rebuilds the token, router and pending-change lists from it and confirms them against the chain. `503 INDEXER_DISABLED` when the indexer is off.

### `GET /metrics`

Counters for operators.

| Field | Meaning |
| --- | --- |
| `uptimeSeconds` | Time since start |
| `http.requests`, `rateLimited`, `cacheHits`, `cacheMisses`, `upstreamErrors` | Request accounting. Hit ratio = hits / (hits + misses) |
| `http.priceCacheEntries` | Entries currently held |
| `keeper.ticks`, `lastTickMs` | Loop count and last tick duration |
| `keeper.openOrders`, `openDcas` | Items currently tracked in this shard |
| `keeper.rpcMulticalls` | Batched read requests issued |
| `keeper.executed`, `failedExecutions`, `maintenanceCalls`, `skippedBackoff` | Actions and skips |

`/metrics` exposes no secrets. Do not put it on the public internet unauthenticated if you consider operational counters sensitive.

### `GET /price` and `GET /quote`

When `PLATFORM_FEE_BPS` is set, browser requests carry the fee: the quote's `buyAmount` is already net of it and the response includes `platformFee: { bps, amount }` (amount in sell-token base units).

Indicative price (`/price`) and firm quote with a transaction (`/quote`) from 0x AllowanceHolder.

| Query parameter | Rules |
| --- | --- |
| `chainId` | Integer. Only `5042` is accepted. Anything else returns `CHAIN_NOT_SUPPORTED` |
| `sellToken`, `buyToken` | Token addresses, must differ |
| `sellAmount` | Positive integer in base units |
| `taker` | Address that will hold the sell token (the user for market swaps, the order contract for keeper execution) |
| `slippageBps` | Integer 0 to 1000 (default 50) |

Successful response (fields the app uses; others are dropped):

```json
{
  "liquidityAvailable": true,
  "sellToken": "0x...", "buyToken": "0x...",
  "sellAmount": "1000000", "buyAmount": "...", "minBuyAmount": "...",
  "route": [ { "from": "...", "to": "...", "source": "Uniswap_V3", "proportionBps": "10000" } ],
  "fees": {}, "issues": { "allowance": { "actual": "0", "spender": "0x..." } },
  "totalNetworkFee": "...", "transaction": { "to": "0x...", "data": "0x...", "value": "0", "gas": "..." },
  "zid": "..."
}
```

`transaction` is present only for `/quote`. When no route has liquidity the body is `{ "liquidityAvailable": false }` and no amounts are returned: the app shows "no route", never an estimate.

## Quote gateway

`/price` and `/quote` no longer talk to one aggregator. The gateway (`server/gateway/`) asks every configured provider in parallel (0x, KyberSwap, OpenOcean, LI.FI and SushiSwap), drops providers that are unconfigured, unsupported, not eligible for this request, over their budget, timed out or in an open circuit breaker, and ranks the rest by guaranteed output (`minBuyAmount`) minus gas when USDC is either side. Firm quotes are checked with an `eth_call` from the taker; a failing quote is demoted below passing ones.

| Provider | Router on Arc | Key | Notes |
| --- | --- | --- | --- |
| `kyber` | `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5` | none | Its liquidity includes KyberSwap limit orders |
| `openocean` | `0x6352a56caadC4F1E25CD6c75970Fa768A3304e64` | none | Takes a platform fee only when USDC is sold and keeps 20% of it |
| `sushi` | `0xE52abd50ad151ecDf56427effD715E703696a6B1` | none | Keeps 20% of a platform fee |
| `lifi` | `0xA4072583658Fae592A3506A42431cb6316a8d40b` | optional `LIFI_API_KEY` | Never asked for a swap with a platform fee. Without a key only firm quotes (about 75 in two hours) |
| `0x` | AllowanceHolder | `ZEROEX_API_KEY` | Needs the key |

The calldata of OpenOcean, LI.FI and SushiSwap is decoded with the rules in `src/trading/routers.ts`, on the server before a quote is offered and again in the browser before the wallet signs: tokens, amount, recipient and minimum output must match the request, and anything unrecognised is refused.

The response keeps the fields above and adds:

| Field | Meaning |
| --- | --- |
| `provider` | Winning provider (`0x`, `kyber`, `openocean`, `lifi` or `sushi`) |
| `alternatives` | Every valid quote in rank order (`provider`, `buyAmount`, `minBuyAmount`, `simulation`) |
| `providers` | What each provider did (`quote`, `no_liquidity`, `error`, `timeout`, `breaker_open`, `budget`, `unconfigured`, `unsupported`, `ineligible`) with timing |
| `simulation` | `ok`, `failed` or `skipped` (skipped when the taker's allowance is insufficient) |

Trust rules per provider: the KyberSwap router the API returns must be in `KYBER_ROUTER_ALLOWLIST`, and the quoted sell amount must equal the request. The browser additionally pins every transaction target and approval spender (see Abuse and trust controls). A keeper uses the same ranking with `taker = the orders contract`, asks only the providers whose router the contract owner has allowlisted, takes the best quote whose target is allowlisted, and skips the `eth_call` check.

`/quote` also accepts `provider=<id>`: the app uses it to get the firm quote of the route the user has already approved when the best route has moved to another router, so nobody is asked for a second approval (the app still refuses it if it is worse than what was shown).

Adding a provider: implement `QuoteProvider` (`server/gateway/types.ts`), normalize to `GatewayQuote`, register it in `server/gateway/instance.ts`, add its router to the frontend `swapTargets` and queue it on the orders contract (timelocked) before keepers can use it.

Limit providers with `GATEWAY_PROVIDERS`.

## History endpoints

`GET /history`, `GET /swaps`, `GET /stats` and `POST /swaps` come from the optional indexer and are described in [indexer.md](indexer.md).

## Observability

`GET /metrics` (operator only) returns JSON. `GET /metrics?format=prometheus` (or `Accept: text/plain`) returns Prometheus text with request, cache, keeper action, keeper balance, last-OK-tick age and per-provider `arc_gateway_provider_up` series. Set `ALERT_WEBHOOK_URL` to be notified when the keeper wallet runs low, ticks fail three times in a row, or a quote provider's breaker opens (one message per condition per 15 minutes, plus one on recovery).

## Caching and coalescing

`/price` responses are cached for `PRICE_CACHE_TTL_MS` (default 4 s) per pair, amount and slippage, and concurrent identical requests share one gateway round trip. The cache key leaves the wallet out: the shared lookup uses a neutral taker, and the caller's own allowance for the quoted spender is read separately (an `eth_call`, also cached for the TTL) and added as `issues.allowance`. A load test with 80 wallets and 800 requests produced 4 upstream lookups (99.5% hit ratio). The response header `x-cache` is `hit` or `miss`. `/quote` is never cached because it returns executable calldata. Failed upstream loads are not cached by the loader, but an upstream HTTP error body returned by 0x is cached for the TTL like any response.

## Rate limiting

Fixed one-minute windows per client (the socket address, or the trusted-proxy address when `TRUSTED_PROXY_HOPS` is set):

| Bucket | Default per minute |
| --- | --- |
| `/price` | 90 |
| `/quote` | 20 |
| `/agent-chat` | 12 |
| `/market/*` and `/tokens` | 600 (public reads served from memory) |
| everything else | 240 |

Limits scale with `RATE_LIMIT_SCALE`. Over the limit the server returns `429` with `retry-after` seconds.

## Errors

All errors use `{ "error": { "code": "...", "message": "..." } }`.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `INPUT_INVALID` | 400 | A query parameter failed validation |
| `CHAIN_NOT_SUPPORTED` | 400 | 0x does not support that chain |
| `ZEROEX_NOT_CONFIGURED` | 503 | `ZEROEX_API_KEY` is not set |
| `RATE_LIMITED` | 429 | Too many requests from this client |
| `UPSTREAM_ERROR` or a 0x error name (for example `TOKEN_NOT_SUPPORTED`) | upstream status | 0x rejected the request |
| `UPSTREAM_UNREACHABLE` | 502 | The backend could not reach 0x |
| `METHOD_NOT_ALLOWED` | 405 | Non-GET request |
| `NOT_FOUND` | 404 | Unknown route |

## Abuse and trust controls

- **Client identity**: by default the rate-limit key is the socket address and `x-forwarded-for` is ignored, because clients can set it to anything. Behind your own reverse proxy set `TRUSTED_PROXY_HOPS` to the number of proxies; the address that many entries from the right is used. If that address is a Cloudflare one (the site is proxied by Cloudflare), the visitor is the one in `CF-Connecting-IP`; the header is ignored for any other source.
- **Global upstream budget**: `UPSTREAM_BUDGET_PER_MIN` (default 600) caps all calls to 0x from this process. When exceeded, `/price` and `/quote` return `503 UPSTREAM_BUDGET_EXCEEDED`.
- **Origin gate**: with `ALLOWED_ORIGINS` set, `/price` and `/quote` require a matching `Origin` or `Referer`, otherwise `403 ORIGIN_NOT_ALLOWED`. This stops casual use from other sites; it is not authentication.
- **Operator endpoints**: `/metrics` returns `403` unless the request carries `Authorization: Bearer $ADMIN_TOKEN`. Without `ADMIN_TOKEN` only a direct loopback connection without `x-forwarded-for` qualifies. The public `/health` omits the keeper address and replaces raw keeper errors (which can embed RPC URLs) with a generic message.
- **Frontend pinning**: the browser accepts a market-swap transaction or approval spender only if it names a contract in `NETWORKS[...].swapTargets` (the 0x AllowanceHolder and the KyberSwap, OpenOcean, LI.FI and SushiSwap routers) and sends no native value. A compromised or spoofed backend cannot make the wallet sign a transaction to another contract through this path.

## Security notes

- The 0x API key is read from the environment per request and never returned, logged or placed in a response.
- Validation runs before any upstream call; addresses and amounts are checked with strict patterns.
- The server accepts no user key material.
- If you deploy behind a proxy, make sure it appends the real client address to `x-forwarded-for` and set `TRUSTED_PROXY_HOPS`; otherwise all clients share the proxy's rate-limit bucket.
