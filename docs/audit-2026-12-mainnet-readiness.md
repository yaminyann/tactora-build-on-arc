# Mainnet readiness audit (2026-12-01)

An internal review of the whole repository, done by the developer agent that also made the changes. It is **not** an external audit. The v3 order contract has not been deployed anywhere and has not been reviewed by a third party. Get an outside audit before real money goes into it. What this page records: what was found, what was changed, and what is still open.

Scope: `contracts/`, `server/`, `src/`, Docker and Coolify files, scripts, docs.

## 1. Why the admin page said "Not running"

Two causes, both fixed.

1. **Wrong process answered.** The keeper and indexer used to live inside the API process. When they were split into their own containers, the API still asked its own (idle) copy and reported "Not running". The API now reads each worker's heartbeat from Redis (`server/worker.ts`, `keeperView` and `indexerView` in `server/index.ts`). A missing heartbeat shows "No worker reporting", a lost lock shows "Standby", an operator pause shows "Paused by an operator". `listProviders` on `/health` now uses the same view.
2. **Silent misconfiguration.** A keeper with no `KEEPER_PRIVATE_KEY`, an indexer with no contract address, or a chain mismatch only logged one line. These now show in the System tab as a state plus the exact missing setting.

## 2. Findings and what was done

| # | Area | Finding | Severity | Status |
| --- | --- | --- | --- | --- |
| 1 | Contract | Fee ceilings, config delay and slippage limits were constants. A mainnet launch would need a redeploy to tune them | High (operations) | Fixed in v3: owner setters with hard ceilings. Raising a fee or lowering the delay is queued behind the timelock; lowering a fee is instant |
| 2 | Contract | No way to restrict who may execute | Medium | Fixed: optional keeper allowlist, off by default. Cancel and refund never depend on it |
| 3 | Contract | No protocol fee path | Medium | Fixed: `platformFeeBps` (max 300) paid to `treasury`, counted against the user's minimum output so it cannot break their floor |
| 4 | Contract | Min order size, DCA interval and DCA length were fixed | Low | Fixed: `setLimits` within ceilings |
| 5 | Contract | Bytecode near the size limit | Info | Fixed with `via_ir`: 23,007 of 24,576 bytes. Run `forge build --sizes` before adding code |
| 6 | Backend | Keeper and indexer ran in the API process, so scaling the API duplicated them | High | Fixed: `ROLE=api`, `ROLE=keeper`, `ROLE=indexer`. Redis leader lock per component |
| 7 | Backend | Double execution risk with more than one keeper | High | Fixed: per-order Redis claim (`SET NX PX`) on top of the leader lock. The contract also rejects an already filled order, so the worst case is a reverted transaction and wasted gas |
| 8 | Backend | Admin sessions and rate limits lived in memory, lost on restart and not shared | Medium | Fixed: Redis-backed, with an in-memory fallback when Redis is not configured |
| 9 | Backend | Cross-replica challenge replay and logout not reaching the other replica | Medium | Found by the new infra tests, fixed (the session store is authoritative) |
| 10 | Backend | SQLite only on the hot path, no migrations record | Medium | Fixed: Postgres with a pool, a versioned migration guarded by an advisory lock, indexes on `events` |
| 11 | Backend | `/health` showed the keeper wallet balance to anyone | Low | Fixed: operators only |
| 12 | Frontend | `/admin` rendered before the wallet check | High | Fixed: `AdminGate` redirects before drawing anything. The server, not the browser, decides who is an admin |
| 13 | Ops | One container, no Redis, no database service, no worker health checks | High | Fixed: six services with health checks, `restart: unless-stopped` |
| 15 | Ops | Backend assumed one network (`KEEPER_NETWORK`, `INDEXER_NETWORK`): running testnet and mainnet together meant two stacks, and a mainnet change could disturb testnet | Medium | Fixed: per-network keeper, indexer, wallet, locks, heartbeats and claims in one stack; the API and admin serve both (`server/networks.ts`) |
| 14 | Ops | `KEEPER_REQUIRE_PROFIT=` empty in compose would switch profit gating on | Low | Fixed: the line was removed |

## 3. Security review notes

- **Reentrancy.** Every state-changing external function uses `nonReentrant`. Token movement uses `SafeERC20`. State is updated before external calls.
- **Access control.** `Ownable2Step` (two-step ownership transfer, no renounce). Execution is permissionless unless the owner turns the allowlist on. Cancel, refund and withdraw are never gated by pause or by the allowlist.
- **Oracle.** Chainlink feeds with a heartbeat check, a round check and a staleness limit per token. Feeds exist on Arc mainnet only.
- **Slippage.** The order's own minimum output is enforced after the swap, and `maxSlippageBps` caps what an order may ask for. Fees are taken out of the output before that check.
- **Config changes.** Feeds and swap targets are timelocked. Disabling is instant. The keeper fee and the protocol fee drop at once but rise only through the timelock, within ceilings.
- **Router allowlist deviation.** Adding a swap router goes through the same timelock as before. Removing is instant. The brief asked for an "add" without a delay; that was not done on purpose, because an instant add lets a compromised owner key route every escrowed order through a hostile contract.
- **Admin routes.** Wallet signature, one-time challenge, 8 hour Redis session, rate limit on `/admin/auth/*`. `ADMIN_TOKEN` remains as a break-glass key and is required to start the API.
- **API.** Per-client rate limits with `x-forwarded-for` honoured only for `TRUSTED_PROXY_HOPS`. Origin allowlist for the chat and quote endpoints. Secrets saved from the dashboard are encrypted on disk and never returned.
- **Browser.** Swap calldata from the backend is decoded and compared with the request before signing (`assertSwapMatchesRequest`).

## 4. Not done, or not proven

- **No outside audit** of v3. No formal verification. The contract has **no cap on order size or total escrow**, so the first mainnet weeks carry the full exposure of whatever users deposit. Treat them as a limited beta: announce it, keep your own balance in the keeper wallet small, and know the pause procedure ([mainnet-runbook.md](mainnet-runbook.md)). A deposit cap would be a contract change and a new audit.
- **v3 is not deployed.** The Arc Testnet contract (`0xa83e...d908aa`) is still v2. The admin tab shows "older contract version" against it. The v3 setters are covered by 22 Foundry tests, not by a live deployment.
- **No mainnet fork test and no load test** were run for this change. `scripts/load-test.ts` and `scripts/fork-mainnet-test.ts` exist from earlier work; stock anvil cannot run Arc's USDC precompile, so a fork needs Arc's Foundry fork.
- **BullMQ was not added.** The work here is leader-elected polling with claims, not a job queue. The keeper's unit of work is "scan open orders and send transactions", and a queue would add a moving part without removing the lock. If you want queue semantics (retries with backoff per order across many keepers), that is a later change.
- **Passkey wallet** (Circle) has never run against a real Client Key and domain from this repository.
- **0x** needs `ZEROEX_API_KEY`. KyberSwap works without a key on mainnet.
- **Chainlink Automation** has no Arc evidence. Execution depends on your keeper, or any third party that wants the keeper fee.

## 5. Test results at the time of writing

- `forge test`: 213 passed, 0 failed (191 earlier plus 22 for v3).
- `bun test`: 255 tests. 13 of them need Redis and Postgres (`tests/infra.test.ts`) and are skipped unless `TEST_REDIS_URL` and `TEST_DATABASE_URL` are set. They pass against real servers.
- `bun run typecheck`: clean.
- Local Docker stack (`docker-compose.yml` plus `docker-compose.local.yml`): 6 services healthy, indexer on Postgres with zero lag, keeper leader running with the open orders loaded, second keeper replica took over within one lock lifetime when the first was stopped.
- Browser checks of `/admin` (`scripts/verify-admin.ts`): a visitor with no wallet and a connected non-admin wallet are both sent away before any admin text is drawn; an admin wallet gets the sign-in card, signs once, sees System, Contract and Platform, restarts a worker, survives a reload, and signs out.

## 6. Follow-up pass (2026-12-04)

Checked again, with the current code and the live testnet stack:

- `forge test` all green, `bun test` 501 pass, `tsc` clean, `oxlint` clean.
- Every page (`/trade`, `/dashboard`, `/agent`, `/settings`, `/admin`) at 1440 and 390 px loads with **no console errors, warnings or uncaught exceptions** (`scripts/audit-console.ts`).
- Real trade flows through the UI against Arc Testnet (`scripts/verify-v3.ts`): market swap, limit order, cancel with refund, DCA, and the Agent's answers all pass.
- A seeded fuzz of the chat layer (`tests/agent-fuzz.test.ts`, 4,000 random mixes plus huge and hostile inputs): nothing throws, a look-up is always read-only, and every command the chat produces passes the strict parser.
- Read again, no change needed: the keeper's send loop (explicit nonces re-read from the pending count every tick, a failed send stops the batch, claims are always released), `executeMany` (one bad item cannot block the batch), the swap fee order of operations in `_swap`, and the money math in `src/trading/math.ts`.

Found and fixed:

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| 16 | `buysForDuration` lost a buy for fractional durations (2 hours is 0.0833... days and 0.0833... x 86400 = 7199.99...), so a 2 hour plan in half-hour steps made 3 buys instead of 4 | Low | Fixed: it counts whole seconds. Test added |
| 17 | `scripts/verify-v3.ts` still looked for the old Platform tab | Info | Fixed: it reads Statistics |

Found, not a code defect:

- A developer's local `.env` can still hold an older `VITE_ORDERS_ADDRESS_ARC_TESTNET` than `src/trading/testnet-harness.json` (on this machine it was the v2 address). The order form then shows the old contract's fee text and the keeper works on that contract. Keep `.env` in step with the harness file after a redeploy.
- USDC can blocklist an address. An order whose owner is blocklisted can neither fill nor be cancelled (the refund transfer reverts); the keeper's backoff stops it from retrying every tick. This is a property of USDC, not of the contract.

## 7. Audit pass (2026-12-23)

Contracts, the relayer, the browser's swap checks and the deploy kit were reviewed again, with a mainnet fork run and a rehearsed deploy. Findings, open gates and the gated broadcast command are in [DEPLOYMENT_READINESS_REPORT.md](../DEPLOYMENT_READINESS_REPORT.md). Sections 4 and 5 above are superseded by it: a fork test now runs, and the contract has an optional escrow cap. Slither has now been run (no High or Medium left, see section 5 of that report). There is still no outside audit.
