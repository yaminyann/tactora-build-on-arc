# Docker deployment (VPS or local)

One compose file runs everything. Testnet and mainnet run **side by side**; a network whose contract address is not set stays idle and says so.

| Service | What it is | Health |
| --- | --- | --- |
| `web` | nginx: the app on port 80 and `/api` to the api | `GET /healthz` |
| `api` | Bun API (quote gateway, admin API, history) | `GET /health` |
| `keeper-testnet`, `keeper-mainnet` | Bun worker: sends order and DCA executions, one wallet per network | `GET :3002/healthz` |
| `indexer-testnet`, `indexer-mainnet` | Bun worker: writes contract events to Postgres | `GET :3002/healthz` |
| `postgres`, `redis` | shared database; leader locks, heartbeats, sessions, rate limits, cache | `pg_isready`, `PING` |

Every service has `restart: unless-stopped`, `init: true`, a 30 s stop grace period (a keeper gives its leader lock back on `SIGTERM`) and
rotated logs (`json-file`, 10 MB x 5 files). `depends_on` waits for healthy `postgres`, `redis` and `api`.

## Deploy in two steps

1. Fill the environment (a `.env` next to `docker-compose.yml`, or Coolify's Environment tab). Start from `.env.example` and
   `scripts/coolify/gen-env.ts`. The minimum for Arc Testnet:

   ```
   POSTGRES_PASSWORD=...  REDIS_PASSWORD=...  ADMIN_TOKEN=...
   VITE_ORDERS_ADDRESS_ARC_TESTNET=0x...      # the deployed ArcTradeOrders
   KEEPER_PRIVATE_KEY_ARC_TESTNET=0x...       # a funded keeper wallet (USDC is the gas token), never the owner key
   ```

2. Pull and start, then verify:

   ```powershell
   docker compose up -d
   docker compose ps
   ```

   Build on the server instead of pulling (needs about 3 GB of free memory for the Vite step):

   ```powershell
   docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
   ```

## Verify it is alive

```powershell
docker compose ps                                   # every service "healthy"
docker compose logs --tail 40 keeper-testnet        # "became leader", then "alive: N open orders ..."
docker compose exec keeper-testnet bun -e "fetch('http://127.0.0.1:3002/healthz').then(r=>r.text()).then(console.log)"
docker compose exec api bun -e "fetch('http://127.0.0.1:3001/health').then(r=>r.text()).then(console.log)"
```

The keeper's `/healthz` answer says what matters:

- `"running": true, "leader": true` and a recent `lastTick`: working.
- `"leader": false`: a standby (another replica holds the lock). Normal with two replicas.
- `"degraded": "<reason>"`: the keeper is leader but cannot run: a missing key (`KEEPER_PRIVATE_KEY_ARC_TESTNET`), a missing contract address
  (`VITE_ORDERS_ADDRESS_ARC_TESTNET`) or `KEEPER_ENABLED` not `true`. A restart would not fix that, so the container stays up and
  retries starting by itself (15 s, doubling to 5 min, with jitter). Fix the variable and `docker compose up -d keeper-testnet`.
- HTTP 503 with `"stalled"`: no tick finished for `WORKER_STALL_MS` (3 min). The worker also ends itself after three looks in a row, and
  Docker starts a fresh one.
- `"attention": [...]` in the status: orders or DCA plans that keep failing (stale oracle, slippage, balance). They are skipped with a growing
  pause, shown as **Attention needed** on the admin System tab, and every other item keeps being served.

## What keeps the keeper alive

- The loop restarts itself after an unexpected error (growing, jittered pause) and counts it in `loopRestarts`.
- Starting is retried; a Redis outage does not stop a leader before its lock would have expired; item claims fall back to the process
  while Redis is unreachable (the leader is the only one working then).
- A failed item backs off alone (`KEEPER_BACKOFF_BASE_MS` to `KEEPER_BACKOFF_MAX_MS`). RPC calls go through `server/rpc-pool.ts`: endpoint
  failover, doubling cooldowns, merged identical reads, safe resend of a signed transaction ("already known" counts as sent).
- Nonces are explicit (`NonceTracker`); a failed send stops the batch and the next tick re-reads the pending count.
- `SIGTERM`/`SIGINT` stop the loop, give the leader lock back and exit within 10 s, so a standby takes over at once.

## Switch to Arc Mainnet (no code change)

1. Deploy the contracts (`docs/mainnet-runbook.md`, `scripts/mainnet/`).
2. Set `VITE_ORDERS_ADDRESS_ARC_MAINNET` (and `_FORWARDER_`, `_BRIDGE_RECEIVER_`), a **separate** `KEEPER_PRIVATE_KEY_ARC`,
   `RELAYER_PRIVATE_KEY_ARC`, `RPC_URL_Arc`. Set `VITE_DEFAULT_NETWORK=arc` when mainnet should be the page people open on.
3. `docker compose up -d`. `keeper-mainnet` and `indexer-mainnet` leave idle by themselves; the testnet pair keeps running.
4. Check `docker compose logs keeper-mainnet` and the admin System tab (mainnet), then `docs/mainnet-readiness-checklist.md`.

## Logs and disk

`docker compose logs -f --tail 100 keeper-testnet api`. Each container keeps at most 5 x 10 MB of logs. Postgres, Redis and the API's
`/app/data` are named volumes (`pg-data`, `redis-data`, `api-data`): back them up before you remove them.
