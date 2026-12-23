# Operations

How to run, configure, deploy, scale and troubleshoot Tactora. Checked against `docker-compose.yml`, `.env.example`, `server/worker.ts`, `server/keeper.ts` and `server/index.ts` on 2026-12-19. Mainnet steps are in [mainnet-runbook.md](mainnet-runbook.md) and [go-live-checklist.md](go-live-checklist.md); this file covers the parts they share.

## Contents

1. [Run locally](#run-locally)
2. [Docker and Coolify](#docker-and-coolify)
3. [Configuration reference](#configuration-reference)
4. [Health and monitoring](#health-and-monitoring)
5. [Keeper](#keeper)
6. [Scaling](#scaling)
7. [Day-two tasks](#day-two-tasks)
8. [Incidents](#incidents)
9. [Troubleshooting](#troubleshooting)

## Run locally

Tool versions are pinned in `.bun-version` (1.3.14) and `.foundry-version` (v1.7.1). Always start the backend with `bun`, not `node`.

```bash
bun install
bun run dev        # frontend on :5173, proxies /api to :3001
bun run server     # backend on :3001, ROLE=all, SQLite in ./data
```

Bun and Vite read `.env` only at start: restart after editing it, and restart Vite after changing a `VITE_` variable. A backend with a keeper for one network:

```bash
KEEPER_ENABLED=true KEEPER_NETWORK=arc-testnet KEEPER_PRIVATE_KEY=<dedicated key> bun run server
```

| Task | Command |
| --- | --- |
| Lint and typecheck together | `bun run check` |
| Typecheck only | `bun run typecheck` |
| Unit and integration tests | `bun test`. The Redis and Postgres suites skip unless `TEST_REDIS_URL` and `TEST_DATABASE_URL` are set (`tests/infra.test.ts`); several database tests also run on Postgres when `PG_TEST_URL` is set |
| Contract build, sizes, tests | `forge build --sizes`, `forge test` (or `bun run contracts:build`, `bun run contracts:test`) |
| Regenerate the contract ABI | `bun run scripts/gen-abi.ts` after any contract change |

Result on 2026-12-20: typecheck and `oxlint` (one old unused-import warning) clean, `bun test` 1430 pass, 25 skip, 0 fail across 85 files (1450 pass, 3 skip with `TEST_REDIS_URL` set; the 3 are the Postgres suites), `forge test` 277 passed in 16 suites on 2026-12-19 (no contract change since). [testing.md](testing.md) lists the suites.

## Docker and Coolify

One compose file runs everything. Testnet and mainnet run side by side; a network whose contract address is empty stays idle and says so on the admin System tab.

| Service | Image | What it does | Health |
| --- | --- | --- | --- |
| `web` | `ghcr.io/yaminyann/tactora-web` | nginx: the app on port 80, `/api` to `api`, writes `/env.js` from `VITE_*` values at start | `GET /healthz` |
| `api` | `ghcr.io/yaminyann/tactora-api` (`ROLE=api`) | Quote gateway, market data, history, Agent, admin API, relayer | `GET :3001/health` |
| `keeper-testnet`, `keeper-mainnet` | same api image, `bun server/worker.ts` (`ROLE=keeper`) | Sends order and DCA executions, one wallet per network | `GET :3002/healthz` |
| `indexer-testnet`, `indexer-mainnet` | same api image (`ROLE=indexer`) | Writes contract events to Postgres | `GET :3002/healthz` |
| `postgres` | `postgres:16-alpine` | Shared database; rows carry the chain id | `pg_isready` |
| `redis` | `redis:7-alpine`, append-only, `noeviction`, 256 MB | Leader locks, claims, heartbeats, admin commands, sessions, rate limits, cache | `PING` |

Every service has `restart: unless-stopped`, `init: true`, a 30 second stop grace period and rotated logs (`json-file`, 10 MB by 5 files). Volumes: `pg-data`, `redis-data`, `api-data` (`/app/data`: saved API keys, chat model choice, admin settings, user sessions).

Images are built by GitHub Actions (`.github/workflows/images.yml`), not on the host. `docker-compose.yml` has no `build:` section. To build locally use `docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build` (needs about 3 GB of free memory for the Vite step). The Images workflow runs on pushes to `main`; run it by hand (Actions, Images, Run workflow) to build another branch.

### Deploy on Coolify

1. Generate the environment: `bun run scripts/coolify/gen-env.ts --new-keeper-key` (add `--mainnet` for mainnet defaults, `--force` to overwrite and rotate the admin token). It writes `deploy/coolify/production.env` (git-ignored) with random `ADMIN_TOKEN`, `SECRETS_ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, new keeper and relayer wallets for both networks, and prints their addresses. `deploy/coolify/production.env.example` is the same file without secrets.
2. Fund the keeper wallet (and the relayer wallet if you use gasless) with a little USDC for gas. Testnet: Circle's faucet.
3. Edit the file: `ALLOWED_ORIGINS` (your public origin), `PLATFORM_ADMIN_ADDRESSES`, and `PLATFORM_FEE_BPS` with `PLATFORM_FEE_RECIPIENT` if you charge a swap fee.
4. Check it: `bun run scripts/coolify/preflight.ts deploy/coolify/production.env`. It asks the chain whether the RPC is the right network, the order contract has code and who owns it, the keeper wallet has gas, the keeper key is not the owner key, the fee settings are valid, and it pings both market APIs. Exit code 1 means fix before deploying.
5. In Coolify: Project, New resource, Docker Compose from this repository (branch `main`, base directory `/`, file `/docker-compose.yml`). Paste the file into Environment Variables (Developer view). Set the `web` service domain to your host with port 80, for example `https://terminal.example.com:80`; leave `api` without a domain.
6. Wait for a green Images run on GitHub. The first time, make both packages (`tactora-api`, `tactora-web`) public, or run `docker login ghcr.io` on the server with a token that has `read:packages`. `TACTORA_TAG` pins both images to one build (default `latest`; pin a commit sha on a live host). The Images workflow pushes every build as `latest` and as the full 40-character commit sha, so set `TACTORA_TAG=<sha>` (the sha is in the title of the Images run and on the commit) to run exactly that build; to roll back, set it to the previous sha and redeploy. The Bun version in the images is fixed by `ARG BUN_VERSION` in the Dockerfile, the same as `.bun-version`, which CI uses.
7. Deploy. Compose health checks order the start: `postgres` and `redis`, then `api` and the four workers, then `web`.

### Verify

- `docker compose ps` shows every service healthy.
- `https://<domain>/api/health` returns `"ok": true`. The `networks` object shows each network's contract, and keeper and indexer flags. On testnet the providers include `test-router` and `test-router-b`.
- `docker compose logs --tail 40 keeper-testnet` shows it became leader, then a line with the number of open orders.
- `https://<domain>/admin`: a visitor with no wallet is sent home; any connected wallet sees the sign-in card and one not in `PLATFORM_ADMIN_ADDRESSES` is refused at the signature; with an admin wallet you sign one message (no gas) and System shows Redis, the database, keeper and indexer with Restart and Pause.
- On testnet, place a small stop-loss with test tokens (Trade, Testnet tools), move the test price and watch the keeper fill it.
- `curl -sI https://<domain>/` shows the security headers below, and the browser console on every page shows no "Content Security Policy" error.

### Security headers

The `web` image sends these from `deploy/security-headers.conf` on every response (the app, `/env.js`, `/assets` and the proxied `/api`):

| Header | Value | Why |
| --- | --- | --- |
| `Content-Security-Policy` | `script-src 'self'`, no inline script, no eval; `frame-ancestors 'self'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`; styles may be inline (React writes style attributes) and come from Google Fonts; images from any https host (token logos); `connect-src 'self' https: wss:`; frames only for WalletConnect's verify page | An injected script cannot run or load from another site. The Agent session token (7 days) sits in `localStorage`, which any script on the page can read |
| `Strict-Transport-Security` | `max-age=31536000` | One year, this host only. It takes effect over HTTPS, so it does nothing on `http://localhost`. Once a browser has seen it, plain HTTP for this host is refused for a year |
| `Permissions-Policy` | `microphone=(self)`, camera, location and payment off | The Agent's voice button needs the microphone on this origin only |
| `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` | `SAMEORIGIN`, `nosniff`, `strict-origin-when-cross-origin` | Older, kept |

What the policy does **not** do: `connect-src` is open to every https and wss host, because the RPC endpoints are set at run time (`VITE_RPC_URL_*`, the public Arc endpoints, the other chains the bridge reads) and WalletConnect needs its relay. A script that did run could still send data out; `script-src 'self'` is what keeps one from running. The page can be made stricter with a second policy, written at container start and **off by default** (below).

**Strict `connect-src` (opt-in, M3-10).** `CSP_CONNECT_MODE` on the `web` service takes `off` (default: nothing changes), `report` or `enforce`. `deploy/41-csp-connect.sh` writes `/etc/nginx/csp-connect.conf`, which `security-headers.conf` includes, with one extra header that holds `connect-src 'self'` and the hosts the app connects to: `Content-Security-Policy-Report-Only` in `report` (the browser allows everything and logs each miss as a violation in the console) or `Content-Security-Policy` in `enforce` (a browser applies every policy it is sent, so the narrower one wins and the page can only get stricter). The list is the origins known when the image is built (`scripts/csp-hosts.ts`: the RPC endpoints of every chain in the chain facts and of the viem default of every chain in the wagmi config, Coinbase, Circle's passkey transport, WalletConnect), the origins of `VITE_RPC_URL_ARC_TESTNET`, `VITE_RPC_URL_ARC` and `VITE_CIRCLE_CLIENT_URL` (path and key dropped), and `CSP_CONNECT_EXTRA` (origins separated by spaces or commas, for a host the list does not know). A value that is not a plain `http(s)` or `ws(s)` origin is skipped with a line in the container log (never the value) and never stops the container. `tests/csp-hosts.test.ts` fails when the source gains a host the list does not know, or when an upgrade of the WalletConnect or Reown packages names a new service host. The script also touches `index.html` on every start: a browser that revalidates a cached page keeps the headers of the stored copy that the 304 answer does not repeat (seen here: after `enforce` was replaced by `off`, the cached page still carried the old policy), so without a new ETag a rollback would not reach returning visitors.

Turn it on in this order: `report`, then use the live site (connect each wallet type, trade, bridge a deposit and a withdrawal), read the browser console for violations, add what is missing to `CSP_CONNECT_EXTRA`, and only then `enforce`. Checked on 2026-12-20 in the built image and a browser, in `report` and `enforce`: Markets, Trade (Coinbase prices, the API's RPC proxy), Dashboard, Agent, Bridge and Settings load with no violation; the WalletConnect dialog opens and loads its wallet list with no violation (hosts seen: `pulse.walletconnect.org`, `api.web3modal.org`); a fetch and a WebSocket to an unlisted host are blocked under `enforce`. **Not run**, which is why it is not the default: a connected wallet of any kind, the passkey wallet, a bridge deposit or withdrawal, a read that falls back to the providers directly (every RPC read here went through the proxy), mainnet.

Third-party features: the Geist and Geist Mono fonts come from Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`) and the wallet dialog uses WalletConnect (`*.walletconnect.com` and `.org`, over https and wss). To add another host (a new analytics script, a new frame), add it to `deploy/security-headers.conf` and rebuild the web image; the header must stay on one line.

## Configuration reference

Secrets stay on the backend and never carry a `VITE_` prefix: `VITE_` values are public and end up in the page. Never commit `.env`. `.env.example` is the authoritative list; the tables below add defaults and meaning. A "Compose" note means the value `docker-compose.yml` passes when the variable is unset.

### Public values (`web` service, read at container start)

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_DEFAULT_NETWORK` | `arc-testnet` | `arc` or `arc-testnet`: what a first-time visitor opens on. A visitor's own choice wins |
| `VITE_ORDERS_ADDRESS_ARC_TESTNET`, `VITE_ORDERS_ADDRESS_ARC_MAINNET` | empty | Order contract per network. The keeper and indexer also read `..._ARC` for mainnet; the `_ARC_MAINNET` name wins |
| `VITE_ORDERS_DEPLOY_TX_ARC_TESTNET`, `VITE_ORDERS_DEPLOY_TX_ARC_MAINNET` | empty | Deployment transaction; history and the indexer start at its block |
| `VITE_FORWARDER_ADDRESS_ARC_TESTNET`, `VITE_FORWARDER_ADDRESS_ARC_MAINNET` | empty | `ArcForwarder` the order contract trusts (gasless) |
| `VITE_BRIDGE_RECEIVER_ADDRESS_*`, `VITE_BRIDGE_RECEIVER_DEPLOY_TX_*` | empty | `ArcBridgeReceiver` per network. Unset: direct deposits, no fee |
| `VITE_RPC_URL_ARC_TESTNET`, `VITE_RPC_URL_ARC` | empty | Browser RPC, one URL or a comma list. Unset uses the public endpoint, which rate-limits |
| `VITE_RPC_PROXY` | on | `false` skips the API's read-only RPC proxy and goes to the providers |
| `VITE_SWAP_TARGETS_ARC` | empty | Extra reviewed routers the browser may swap through on mainnet |
| `VITE_CIRCLE_CLIENT_KEY`, `VITE_CIRCLE_CLIENT_URL`, `VITE_CIRCLE_SPONSOR_GAS` | empty | Circle passkey wallet. Off without the key. Sponsoring is on for testnet by default and needs a Gas Station policy on mainnet. See [api-keys.md](api-keys.md) |
| `VITE_WALLETCONNECT_PROJECT_ID` | empty | Adds WalletConnect to the connect dialog |
| `CSP_CONNECT_MODE`, `CSP_CONNECT_EXTRA` | `off`, empty | Strict `connect-src` for the browser: `off`, `report` or `enforce`, plus extra origins (see "Security headers"). Not `VITE_`: it is read by the nginx start script, not the app |
| `VITE_SOCIAL_X`, `VITE_SOCIAL_DISCORD`, `VITE_SOCIAL_TELEGRAM`, `VITE_SOCIAL_GITHUB`, `VITE_DOCS_URL`, `VITE_SUPPORT_URL`, `VITE_TERMS_URL`, `VITE_PRIVACY_URL` | empty | Footer links (https only). A link shows only when set |

### API (`api` service)

| Variable | Default | Purpose |
| --- | --- | --- |
| `ROLE` | `all` | `all` (one process with keeper and indexer for one network) or `api` |
| `API_PORT` | `3001` | Listen port |
| `API_NETWORKS` | `arc-testnet,arc` | Networks the API answers for |
| `ADMIN_TOKEN` | none (Compose: required) | Bearer token for `/metrics`, detailed `/health` and admin routes. Unset means loopback-only. 24+ characters |
| `PLATFORM_ADMIN_ADDRESSES` | none | Wallets that may sign in to `/admin`. Invalid entries are ignored and logged. Not the contract owner |
| `SECRETS_ENCRYPTION_KEY` | none | 16+ characters. Turns on saving API keys from the admin page, AES-256-GCM in `DATA_DIR/secrets.json`. Losing it means entering the keys again |
| `DATA_DIR` | `./data` | Folder for `secrets.json`, `agent-llm.json`, `admin-settings.json`, `user-sessions.json`. Compose mounts `api-data` at `/app/data` |
| `ALLOWED_ORIGINS` | empty | Browser origins allowed to call `/price`, `/quote`, `/wallet/event` and the sign-in routes, and the sites a sign-in message may name. Empty turns the origin gate off and limits the admin wallet sign-in to a local host ([admin-panel.md](admin-panel.md), The sign-in message). Set it on any public host |
| `TRUSTED_PROXY_HOPS` | `0` (Compose: `2`) | Proxies in front of the API. `0` ignores `x-forwarded-for`. Coolify proxy plus nginx is 2; add 1 behind Cloudflare |
| `RATE_LIMIT_SCALE` | `1` | Multiplier for per-client rate limits ([backend-api.md](backend-api.md)) |
| `HTTP_IDLE_TIMEOUT_S` | `90` | Idle connection timeout. Bun defaults to 10, which cuts off streamed model answers. nginx waits 75 s on `/api` |
| `MAX_REQUEST_BODY_BYTES` | `4194304` | Largest request body (between 64 KB and 32 MB). A voice clip is the largest real one |
| `GATEWAY_PROVIDERS` | `0x,kyber,test-router,test-router-b` | Quote providers. `0x` needs `ZEROEX_API_KEY`; `kyber` is keyless; `test-router*` answer on testnet only |
| `ZEROEX_API_KEY` | none | Adds 0x on mainnet. 0x does not support testnet |
| `GATEWAY_TIMEOUT_MS`, `GATEWAY_BREAKER_THRESHOLD`, `GATEWAY_BREAKER_COOLDOWN_MS` | `4000`, `3`, `30000` | Per-provider time limit; failures that open a breaker and how long it stays open |
| `GATEWAY_SIMULATE` | on | `false` skips the `eth_call` check of firm quotes |
| `UPSTREAM_BUDGET_PER_MIN` | `600` | Requests this process sends to each quote provider per minute |
| `PRICE_CACHE_TTL_MS` | `4000` | Identical `/price` requests share one upstream call |
| `KYBER_CLIENT_ID`, `KYBER_ROUTER_ALLOWLIST` | `arc-terminal`, KyberSwap router `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5` | Client id header; routers accepted from KyberSwap |
| `PLATFORM_FEE_BPS`, `PLATFORM_FEE_RECIPIENT` | `0`, none | Swap fee (max 100 = 1%) and where the aggregator pays it. An invalid pair turns the fee off and logs a warning |
| `GECKO_CALLS_PER_MIN` | `24` | GeckoTerminal budget shared by Markets, sparklines and the Trade chart (the chart reserves 8). The free tier allows about 30. DexScreener and GeckoTerminal need no key |
| `HISTORY_CACHE_MS`, `PNL_CACHE_MS` | `5000`, `10000` | Shared caches of the trade log and profit-and-loss summary |
| `USER_SESSION_TTL_HOURS` | `168` | Agent wallet sign-in lifetime |
| `ALERT_WEBHOOK_URL` | none | Receives `{"text": "..."}` for alerts (deduplicated, secrets redacted). See Alerts below |
| `ALERT_PREFIX` | `tactora` | The word in square brackets that starts every alert text. Set `arc-terminal` to keep routing rules written for the old text |
| `WATCHDOG_ENABLED`, `WATCHDOG_INTERVAL_MS` | `true`, `20000` | The watchdog in the API process (minimum interval 5000) |
| `WATCHDOG_LAG_BLOCKS`, `WATCHDOG_ATTENTION_MIN`, `RELAYER_MIN_BALANCE_USDC` | `200`, `5`, `1` | Indexer lag, failing-item count and relayer balance that alert |
| `DATABASE_URL` | `sqlite://./data/indexer.db` (Compose: the bundled Postgres) | SQLite file or `postgres://...` |
| `DATABASE_POOL_MAX` | `10` | Postgres pool size |
| `REDIS_URL`, `REDIS_PREFIX` | none, `tactora` | Redis enables leader election, shared sessions, shared rate limits and cache |
| `REDIS_COMMAND_TIMEOUT_MS` | `3000` | A Redis command slower than this counts as Redis not answering: the call returns "no", the connection is dropped and the next call reconnects. Without it a frozen Redis (container stopped, packets dropped) held every caller for ever |

### Agent chat model and voice (`api` service)

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY` | none | Provider keys. The admin picks provider and model in the Models tab; the choice is saved in `DATA_DIR/agent-llm.json`. Nothing configured: the Agent uses its built-in rules only |
| `AGENT_LLM_URL`, `AGENT_LLM_MODEL`, `AGENT_LLM_API_KEY` | none | Custom OpenAI-compatible endpoint, for example local Ollama |
| `AGENT_LLM_DAILY_CALLS` | `2000` | Global model calls per UTC day, one count for all replicas through Redis |
| `SHARED_SYNC_MS` | `10000` | How often an API replica looks for a key, model choice or voice switch another replica saved (at least 1000) |
| `AGENT_LLM_MAX_CONCURRENT`, `AGENT_LLM_QUEUE`, `AGENT_LLM_QUEUE_WAIT_MS` | `16`, `64`, `10000` | Calls at once, how many may wait, how long they wait |
| `AGENT_LLM_TIMEOUT_MS` | `12000` | Per-call timeout (1000 to 30000) |
| `GROQ_API_KEY` | none | Turns voice input on. Can be saved from the admin API keys tab |
| `AGENT_STT_PROVIDER`, `AGENT_STT_URL`, `AGENT_STT_MODEL` | auto | `groq`, `openai` (paid, only when named) or `off`; another Whisper-compatible endpoint and model |
| `AGENT_STT_DAILY_CALLS`, `AGENT_STT_MAX_SECONDS` | `500`, `60` | Daily clip cap (one count for all replicas), longest clip |
| `AGENT_BUDGET_WALLET_PERCENT`, `AGENT_BUDGET_ANON_PERCENT` | `10`, `25` | How the two daily caps above are shared (M3-4): one signed-in wallet may use at most this percent of the day's model calls and clips, and all callers with no sign-in together at most the second percent. A script that never signs in cannot use up the day |

### Relayer (`api` service, gasless and bridge mint)

| Variable | Default | Purpose |
| --- | --- | --- |
| `RELAYER_PRIVATE_KEY_ARC_TESTNET`, `RELAYER_PRIVATE_KEY_ARC` | none | One wallet per network, separate from the keeper and the owner, holding only gas money. `RELAYER_PRIVATE_KEY_FILE_<suffix>` reads it from a file |
| `RELAY_ENABLED` | on | `false` turns gasless off everywhere |
| `RELAY_DAILY_TX`, `RELAY_PER_WALLET_HOURLY` | `500`, `30` | Relayed transactions per network per UTC day, requests per trader per hour |
| `RELAY_PER_IP_DAILY` | a tenth of `RELAY_DAILY_TX`, at least 5 | Relayed transactions per client network (an IPv4 address or an IPv6 /64) per UTC day: the day's limit cannot be used up from one place. Needs a right `TRUSTED_PROXY_HOPS` behind a proxy |
| `RELAY_MIN_GAS_PRICE_GWEI` | `20` | Fee floor; Arc drops transactions priced below it |
| `RELAY_MAX_GAS` | `1500000` | Most gas one relayed transaction may need; a costlier request is refused |

### Keeper and indexer workers

| Variable | Default | Purpose |
| --- | --- | --- |
| `KEEPER_ENABLED` | off (Compose: `true`) | Must be `true` for the keeper to start |
| `KEEPER_NETWORK`, `INDEXER_NETWORK` | `arc-testnet` | `arc-testnet` or `arc`. Compose sets them per service |
| `KEEPER_PRIVATE_KEY_ARC_TESTNET`, `KEEPER_PRIVATE_KEY_ARC` | none | One funded wallet per network. Never the owner key, never the same key on both. Each keeper service receives only its own. `KEEPER_PRIVATE_KEY` is a testnet-only fallback. A pasted key without `0x` is accepted. `KEEPER_PRIVATE_KEY_FILE`, `..._FILE_ARC`, `..._FILE_ARC_TESTNET` read from a file |
| `KEEPER_WS_URL_ARC_TESTNET`, `KEEPER_WS_URL_ARC` | none | WebSocket RPC; new orders and DCA plans end the idle sleep early. Polling stays as the fallback |
| `KEEPER_INTERVAL_MS` | `15000` (Compose: `5000`) | Poll interval, 500 to 3,600,000 |
| `KEEPER_MIN_TICK_MS` | `1000` | Minimum gap between ticks |
| `KEEPER_MAX_ACTIONS_PER_TICK` | `25` | Cap on transactions sent per tick |
| `KEEPER_QUOTE_CONCURRENCY` | `4` | Parallel quote requests |
| `KEEPER_USE_BATCH`, `KEEPER_BATCH_MAX` | on, `10` | `executeMany` batching (2 to 50 per transaction); `false` sends one by one |
| `KEEPER_REQUIRE_PROFIT` | `true` on mainnet, `false` on testnet | Skip executions whose expected keeper fee does not cover gas. Empty means the default |
| `KEEPER_PROFIT_MARGIN_BPS`, `KEEPER_MIN_FEE_USDC_MICRO` | `0`, `0` | Extra margin over break-even; absolute minimum fee in millionths of a USDC |
| `KEEPER_MIN_GAS_PRICE_GWEI` | `20` | Fee floor |
| `KEEPER_PREFILTER`, `KEEPER_PREFILTER_BAND_BPS`, `KEEPER_FULL_SCAN_MS` | on, `50`, `300000` | Read only the orders near their trigger and the plans that are due (see "What the keeper reads" under Scaling); `KEEPER_PREFILTER=false` reads every open order every tick. The band is 0 to 5,000 bps; the full pass is 10 s to 1 h |
| `KEEPER_CONFIRM_TIMEOUT_MS` | `60000` | How long a sent transaction is waited for (1,000 to 600,000) |
| `KEEPER_REPLACE_BUMP_PERCENT` | `25` | A transaction still not in a block after that wait is sent once more with the same nonce and both fees raised by this percent, if the call would still succeed (10 to 300; `0` never replaces, the earlier behaviour). Counted as `arc_keeper_tx_total{result="replaced"}` |
| `KEEPER_BACKOFF_BASE_MS`, `KEEPER_BACKOFF_MAX_MS` | `5000`, `60000` | Per-item retry backoff. Short on purpose: a stop-loss that missed a fill may fill seconds later |
| `KEEPER_MIN_BALANCE_USDC` | `1` | The keeper alerts below this USDC balance |
| `KEEPER_ROLE`, `KEEPER_STANDBY_GRACE_MS` | `primary`, `90000` | `standby` acts only on items that stayed actionable for the grace period |
| `KEEPER_SHARD_INDEX`, `KEEPER_SHARD_COUNT` | `0`, `1` | Id sharding inside one `ROLE=all` process. **A keeper worker refuses to start with a count above 1** (it reports why in `/healthz` `startError` and the admin Workers tab), see [Scaling](#scaling) |
| `KEEPER_PARAMS_TTL_MS`, `KEEPER_BALANCE_TTL_MS` | `30000`, `30000` | How long contract parameters and the wallet balance are reused between ticks |
| `KEEPER_STATE_SNAPSHOT` | on when `REDIS_URL` is set | `false` stops the keeper saving and loading its open set, so every start reads every id from 1 |
| `KEEPER_STATE_SAVE_MS` | `30000` | How often the saved copy is written (5,000 to 3,600,000). An unchanged copy is rewritten every 6 hours |
| `KEEPER_HISTORY_CHECK_PER_TICK` | `2` | After a restore: multicalls of 100 ids per tick that re-read the whole history (0 to 50, `0` turns it off) |
| `KEEPER_REFRESH_TEST_FEEDS` | on for testnet | `false` stops the keeper re-stamping stale test feeds |
| `KEEPER_REPLICAS`, `INDEXER_REPLICAS` | `1` | Compose only. `2` gives a hot standby; one leads through the Redis lock |
| `WORKER_HEALTH_PORT` | `3002` | Port of the worker's `/healthz` |
| `WORKER_STALL_MS`, `WORKER_START_RETRY_MS` | `180000`, `15000` | Keeper: no tick finished, or one tick running, for this long ends the process (Docker restarts it). Indexer: no pass finished and no batch stored for this long. The minimum is 60 s. First retry pause for work that has not started |
| `INDEXER_ENABLED` | off (Compose: `true`) | Must be `true` for the indexer and the history endpoints to run |
| `INDEXER_INTERVAL_MS` | `5000` (Compose: `10000`) | Poll interval, at least 500 |
| `INDEXER_START_BLOCK` | deployment block | First block to scan when there is no cursor |
| `INDEXER_RESCAN_BLOCKS` | `120` | Blocks before the cursor that every pass reads again (0 to 10,000, `0` is off). Covers an RPC node that answered from behind the head. See [indexer.md](indexer.md) |
| `TESTNET_DEPLOYER_PRIVATE_KEY` | none | Throwaway Arc Testnet key for the harness scripts (`server/testnet/*`). Never a key that held real funds |

### RPC selection

Backend, in order, per chain:

0. `RPC_PRIMARY_URL_Arc_Testnet`, `RPC_PRIMARY_URL_Arc` (optional): one paid endpoint, tried first by every process, with the next entry as its fallback ([rpc-scaling.md](rpc-scaling.md#adding-alchemy-or-another-paid-endpoint-after-deployment)).
1. `RPC_URL_Arc_Testnet`, `RPC_URL_Arc`: your provider URL, or several separated by commas. Several form a pool (`server/rpc-pool.ts`): a refused request goes to the next endpoint, the refused one rests with doubling cooldowns, each role starts at a different endpoint, identical reads are merged and "already known" after a failover counts as sent. Recommended for any deployed worker.
2. The provisioned proxy (`RPC_PROXY_BASE_URL`, `RPC_PROXY_TOKEN`, `RPC_PROXY_CHAINS`) when present. It exists only inside Arc Studio.
3. The public Arc RPC from the chain facts in `src/onchain-facts.ts`.

The bridge's other chains (Ethereum, Base, ...) are read once per followed deposit, to check that the burn exists (`server/bridge-source.ts`, M3-5). They use the chain's public RPC unless `CCTP_RPC_URL_<ROUTE>` is set (`CCTP_RPC_URL_ETHEREUM_SEPOLIA`, `_BASE_SEPOLIA`, `_ARBITRUM_SEPOLIA`, `_OP_SEPOLIA`, `_ETHEREUM`, `_BASE`, `_ARBITRUM`, `_OPTIMISM`, `_POLYGON`); one URL each, not a pool. A source chain that cannot be asked only delays following a deposit (the browser still finishes it).

Browser: the API's read-only proxy (`POST /api/rpc/<network>`, shared cached answers) first, then `VITE_RPC_URL_ARC_TESTNET` or `VITE_RPC_URL_ARC`, then the public endpoint. Provider URLs can embed an API key: keep them out of `VITE_` variables and out of git. Arc lists four public endpoints per network (Circle, Blockdaemon, dRPC, QuickNode); the plan and limits are in [rpc-scaling.md](rpc-scaling.md). Public endpoint rate limits are not documented by this project: measure before relying on them.

### Frontend defaults stored in the browser

Settings are saved under `lumarc-settings-v2` (the old prefix is kept on purpose so saved settings survive the rename). Defaults: slippage 0.5% and order expiry 7 days. The contract rejects slippage outside 0.01% to 10%. Tokens per network are defined in `src/trading/networks.ts`; a token can carry orders only when the contract has an oracle feed for it.

## Health and monitoring

| Check | Command | Healthy |
| --- | --- | --- |
| API up | `curl https://<domain>/api/health` | `"ok": true`. The public view hides the keeper address, balances and raw errors |
| Detail and load | `curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<domain>/api/metrics` (add `?format=prometheus` for Prometheus text) | `keeper.lastTickMs` well below the interval; `rateLimited` near 0; cache hits dominate |
| Worker | `docker compose exec keeper-testnet bun -e "fetch('http://127.0.0.1:3002/healthz').then(r=>r.text()).then(console.log)"` | `running: true`, `leader: true` and a recent `lastTick` |
| Everything | Admin System tab and Overview problem list | No red items; the self-test passes |

Reading a worker's `/healthz`:

- `"leader": false`: a standby, normal with two replicas.
- `"degraded": "<reason>"`: the leader cannot run because of a missing key, a missing contract address or `KEEPER_ENABLED` not `true`. A restart would not help, so the container stays up and retries by itself (15 s, doubling to 5 min, with jitter). Fix the variable and run `docker compose up -d keeper-testnet`.
- HTTP 503 with `"stalled"`: a keeper whose tick has not finished for `WORKER_STALL_MS`, or an indexer that has neither finished a pass nor stored a batch for that long (a long catch-up is fine: every batch counts as movement, and so does a pass that fails, because that one alerts). The count starts when the work started, so a standby that was just elected, a resume or a restart is not judged by an old tick. The worker ends itself after three looks 20 s apart, and Docker starts a new one.
- A `/healthz` that does not answer at all, with Redis configured: Redis is frozen (the check waits `REDIS_COMMAND_TIMEOUT_MS`, then says 503 "redis does not answer").
- `"attention": [...]`: orders or DCA plans that keep failing (stale oracle, slippage, balance). They back off alone, appear as Attention needed in the admin System tab, and every other item keeps being served.

### Alerts

Alerts go to `ALERT_WEBHOOK_URL` as `{"text": "..."}` (Slack and Discord-compatible bridges accept it). Each key is sent once, repeated every 15 minutes while it stays bad, and announced again as `RESOLVED` when it clears. Secrets are redacted.

Two senders:

- **The workers and the API** alert from inside their own loops: a quote provider's breaker opening (`gateway:<id>`), an indexer failing (`indexer:<network>`), three failed keeper ticks in a row (`keeper:ticks`) and a keeper balance under `KEEPER_MIN_BALANCE_USDC` (`keeper:balance`).
- **The watchdog** (`server/watchdog.ts`) runs in the API process and alerts for what a dead process cannot report about itself. It reads the worker heartbeats from Redis (published every 5 s, expire after 30 s) and the API's own view of the relayer and RPC pools. Every 20 s it looks (`WATCHDOG_INTERVAL_MS`), and a condition must hold for a short time before it alerts, so a restart or a Redis blip is not an incident.

| Alert key | Fires when | Holds for | Do |
| --- | --- | --- | --- |
| `worker:keeper@<net>:missing`, `worker:indexer@<net>:missing` | The network has an order contract, the worker is not paused and there is no heartbeat (the container is stopped, crashed or cannot reach Redis) | 40 s | Start the container, read its logs. Alert arrives about 1 to 1.5 minutes after it stops |
| `worker:<kind>@<net>:stuck` | The leader reports but cannot work: missing key, missing contract address or work switched off. The message carries the worker's own reason | 40 s | Fix the variable, `docker compose up -d keeper-testnet` |
| `worker:<kind>@<net>:restarts` | The leader's process start time changed 3 times in 15 minutes (a crash loop, or the stall check ending the process) | at once | Read the logs of the worker container (`docker compose logs keeper-testnet`) |
| `lag:<net>` | The indexer is more than `WATCHDOG_LAG_BLOCKS` (200) blocks behind | 2 min | Check the RPC endpoints and the database |
| `attention:<net>` | At least `WATCHDOG_ATTENTION_MIN` (5) orders or DCA plans keep failing | 5 min | Open Admin, Workers: stale oracle, slippage, balance, no route |
| `relayer-gas:<net>` | The relayer wallet holds less than `RELAYER_MIN_BALANCE_USDC` (1). Gasless orders and bridge mints stop at 0.05 | at once | Fund the relayer address |
| `relayer-cap:<net>` | The relayer used 80% or more of `RELAY_DAILY_TX` today | at once | Raise `RELAY_DAILY_TX` or wait for midnight UTC |
| `rpc:<pool>` | Every endpoint of one of the API's RPC pools failed within the last 2 minutes | 40 s | Check the providers, add an endpoint to `RPC_URL_*` |
| `redis`, `database` | Redis (when configured) or the database does not answer | 40 s | Check the service. Worker alerts are paused, not cleared, while Redis is down because the heartbeats cannot be read |

`WATCHDOG_ENABLED=false` switches it off. Only one API replica looks at a time (Redis lock `watchdog`). The relayer figures are read from the replica that holds the lock, so with several API replicas the daily count is that replica's own share (see M1-8 in [implementation-tracker.md](implementation-tracker.md)).

What the watchdog cannot see:

- The API process itself being down. Put an external uptime monitor on `https://<domain>/api/health` (any free one works).
- A worker's own RPC outage. The API sees only its own pools; a keeper or indexer that cannot reach any endpoint is caught by `keeper:ticks`, `indexer:<network>` and `lag:<network>`.
- Replicas share one heartbeat key, so a standby's heartbeat can overwrite the leader's. The watchdog therefore judges a worker "stuck" or "restarting" only from the leader's heartbeat, and treats any heartbeat as proof the container is alive.

The admin Overview problem list (`findProblems`) shows the same missing-worker condition.

| Signal | Meaning | Action |
| --- | --- | --- |
| `lastTickMs` close to the interval | Keeper saturated | Raise the interval, lower the per-tick cap, add an RPC endpoint |
| `backedOff` or `attention` growing | Many items fail simulation or have no route | Check unsupported pair, size beyond liquidity, target not allowlisted, paused contract, stale feed |
| `lastError` set | Last tick failed | Read it; RPC problems usually clear on the next tick |
| `rateLimited` rising | A client exceeds limits | Look for a client loop; raise `RATE_LIMIT_SCALE` only for legitimate load |
| Keeper balance low | Cannot pay gas | Fund the keeper address (USDC is the gas token) |

## Keeper

Smart contracts cannot run themselves, so execution is permissionless: any address may call the execution functions, and the caller earns the flat USDC keeper fee. Users do not run a bot.

| Function | Purpose | Pays the caller |
| --- | --- | --- |
| `execute(id, target, data)`, `executeMany(ids, targets, datas)` | Run triggered orders through an allowlisted swap target | Yes |
| `executeDca(id, target, data)` | Run a due DCA buy | Yes |
| `expireOrder(id)` | Refund an expired open order | No |
| `activateStop(id)` | Persist that a stop-limit stop price was crossed | No |
| `pokeTrailing(id)` | Persist a new price high for a trailing stop | No |

A reverted `execute` rolls back an activation or new peak, so a trailing stop follows the market only if a keeper records highs while the price rises. The keeper (`server/keeper.ts`) does this every tick.

Tick algorithm:

1. Read `nextOrderId` and `nextDcaId`.
2. Discover ids it has not seen and read them in Multicall3 batches.
3. Refresh open items not in backoff (`getOrder` and `checkOrder`, 50 items per request) and drop closed ones.
4. Classify: expired, trailing orders above their stored peak, stop-limit orders whose stop was crossed, executable.
5. Act, up to `KEEPER_MAX_ACTIONS_PER_TICK`: maintenance first, then quotes from the gateway with bounded concurrency, take the best-ranked quote whose target the owner allowlisted, simulate by gas estimation, apply the profit gate, send with explicit nonces from the pending count and confirm in parallel (a transaction that is not mined in time is sent again once with a higher fee, `KEEPER_REPLACE_BUMP_PERCENT`). When two or more executions are ready it sends one `executeMany` (v2 and later contracts) and counts which events actually appeared.
6. Items that fail simulation, lack a route or revert back off per item (`KEEPER_BACKOFF_BASE_MS` to `KEEPER_BACKOFF_MAX_MS`) so they cannot starve healthy ones.

The keeper reads state from the contract, not from event logs. With no saved state a start rebuilds its working set from the chain by reading every id from 1; with Redis it continues from a saved copy (next section). Order claims (Redis) stop two keepers sending the same fill. Its fee accounting follows contract v3: the flat fee is paid from the USDC output of a sell and from the USDC spend of a buy or DCA purchase, and the keeper quotes the swap after the platform fee. On testnet it also re-stamps stale test feeds every ten minutes. Keys can be mounted as files; KMS or HSM signing is not built.

Failure handling:

| Situation | Result |
| --- | --- |
| No liquidity in the quote | Item backs off and is retried |
| Swap output below the floor | `execute` reverts, the order stays open, state set by maintenance calls persists |
| Target not on the allowlist | Warning, item backs off |
| RPC error | Tick fails with `lastError`; the next tick retries; the pool fails over |
| Keeper out of gas | Transactions fail; fund the address |
| Contract paused | Executions revert; cancel and refund still work |

Anyone can write another keeper: iterate ids, call `checkOrder`, request a route with the contract as taker, check `swapTargets(to)`, simulate, send `execute`, and call `pokeTrailing`, `activateStop` and `expireOrder` when due. Reason codes are in [contract-reference.md](contract-reference.md). Two keepers on different keys may compete: the first confirmed transaction wins and the other reverts at simulation without spending gas.

### Restart and takeover

The set of open orders is only in memory, and the first tick used to read `getOrder` for every id ever created: one multicall per 100 orders, paid again by every restart and by every standby that took over. With 100,000 orders that is about 1,000 multicalls before the first order is looked at.

With `REDIS_URL` set, the leader now writes a copy of its state to the key `keeper-state:<network>:<shard>of<count>` (under the Redis prefix): the two cursors (the first order id and plan id not read yet) and the ids that are open or whose read failed. It writes at most every `KEEPER_STATE_SAVE_MS`, rewrites an unchanged copy only every 6 hours so it does not expire (it lives 30 days), and tries to write once more when it stops (if the process exits first, the copy is at most one interval old). A keeper that starts loads the copy before its first tick and reads only the ids created since. The first tick then costs the open orders plus the new ids, and the log says so:

```
[keeper@arc] Restored 41 open orders and 3 DCA plans saved 12 s ago; reading only ids from 100001 (orders) and 880 (plans). The old ids are re-read in the background.
```

Why a saved copy is safe, and what stops it hiding an order:

- An order or plan never becomes open again once it left that state, so any earlier copy lists at least everything that is open now; a stale id is dropped on the first refresh. An old copy only costs more catch-up.
- A copy is written only when every id below its cursor was read (an id whose read failed is saved as open, to be read again).
- A copy is used only when it names this chain, this contract address and this shard, and every id in it is valid, below its cursor and in the shard. Anything else is ignored, the keeper reads from id 1 as before, and the log says why (`no saved state used (...)`). A cursor past the contract's own counter (a redeploy, a chain reset) is dropped and read again, with a warning.
- The copy is not trusted for good. After a restore the keeper re-reads ids 1 up to the copy's cursor, `KEEPER_HISTORY_CHECK_PER_TICK` multicalls of 100 ids per tick, behind its normal work. With the default of 2 and 100,000 orders that is about 500 ticks. Progress is in the keeper status (`historyCheck`, shown in the admin System tab and the heartbeat). When it ends the log says `history check done: N ids re-read, the saved state was complete`. If it found open orders the copy did not have, it logs a warning (`... were missing from the saved state and are now being served`) and serves them. That message means the copy was wrong, which should not happen: report it.
- A failing node during the check only pauses it (`history check paused`); orders are still served. Without Redis, or with `KEEPER_STATE_SNAPSHOT=false`, nothing is saved or loaded and a start reads every id as before.

Redis in the Compose file runs with `--appendonly yes`, so the copy survives a Redis restart. If Redis is wiped, the next start simply reads the whole history once and writes a new copy.

### Leader lease

Only the holder of the Redis lock `keeper@<network>` (or `indexer@<network>`) works. The lock lasts 30 s and the leader renews it every 10 s. The leader also works on a **lease** that ends 5 s before the lock can: if Redis has not confirmed the lock for 25 s (Redis frozen or unreachable, or the process stalled), the leader stands down on its own timer, stops its work and sends nothing more, even in the middle of a tick (the keeper checks before it claims items and before every send). A standby can only take the lock after it expired, so two workers are never leader at the same moment. The lease counts from when the confirming request was sent, not from the reply. Consequences:

- A Redis outage longer than about 25 s stops all keeping and indexing until Redis is back (about 30 s after it returns). That is the safe choice: a worker that cannot see Redis cannot know that nobody else took over. Short blips (under 25 s) change nothing.
- A leader that was told to pause or stop is not taken back into leadership by a Redis answer that arrives late.
- `tests/leader.test.ts` runs three workers through 40 simulated minutes of random cuts, slow links and hung links for many seeds and asserts that two are never leader together.

## Scaling

Numbers here are design arithmetic, not benchmarks. RPC limits differ by provider; measure before promising capacity.

| Load | Grows with | What was done |
| --- | --- | --- |
| Keeper reads | Open orders | In-memory open set, Multicall3 batches (about 50 orders per request), only new ids discovered, per-tick action cap, per-item backoff |
| Keeper actions | Triggered orders | Bounded quote concurrency, `executeMany`, gateway ranking |
| Browser reads | Open tabs | Multicall for balances and orders, history resumes from a stored block, tables paginate, shared RPC proxy cache |
| Quote traffic | Users typing | `/price` cached and coalesced per pair, per-client rate limits, upstream budget per provider |
| History | Executed fills | Indexer with paged queries (`GET /api/history`, `/activity`, `/swaps`), response cache in Redis |

Rules for replicas:

- **Keeper and indexer**: up to two replicas per network (`KEEPER_REPLICAS=2`, `INDEXER_REPLICAS=2`) as leader plus hot standby. A replica above two adds nothing, because only the lock holder works.
- **Keeper sharding** (`KEEPER_SHARD_COUNT`, `KEEPER_SHARD_INDEX`) works inside the keeper, but under `server/worker.ts` every replica of a network competes for one lock named `keeper@<network>`: only the holder works, so the orders of the other shards would never be executed. Since M1-4 a keeper worker with a shard count above 1 **refuses to start** and says why (`startError` in `/healthz`, the log, the admin Workers tab), instead of silently serving a fraction of the orders. Shards are not offered as workers: each would need its own lock, heartbeat name, key (one wallet cannot send from two processes without nonce clashes) and compose service. Use a standby for availability, and see [rpc-scaling.md](rpc-scaling.md) for the RPC budget. The in-process sharding stays for a `ROLE=all` process, one key per process.
- **API**: sessions, rate limits, the response cache, the relayer (its counters, send turn and nonce, since M1-8), the day's chat-model calls and voice clips, and what an admin saves (API keys, model choice, voice switch; since M2-5) are shared through Redis, so replicas agree and more than one is fine. What stays per replica is listed in [architecture.md](architecture.md) (State of the API replicas): the followed bridge burns, the admin log and the model usage totals. A change saved on the admin page reaches the other replicas within `SHARED_SYNC_MS`.
- **Web**: stateless; more replicas are fine.

Capacity worksheet:

1. Decide the maximum open orders N and the latency L from trigger to attempt.
2. Set `KEEPER_INTERVAL_MS` below L and check `keeper.lastTickMs` in `/metrics`.
3. Reads per tick are about `ceil(M / 50) + T + 2` multicalls, where M is the number of open orders and plans that are near their trigger or due (the others are not read, see "What the keeper reads" below) and T is the number of tokens with an open order (one price call per 100 tokens, at least one). With the filter off, M is all of them. Compare with your RPC provider's limits (see [rpc-scaling.md](rpc-scaling.md)).
4. Estimate peak triggers per tick T. Set `KEEPER_MAX_ACTIONS_PER_TICK` so the cap covers T per interval.
5. Check that the quote providers' limits cover T quotes per interval plus user price traffic.
6. Fund each keeper key with enough USDC for the gas of a full burst.

Capacity limits that remain: the keeper reads every order near its trigger each tick (M2-3; the far ones are skipped), and the first pass after a start reads every open order once; there is no open-order index by trigger price. These need code changes, and any contract change needs a new audit.

**What the keeper reads (M2-3).** Most of an order never changes (type, side, trigger prices, expiry, token), so after the first read the keeper remembers it, reads the oracle price of each token once per tick (`currentPrice`, one call per token whatever the number of orders) and reads an order again only when that price is within `KEEPER_PREFILTER_BAND_BPS` (50 = 0.5%) of its trigger or past it. This is exact, not a delay: the contract's `checkOrder` judges the trigger against the same price, so an order that is skipped would have answered "not triggered", and the contract still decides every execution. Always read: stop-limit and trailing stops (their activation and peak need poking whenever the price moves), orders of a type the keeper does not know, orders past their expiry (so `expireOrder` is sent), and orders whose token price could not be read. An active DCA plan is skipped until 10 s before its next run (that time only moves forward); a paused plan is read every tick. Every `KEEPER_FULL_SCAN_MS` (300 s) one pass reads everything, which also drops cancelled or filled orders from the set: until then the open-order count can include orders closed by their owners. `KEEPER_PREFILTER=false` returns to reading every open order every tick. Skipped items are counted in `arc_keeper_prefilter_skipped_total`.

## Day-two tasks

| Task | Steps |
| --- | --- |
| Update | Push to `main`, wait for the Images workflow, deploy in Coolify (it pulls the images). `VITE_*` changes restart `web` only; other changes restart `api` or the worker involved |
| Rotate `ADMIN_TOKEN` | Change it, redeploy `api` |
| Remove a platform admin | Remove the address from `PLATFORM_ADMIN_ADDRESSES` and restart `api`; that wallet's session ends at once |
| Rotate a keeper key | Fund the new wallet, change that network's `KEEPER_PRIVATE_KEY_*`, redeploy that keeper only. Orders are unaffected: any wallet may execute them. Sweep the old key |
| Rotate a quote or model API key | Save it in the admin API keys tab (needs `SECRETS_ENCRYPTION_KEY`) or set the env var and restart `api` |
| Restart, pause or resume a worker | Admin, System, Restart, Pause or Resume; it goes through Redis and the worker acts within seconds (a resumed leader starts its work again by itself) |
| Pause trading | Admin, Contract, Pause trading (owner wallet). Cancel and refund keep working |
| Logs | `docker compose logs -f --tail 100 keeper-testnet api`, or Coolify logs. Secrets are redacted in log lines and alerts |
| Backups | `pg-data` (history; rebuildable from the chain, slowly), `api-data` (`secrets.json`, `agent-llm.json`, `admin-settings.json`, `user-sessions.json`) and a copy of `SECRETS_ENCRYPTION_KEY` and `ADMIN_TOKEN` in a password manager. Redis holds only short-lived keys |
| Change the database schema | The schema is a list of numbered steps in `server/indexer/db.ts` (`MIGRATIONS`). Add a step at the end with the next number and never edit one that has shipped; each step runs once, the highest one that ran is stored in `meta` (`schema_version`), and on Postgres all steps of a start share one transaction and an advisory lock, so containers starting together wait for each other and a failing step undoes the ones before it. A build that finds a newer version than its own leaves the database alone (a rolling deploy or a rollback keeps working, because steps only add). `bun scripts/migrate-db.ts --check` prints the version a database is at; without `--check` it runs the missing steps and times them. Step 8 (block numbers and times to 64-bit on Postgres) rewrites two tables under a lock: it took 33 s on 1 million events and 200,000 swaps, during which the indexer cannot write and reads of those tables wait. On a large database run the script once at a quiet moment before updating the containers. Across step 8 on Postgres do not run old and new `api` replicas side by side (an old one reads the widened columns as text), and do not roll back across it |
| New contract version | The contracts are not upgradeable. Deploy the new one, point `VITE_ORDERS_ADDRESS_*` at it, and pause the old one so users cancel or let their orders fill. Keep the old address in history until users have exited |
| Static hosting | The `web` image is nginx with the built app and a fallback to `index.html`. For another host, serve the Vite build from `dist/` and forward `/api/*` to the API, stripping the prefix |

Mainnet steps (owner wallet, contract deploy, timelocked config, env, verification) are in [mainnet-runbook.md](mainnet-runbook.md).

## Incidents

| Incident | Steps |
| --- | --- |
| Suspected bad feed or hostile config | Owner calls `disableToken` or `disableSwapTarget` (instant); if needed `pause()`. Users can still cancel and refund |
| Compromised owner key | If the owner key is not compromised elsewhere, `pause()`. Queued configs are visible through `ConfigQueued`; `cancelConfig` them. Move to a new deployment |
| Compromised keeper or relayer key | The key holds only gas money and cannot take escrow. Rotate it and sweep the old one |
| Aggregator outage | Market swaps and keeper executions fail; escrowed orders stay executable later; users can cancel. The gateway skips a provider whose breaker is open |
| Stale Chainlink feed | Executions revert with `StalePrice`; orders stay open; cancel and expire still work |
| Worker not working | Read its `/healthz` and `docker compose logs`; see the health section above |

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Deploy stops at "set ADMIN_TOKEN", "set POSTGRES_PASSWORD" or "set REDIS_PASSWORD" | Required variable missing | Add it in the environment tab. Passwords use `A-Za-z0-9._~-` and 16+ characters |
| Pull fails with `denied` or `unauthorized` | The GHCR packages are private | Make both packages public or `docker login ghcr.io` with `read:packages` |
| App loads, "Quote service offline" | `api` unhealthy or `/api` not proxied | Check `api` logs and `/api/health` |
| Everyone gets 429 | `TRUSTED_PROXY_HOPS=0` behind a proxy, so all users share one address | Set it to the number of proxies (2 on Coolify) |
| Orders never fill | Keeper off, out of gas, unprofitable, or trigger not met | Admin System tab; fund the keeper; read the order's status text. Testnet: move the test price |
| Keeper log says `no saved state used` and a start takes minutes on a busy contract | Redis is unreachable, the copy expired or was wiped, or it belongs to another contract or shard | Check Redis; the keeper reads the whole history once and then saves a new copy. Nothing is lost |
| Keeper log says `were missing from the saved state` | The saved copy lacked open items (a bug, or the key was edited) | The keeper already serves them. Report it with the log line; delete the `keeper-state:*` key to start clean |
| Gasless says "This network has used its share of gasless transactions today" | One client network (address) used `RELAY_PER_IP_DAILY` sent transactions today, or `TRUSTED_PROXY_HOPS` is too low and every visitor shares one address | Raise `RELAY_PER_IP_DAILY`, or fix `TRUSTED_PROXY_HOPS`. The trader's app already falls back to a normal wallet transaction |
| Gasless says "The relayer is busy" (503) | Another replica holds the send turn for more than 20 s (a stuck RPC call), or Redis is slow | Check the RPC pool and Redis; the turn is released after 30 s by itself |
| System shows "No worker reporting" | Worker container down, or it cannot reach Redis or Postgres | `docker compose logs keeper-mainnet` (or the other three workers) |
| "Owner history needs the indexer" | `INDEXER_ENABLED` is not `true`, or still syncing | Enable it; check indexer lag |
| Token list empty on mainnet | KyberSwap registry unreachable from the server | Check outbound HTTPS from the container |
| "No oracle feed for TOKEN" | Feed not applied on the contract | Queue the feed, wait the delay, apply it |
| "Oracle price is stale" | Feed older than `maxStaleness` | Check the feed; raise staleness only if the heartbeat justifies it |
| Trailing stop sits low | Nobody called `pokeTrailing` during the rally | Run a keeper |
| "Request exceeds defined limit", wallet sends fail now and then | Public RPC rate limit | Set `VITE_RPC_URL_*` (restart `web`) and `RPC_URL_*` (`api`) to your own provider URLs |
| Transaction never appears | Fee below Arc's 20 gwei floor | Resubmit with a higher max fee |
| Wallet shows the wrong chain | Wallet on another network | Use the header network switch |
| Blank page after an env change in development | Vite needs a restart | Restart `bun run dev` |
| Something on a page is blocked and the console says "violates the following Content Security Policy directive" | A host the policy does not list (a new script, frame or font) | Add it to the matching directive in `deploy/security-headers.conf` (one line), rebuild the `web` image. Do not add `'unsafe-inline'` or `'unsafe-eval'` to `script-src` |
| Passkey login says the domain is wrong | Circle Console Allowed Domain differs from Passkey Domain Name | Set both to the live host; see [api-keys.md](api-keys.md) |
