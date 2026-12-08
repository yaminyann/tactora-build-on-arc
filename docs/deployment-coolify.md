# Deploying on Coolify (Docker Compose)

This is the production-style way to run Tactora: six containers from one repository, one domain, TLS from Coolify's proxy. It is tested on Arc Testnet. **Mainnet is not deployed by this guide**: the order contract on mainnet is yours to deploy after an audit (see [mainnet-runbook.md](mainnet-runbook.md) and [audit-2026-12-mainnet-readiness.md](audit-2026-12-mainnet-readiness.md)). Until then a mainnet deployment of the app gives market swaps only.

## What gets deployed

| Service | Image | What it does | Public? |
| --- | --- | --- | --- |
| `web` | nginx + the built frontend | Serves the app, forwards `/api/*` to `api` | Yes, port 80 behind Coolify's proxy |
| `api` | Bun (`ROLE=api`) | Quote gateway, admin API, history, token list. No keeper, no indexer | No, internal only |
| `keeper-testnet`, `keeper-mainnet` | Bun (`ROLE=keeper`) | One keeper per network. Executes orders and DCA. Each holds only its own network's wallet key (`KEEPER_PRIVATE_KEY_ARC_TESTNET`, `KEEPER_PRIVATE_KEY_ARC`) | No |
| `indexer-testnet`, `indexer-mainnet` | Bun (`ROLE=indexer`) | One indexer per network. Writes contract events to Postgres (rows carry the chain id, so one database serves both) | No |
| `postgres` | postgres:16 | History, statistics, admin events | No |
| `redis` | redis:7 | Leader locks, order claims, heartbeats, admin commands, sessions, rate limits, response cache | No |

Files: [`Dockerfile`](../Dockerfile) (targets `web` and `api`), [`docker-compose.yml`](../docker-compose.yml), [`deploy/nginx.conf`](../deploy/nginx.conf), [`scripts/coolify/gen-env.ts`](../scripts/coolify/gen-env.ts), [`scripts/coolify/preflight.ts`](../scripts/coolify/preflight.ts).

**Testnet and mainnet side by side.** Both networks run in the same stack at the same time, so you can keep testing on Arc Testnet while mainnet is live. Each has its own contract address, keeper wallet, keeper, indexer, Redis lock, heartbeat, pause flag and per-order claims. Visitors switch in the app header; the admin System tab has a Testnet/Mainnet switch. A network whose contract address is empty stays idle and says so. Updating mainnet (a new contract address, a new keeper key, restarting or pausing its workers) only touches the mainnet services and values: the testnet ones keep running with the same values. The public `VITE_*` values are read by `web` when it starts (written into `/env.js`), so changing one restarts `web` and nothing is rebuilt.

Scaling: `api` is stateless (sessions, rate limits and cache are in Redis), so it can run several replicas. The keeper and the indexer can run 2 replicas each as hot standbys (`KEEPER_REPLICAS`, `INDEXER_REPLICAS`): a Redis lock picks one leader, and a per-order claim stops two keepers filling the same order. Without `REDIS_URL` (plain `bun run server`) everything runs in one process as before. See [scaling.md](scaling.md) for keeper sharding.

> **Added 2026-12-08.** The api service also reads `GROQ_API_KEY` and `AGENT_STT_*` (the Agent microphone), `USER_SESSION_TTL_HOURS` (Agent sign-in, default seven days), `RATE_LIMIT_SCALE`, `HTTP_IDLE_TIMEOUT_S` and `GECKO_CALLS_PER_MIN` (market data budget); `TACTORA_TAG` pins both images to a build. nginx waits up to 75 s on `/api` (the model reply streams) and accepts 4 MB bodies (voice clips). The Images workflow runs on pushes to `main`; run it by hand (Actions > Images > Run workflow) for another branch.

## 1. Prepare the environment file

On your machine, in the repository:

```bash
bun install
bun run scripts/coolify/gen-env.ts --new-keeper-key
```

This writes `deploy/coolify/production.env` (git-ignored, file mode 600) containing:

- a random 64-character `ADMIN_TOKEN`, `SECRETS_ENCRYPTION_KEY`, `POSTGRES_PASSWORD` and `REDIS_PASSWORD` (hex, safe inside the connection URLs compose builds);
- two brand-new keeper wallets, one per network (`KEEPER_PRIVATE_KEY_ARC_TESTNET`, `KEEPER_PRIVATE_KEY_ARC`), and prints their addresses (testnet: fund from the faucet; mainnet: a few USDC);
- the public testnet values copied from your local `.env`;
- every other setting with a safe default and a comment.

Use `--mainnet` for mainnet defaults, `--out <file>` to choose another path, `--force` to overwrite (this rotates the admin token).

Then:

1. **Fund the keeper wallet** with a little USDC for gas (testnet: the Circle faucet; mainnet: a few USDC). Arc's gas token is USDC. The keeper earns the keeper fee back from executions.
2. Edit the file: set `ALLOWED_ORIGINS` to your public URL (for example `https://terminal.example.com`), and, if you want a swap fee, `PLATFORM_FEE_BPS` and `PLATFORM_FEE_RECIPIENT` (see [admin-guide.md](admin-guide.md)).
3. Check it:

```bash
bun run scripts/coolify/preflight.ts deploy/coolify/production.env
```

Preflight reads the same variables the compose file uses and asks the chain: RPC is the right network, the order contract has code and who owns it, the keeper wallet has gas, the keeper key is not the owner key, the platform fee settings are valid. It exits with code 1 when something must be fixed and prints warnings for the rest.

## 2. Create the resource in Coolify

1. **Project -> New resource -> Docker Compose** (from a Git repository). Point it at this repository and the branch you deploy (`main`). Base directory `/`, compose file `/docker-compose.yml`.
2. Open **Environment Variables** and use the **Developer view**. Paste the contents of `deploy/coolify/production.env`. Coolify lists every `${VARIABLE}` the compose file uses; `ADMIN_TOKEN` is required (the deploy refuses to start without it).
3. The images are built by GitHub Actions, not by Coolify. Open the repository on GitHub, Actions, Images, and wait for a green run. The first time, set both packages (`tactora-api`, `tactora-web`; your profile, Packages) to **Public** (Package settings, Danger zone, Change visibility), or run `docker login ghcr.io` on the server with a token that has `read:packages`. Pushes to `main` that change the app rebuild the images; deploy in Coolify after the run is green. Pin a version with `TACTORA_TAG=<commit sha>`.
4. Open the `web` service and set its **Domain** to your hostname with port `80`, for example `https://terminal.example.com:80`. Leave `api` without a domain.
5. Persistent storage: the compose file declares `pg-data` (Postgres), `redis-data` (Redis append-only file) and `api-data` (saved API keys and the chat model choice). Keep all three. Without `pg-data` the indexer re-reads history from the chain on every deploy.
6. **Deploy.**

Compose healthchecks decide readiness: `postgres` and `redis` first, then `api` and the four workers, then `web`.

## 3. Verify

1. Open the domain. The app loads on the network you chose in `VITE_DEFAULT_NETWORK`.
2. `https://<domain>/api/health` returns JSON with `"ok": true` and, on testnet, providers `test-router` and `test-router-b`. Keeper and indexer show `worker: true` and one leader each.
3. Open `https://<domain>/#/admin`. With no wallet, or a wallet that is not in `PLATFORM_ADMIN_ADDRESSES`, you are sent to the home page or Trade. With an admin wallet you sign one message (no gas) and the System tab shows Redis, the database, the keeper (state, wallet, gas balance, queue) and the indexer (synced block, lag), each with Restart and Pause. Contract changes need the owner wallet in the Contract tab.
4. Place a small stop-loss with test tokens (Trade -> Testnet tools -> Get tokens) and watch the keeper fill it after you move the test price. On testnet this exercises everything end to end.

## Environment reference

| Variable | Required | Purpose |
| --- | --- | --- |
| `ADMIN_TOKEN` | **Yes** | Bearer token for operator endpoints. Min 24 characters |
| `VITE_DEFAULT_NETWORK` | No (`arc-testnet`) | `arc` or `arc-testnet`. Which network a new visitor sees |
| `API_NETWORKS` | No (`arc-testnet,arc`) | Networks the API answers for. The workers always run per network; a network with no contract address idles |
| `VITE_ORDERS_ADDRESS_ARC_TESTNET`, `VITE_ORDERS_DEPLOY_TX_ARC_TESTNET` | For testnet orders | Contract and deployment transaction |
| `VITE_ORDERS_ADDRESS_ARC_MAINNET`, `VITE_ORDERS_DEPLOY_TX_ARC_MAINNET` | For mainnet orders | Set after you deploy on mainnet |
| `VITE_SWAP_TARGETS_ARC` | No | Extra reviewed routers the browser may swap through on mainnet |
| `VITE_CIRCLE_CLIENT_KEY`, `VITE_CIRCLE_CLIENT_URL`, `VITE_CIRCLE_SPONSOR_GAS` | No | Turns on the Circle passkey (fingerprint) wallet. Public (read by `web` at start). Set the Passkey Domain in the Circle Console to this site's host first; mainnet sponsoring needs a Gas Station policy. See [api-keys.md](api-keys.md) |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | **Yes** | 16+ characters from `A-Za-z0-9._~-` (they sit inside connection URLs). `POSTGRES_USER`, `POSTGRES_DB`, `REDIS_PREFIX`, `REDIS_MAXMEMORY`, `DATABASE_POOL_MAX` are optional |
| `KEEPER_REPLICAS`, `INDEXER_REPLICAS` | No (`1`) | 2 gives a hot standby. One leads (Redis lock), the other waits |
| `KEEPER_ENABLED` | No (`true`) | Turns the keeper worker on |
| `KEEPER_PRIVATE_KEY_ARC_TESTNET`, `KEEPER_PRIVATE_KEY_ARC` | Per network you run | One dedicated low-balance wallet per network. Never the owner key, never the same key on both. `KEEPER_PRIVATE_KEY` is only a fallback for testnet, never used on mainnet. Each keeper service receives only its own key |
| `KEEPER_MAX_ACTIONS_PER_TICK`, `KEEPER_MIN_BALANCE_USDC` | No (`25`, `1`) | Cap on transactions per tick; gas balance below which the keeper warns |
| `AGENT_LLM_DAILY_CALLS` | No (`2000`) | Daily cap on calls to the chat model, counted per `api` process (with N replicas the total can reach N times this). The per-client chat rate limit is shared through Redis |
| `PLATFORM_FEE_BPS`, `PLATFORM_FEE_RECIPIENT` | No (`0`) | Swap fee (max 100 = 1%) and where it is paid |
| `GATEWAY_PROVIDERS` | No | Quote providers. Default includes both testnet routers; they never answer on mainnet |
| `ZEROEX_API_KEY` | No | Adds 0x as a provider on mainnet. KyberSwap needs no key |
| `RPC_URL_Arc`, `RPC_URL_Arc_Testnet` | No | Comma-separated RPC list (pool: failover, rest after a refusal, a different starting endpoint per role). Empty uses the one public RPC. Use the lists in [rpc-scaling.md](rpc-scaling.md) |
| `KEEPER_WS_URL_ARC_TESTNET`, `KEEPER_WS_URL_ARC` | No | WebSocket RPC per network so new orders wake that network's keeper immediately |
| `INDEXER_ENABLED`, `INDEXER_INTERVAL_MS` | No | Indexer worker on by default. Compose builds `DATABASE_URL` for the bundled Postgres. For an external database set `DATABASE_URL` in the compose file yourself; a plain `bun run server` still defaults to SQLite |
| `TRUSTED_PROXY_HOPS` | No (`2`) | Proxies between the internet and `api`. Coolify's proxy + nginx = 2; add 1 behind Cloudflare |
| `ALLOWED_ORIGINS` | Recommended | Your public origin. Stops other sites using your quote service |
| `ALERT_WEBHOOK_URL` | No | Slack/Discord-style webhook for keeper and provider alerts |
| `PLATFORM_ADMIN_ADDRESSES` | Recommended | Wallets that may sign in to the Platform dashboard (statistics, users, revenue, API keys). Comma-separated. See [platform-dashboard.md](platform-dashboard.md) |
| `SECRETS_ENCRYPTION_KEY` | Recommended | 16+ random characters. Lets the dashboard save API keys, encrypted on the `api-data` volume. Runtime only. Keep a copy |
| `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY` | No | Keys for the Agent chat model. The admin then picks the model (and an optional fallback) on the Platform page. Runtime only. The choice is saved in `/app/data/agent-llm.json` on the `api-data` volume. See [api-keys.md](api-keys.md) |

Never put a secret in a `VITE_*` variable: those are public and end up in the JavaScript bundle.

## Operations

- **Update**: push to `main`, wait for the Images workflow to finish, then deploy in Coolify (it pulls the new images). Env changes to `VITE_*` restart `web` only; everything else restarts `api`.
- **Rotate the admin token**: change `ADMIN_TOKEN`, redeploy `api`.
- **Rotate a keeper key**: fund the new wallet first, change that network's `KEEPER_PRIVATE_KEY_ARC` or `_ARC_TESTNET`, redeploy that keeper service only. Orders are unaffected: any wallet may execute them.
- **Low keeper gas**: the Admin System tab shows the balance and warns under 1 USDC; `ALERT_WEBHOOK_URL` also alerts.
- **Restart or pause a worker**: Admin > System > Restart or Pause. It goes through Redis; the worker acts within a few seconds.
- **Logs**: Coolify -> the service -> Logs. Secrets are redacted from log lines and alerts.
- **Backups**: `pg-data` (history and statistics; rebuildable from the chain, slowly) and `api-data` (`secrets.json`, `agent-llm.json`). Redis holds only short-lived keys.
- **Pause in an emergency**: Admin page -> Pause trading (needs the owner wallet). Refunds and cancels keep working.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Deploy stops at "set ADMIN_TOKEN" | Required variable missing | Add it in the environment tab |
| App loads but "Quote service offline" | `api` unhealthy or `/api` not proxied | Check `api` logs and `https://<domain>/api/health` |
| Everyone gets 429 | `TRUSTED_PROXY_HOPS=0` behind the proxy, so all users share one address | Set it to `2` |
| Orders never fill | Keeper off, no gas, or unprofitable | Admin > System; fund the keeper wallet |
| Admin link missing | Connected wallet is not in `PLATFORM_ADMIN_ADDRESSES` | Add it and restart `api` |
| System shows "No worker reporting" | Worker container down, or it cannot reach Redis or Postgres | `docker compose logs keeper-mainnet` (or `keeper-testnet`, `indexer-mainnet`, `indexer-testnet`) (or `indexer-worker`) |
| Deploy stops at "set POSTGRES_PASSWORD" or "set REDIS_PASSWORD" | Required variable missing | Add it in the environment tab |
| "Owner history needs the indexer" | `INDEXER_ENABLED` is not `true` or still syncing | Enable it; check indexer lag |
| Token list empty on mainnet | KyberSwap registry unreachable from the server | Check outbound HTTPS from the container |
| Deploy log shows a build step or stops for a long time | An older compose file that builds on the server | Use the current `docker-compose.yml`: it has no `build:` section and only pulls `ghcr.io/yaminyann/tactora-api` and `tactora-web`. A pull failing with `denied` or `unauthorized` means the packages are still private (see step 3 above) |
| Browser shows "Request exceeds defined limit" or wallet sends fail intermittently | The public RPC rate-limits | Set `VITE_RPC_URL_ARC_TESTNET` / `VITE_RPC_URL_ARC` (restart `web`) and `RPC_URL_Arc_Testnet` / `RPC_URL_Arc` (`api`) to your own provider URLs. `VITE_*` takes effect after restarting `web` |
