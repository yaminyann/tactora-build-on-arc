# Implementation tracker

Single source of truth for audit follow-up. Created from the read-only audit of 2026-12-19.

- Last audited: 2026-12-19, branch `phase-3-contract-v2` at `a60ce8d`. Compared against `origin/main` at `91b0ee0`. The four untracked social-kit paths (`brand/social/v2/`, `scripts/social/capture-passkey.ts`, `scripts/social/capture-v2.ts`, `scripts/social/video/`) belong to the owner and were left alone.
- On 2026-12-19 the owner approved the cleanup and the docs reset (Milestone 0 and the documentation table). Both are committed on `chore/cleanup-docs-reset` (`ad2748b`). Milestones 1 to 3 are proposals: every row that says `PENDING` is waiting for approval and no application code was changed for them. The exception is M1-1 (alerting), which the owner picked next; it is done in the working tree and not committed.
- Status tags: `COMPLETED` (done and checked), `IN_PROGRESS` (partly done or working), `PENDING` (not started), `BLOCKED` (needs a decision or something outside the repo), `DEPRECATED` (still in the repo, to be removed or replaced).
- Owners: the three people on the project are Md Yamin Ali, Sadikul Islam and Sorforaj Ahmed. The split below is by track and the owner column is left as `assign`, because nothing in the repo says who owns what. Tracks: **C** contracts and chain, **B** backend, keepers and workers, **F** frontend and wallet, **O** release, deploy and monitoring, **D** docs and QA.

## Baseline (verified 2026-12-19)

| Check | Result | Command |
| --- | --- | --- |
| Typecheck | `COMPLETED` pass | `bun run typecheck` (`tsc` for `src`, `scripts`, `server`, `tests`) |
| Lint | `COMPLETED` pass | `bunx oxlint .` |
| Unit and integration tests | `COMPLETED` 909 pass, 14 skip, 0 fail, 63 files, 49 s (882 before M1-1; the 27 new tests are the watchdog, the pool timestamps and the missing-worker rule) | `bun test` (the 14 skips are the Redis and Postgres suites in `tests/infra.test.ts`, which need `TEST_REDIS_URL` and `TEST_DATABASE_URL`) |
| Contract tests | `COMPLETED` 277 pass, 0 fail, 16 suites | `forge test` (Foundry v1.7.1) |
| Contract size | `COMPLETED` `ArcTradeOrders` runtime 23,956 of 24,576 B (620 B margin) | `forge build --sizes` |
| Secrets in git | `COMPLETED` none found: only `.env.example` was ever added; the 64-hex strings in `tests/` match the public Anvil dev accounts 1 and 2; the rest are transaction hashes and pool ids | `git grep`, `git log --diff-filter=A` |
| Mainnet deployment | `BLOCKED` none exists (by design: the owner deploys, after an outside audit) | n/a |
| Outside audit of the contracts | `BLOCKED` none | n/a |

Test counts quoted in the history bullets of `AGENTS.md` (213, 225, 249) are point-in-time figures and are out of date; the Tech Stack lines now carry 277 Foundry and 909 bun tests. `docs/mainnet-readiness-checklist.md` (191) is deleted.

## Milestone 0: P0 fixes and cleanup

No P0 (a bug that lets someone take user funds) was found in the code that was read. That is a code review plus passing tests, not an audit.

| ID | Item | Status | Files | Owner | Verification |
| --- | --- | --- | --- | --- | --- |
| M0-1 | Local `main` is stale (`cb6d5df`); `origin/main` is at `91b0ee0` with PRs #9 to #17 merged, and `phase-3-contract-v2` is 2 commits ahead (PR #18, open, base `main`). Fast-forward the local `main`. Images build on a push to `main` (paths filter) or a manual dispatch, so nothing is wrong with the pipeline itself. | `PENDING` | local git only | O, assign | `git rev-parse main` equals `origin/main` |
| M0-2 | Pin deploys to a commit tag instead of `latest` (`TACTORA_TAG=<sha>`), and pin the Bun image (`oven/bun:1` floats while the lockfile is built with 1.3.14). | `PENDING` | `Dockerfile`, `docker-compose.yml`, `.bun-version` | O, assign | `docker compose config` shows a sha tag; a rebuild gives the same Bun version as CI |
| M0-3 | Remove the Circle "Arc Studio" scaffold cluster (Deletion Manifest B1). Done 2026-12-19: deleted `scripts/compass-deploy.ts`, `compass-deploy-helpers.ts`, `self-deploy.ts`, `fetch-abi.ts`, `contracts/script/Create2Factory.sol`, `DeployCreate2.s.sol`, `contracts/contract-metadata/`, the empty `contracts/test-integration/` and `contracts/test/.gitkeep`; removed the scripts `deploy:self`, `compass:deploy`, `fetch:abi`, the devDependencies `@circle-fin/developer-controlled-wallets` and `@circle-fin/smart-contract-platform` (`bun.lock` shrank by six lines, `bun install --frozen-lockfile` passes), the `.oxlintrc.json` ignore entry, the `tsconfig.json` exclude and the dead `stablecoin-kits-private` runner paths. Left on purpose: `foundry.toml` `[rpc_endpoints]` and `script = "contracts/script"` (harmless) and `compass` in `server/networks.ts` (a live naming key for the RPC helpers, not scaffold). | `COMPLETED` | see text | D | Typecheck, oxlint, `bun test` (882 pass), `forge build` and `forge test` (277 pass) all pass after the change |
| M0-4 | Remove `src/onchain-wait.ts` (no importer). Done. The unused exports in `src/onchain-money.ts` and `src/onchain-facts.ts` were not trimmed: both files are scaffold-supplied, imported by 40+ files, and a trim saves little against the risk. | `COMPLETED` | `src/onchain-wait.ts` | F | Typecheck and tests pass |
| M0-5 | Local scratch deletion (untracked, ignored): `console.jsonl`, `traces.jsonl`, empty `.wtcheck/`. Done. Kept: `.env`, `.env.stack`, `.env.v4`, `.bridge-fixture.json`, `powershell.cmd`, `data/`, `tactora-promo/`, `dist/`. | `COMPLETED` | repo root | D | `git status` shows no scratch files |
| M0-7 | Delete one-off capture scripts `scripts/social/capture-{agent-price,desktop,extra,retake,settings,testnet-tools}.ts` and the placeholder `.agents/skills/example/SKILL.md`. Done; `docs/social-marketing.md` now says the first capture set is in git history. | `COMPLETED` | `scripts/social/`, `.agents/` | D | `git status` shows the deletions; no remaining reference |
| M0-6 | Resolve the `AGENTS.md` conflict: it says to keep `installShareSync()` and use `buildShareLink` for every copied link, but nothing in `src/` builds a share link. | `BLOCKED` | `src/lib/share.ts`, `src/main.tsx`, `AGENTS.md` | F, assign | Owner decision (see Open Questions) |

## Milestone 1: Keepers, workers and reliability

| ID | Sev | Item | Status | Where | Owner | Test criteria |
| --- | --- | --- | --- | --- | --- | --- |
| M1-1 | P1 | Alerting had four keys only (gateway breaker, indexer failing, keeper ticks failing, keeper balance low), so a stale worker heartbeat, a crash loop, relayer gas or daily cap, every RPC endpoint failing, indexer lag and piled-up `attention` items were silent, and a stopped keeper (stop-losses not executing) never alerted because a dead process cannot alert about itself. The admin Overview missed a dead worker too: with no heartbeat the view reports it as switched off. Now a watchdog in the API process alerts for all of them. | `COMPLETED` (code and tests; not committed) | `server/watchdog.ts` (new, in the API process), `server/index.ts`, `server/admin-api.ts` (`findProblems`), `server/rpc-pool.ts`, `server/redis.ts` | B, assign | Verified 2026-12-19 with real Redis, an API process (`ROLE=api`), a keeper worker and a local webhook: the keeper killed with SIGKILL gave the alert 71 s later and the recovery message 18 s after it was started again. 27 new tests. Written up under Alerts in `docs/operations.md`. Still outside it: the API process itself being down (use an external monitor on `/api/health`), a worker's own RPC outage, and the relayer's daily count under several API replicas (M1-8). The alert prefix is still `[arc-terminal]` (M3-7) |
| M1-2 | P1 | No test imports `server/keeper.ts` (824 lines, sends real transactions), `server/worker.ts`, `server/indexer/runtime.ts` or `server/index.ts`. `tick()` is covered only by live testnet scripts that CI does not run. | `PENDING` | `server/keeper.ts`, `server/worker.ts`, `tests/` | B, assign | A test drives `tick()` with a fake client: claim, backoff, `executeMany` fallback, standby grace, allowlist block |
| M1-3 | P2 | Leader overlap. The leader stands down up to one renew interval (10 s) after its lock can expire, and while Redis is unreachable a worker claims items in its own memory. Two keepers on the same key can then send together (nonce clashes, wasted gas). The contract refuses the second fill, so funds are safe. | `PENDING` | `server/leader.ts:30,59`, `server/worker.ts:171-175` | B, assign | Fault test: cut Redis for one worker, the other takes over, at most one tx per order |
| M1-4 | P2 | `KEEPER_SHARD_*` cannot work under `worker.ts`: the lock name is `keeper@<network>` for every replica, so only one replica works and the other shards are never served. `docs/operations.md` (Scaling) now says shards cannot run as separate workers of one network, so only the code fix remains. | `PENDING` | `server/networks.ts:91`, `server/worker.ts:185`, `docs/operations.md` | B, assign | Either remove sharding from docs and env, or include the shard in the lock name and test two shards |
| M1-5 | P2 | The stall watchdog covers the keeper only. A hung indexer loop is not restarted. | `PENDING` | `server/worker.ts:207-216` | B, assign | Simulate a stuck `indexOnce`: `/healthz` returns 503 and the container restarts |
| M1-6 | P2 | Indexer can skip events if one endpoint reports the head and a lagging endpoint answers `eth_getLogs` (the pool fails over per request). The cursor then moves past blocks that were never seen. Assumption: depends on whether a lagging Arc node errors or returns an empty list for a range past its head. | `PENDING` | `server/indexer/indexer.ts:75-102`, `server/rpc-pool.ts` | B, assign | Re-scan a trailing window (for example 20 blocks) on each run; test with a fake reader that returns empty past a lower head |
| M1-7 | P2 | `ArcTradeOrders` v3/v4 is still unaudited and a keeper can pick the route inside the user's slippage band (up to `maxSlippageBps`, 1000 by default). Decide the mainnet slippage ceiling and whether to start with the keeper allowlist on. | `BLOCKED` | `contracts/ArcTradeOrders.sol` (`_orderMinOut`, `_swap`), `docs/security.md` | C, assign | Owner decision plus an outside audit |
| M1-8 | P2 | `/relay/*` state is per process (nonce queue, daily cap, per-wallet limiter, bridge watch list), but the compose file says the API is safe to scale. Two replicas on one relayer key can collide on nonces and double the cap. Documented as "run one `api` replica" in `docs/architecture.md`, `docs/operations.md` and `docs/go-live-checklist.md`; `docker-compose.yml` line 8 and `AGENTS.md` still say the API is safe to scale. Next: move the relayer to a leader-locked worker. | `PENDING` | `server/relay.ts:248-266,404`, `server/bridge-watch.ts:41`, `docker-compose.yml:8` | B, assign | Two API replicas, one relayer key, 20 parallel submits: no nonce error |
| M1-9 | P2 | Gasless daily cap (500) can be used up by many cheap wallets. | `PENDING` | `server/relay.ts` (`dailyCap`, `perWallet`) | B, assign | Per-IP and per-wallet caps in Redis; the cap cannot be drained by one IP |
| M1-10 | P3 | Keeper never replaces a stuck transaction (moves on after 60 s). Low risk on Arc (fast deterministic finality). | `PENDING` | `server/keeper.ts:703-727` | B, assign | Optional |
| M1-11 | P3 | Passkey wallet flow was never run end to end; the Circle Console needs Allowed Domain = Passkey Domain Name = the live host. | `BLOCKED` | `src/wallet/*`, Circle Console | F, assign | One real sign-up and sign-in on the live host |
| M1-12 | P3 | Agent chat model accuracy was not measured cleanly (the OpenRouter key ran out of credit). | `BLOCKED` | `scripts/eval-agent-model.ts` | B, assign | Run the eval with three models at a time |
| M1-13 | n/a | PR #18 (agent understanding, account snapshot, voice language hint). | `IN_PROGRESS` | see PR | D, assign | Review and merge |

## Milestone 2: Scaling and performance (10x to 100x)

| ID | Sev | Item | Status | Where | Owner | Test criteria |
| --- | --- | --- | --- | --- | --- | --- |
| M2-1 | P2 | Platform statistics and the per-wallet admin page load the whole events table into memory on every cache miss (20 s). Cost grows with total events. Replace with SQL aggregates or a daily summary table. | `PENDING` | `server/index.ts:867,888`, `server/platform-stats.ts` | B, assign | 1 million event rows: stats answer in under 1 s and memory stays flat |
| M2-2 | P2 | Keeper start reads every order id from 1 (`orderCursor = 1n`), so a restart or a standby takeover costs one multicall per 100 orders ever created. Persist the cursor or read the open set from the indexer. | `PENDING` | `server/keeper.ts:228-229,446-470` | B, assign | Restart with 100,000 historic orders: first tick under 10 s |
| M2-3 | P2 | One order table scan per tick for every open order (`getOrder` and `checkOrder` per id) is the keeper's main RPC cost. Add event-driven wake for price moves or tiered polling for far-from-trigger orders. | `PENDING` | `server/keeper.ts:476-535` | B, assign | RPC calls per tick stay near-flat as open orders grow 10x |
| M2-4 | P2 | `eth_getLogs` range guard in the browser RPC proxy checks hex bounds only, so `toBlock: "latest"` skips it. A visitor can send wide queries and make an endpoint's plan-limit answer mark `eth_getLogs` as skipped for 10 minutes for everyone. | `PENDING` | `server/rpc-proxy.ts:73-81`, `server/rpc-pool.ts:163-167` | B, assign | Wide query is refused with -32012 |
| M2-5 | P2 | Secrets saved from the admin page are copied into `process.env` of the replica that handled the request only. Other replicas keep the old value until restart. | `PENDING` | `server/secrets.ts:117-123` | B, assign | Save a key on replica A: replica B uses it within 30 s |
| M2-6 | P3 | `events.block_number` and `block_time` are 32-bit `integer` columns; migrations are create-if-not-exists only (no ALTER path). | `PENDING` | `server/indexer/db.ts:57-150` | B, assign | Add versioned migrations before the next schema change |
| M2-7 | P3 | `sharedAllow` does INCR then PEXPIRE as two commands; if the second fails the counter never expires. | `PENDING` | `server/redis.ts:143-151` | B, assign | One Lua script or `SET NX PX` plus `INCR` |
| M2-8 | n/a | Circuit breakers for AI-driven execution: the model only proposes a strict-grammar command, and every transaction still needs a wallet signature (`docs/agent-station.md`). Nothing to add until session keys exist. | `COMPLETED` by design | `src/trading/agent/parser.ts` | n/a | Existing tests `tests/agent*.test.ts` |

## Milestone 3: Hardening and release

| ID | Sev | Item | Status | Where | Owner | Test criteria |
| --- | --- | --- | --- | --- | --- | --- |
| M3-1 | P2 | Send a Content-Security-Policy, Permissions-Policy (microphone) and HSTS from nginx. The app keeps a 7-day agent session token in `localStorage`, so an injected script would read it. No `dangerouslySetInnerHTML` or `innerHTML` exists in `src/` today. | `PENDING` | `deploy/security-headers.conf`, `deploy/nginx.conf` | O, assign | Browser console shows no CSP violations on every page; `curl -I` shows the headers |
| M3-2 | P2 | Admin sign-in message has no domain, URI or chain, so a phishing page can have an admin sign it and replay it for an 8 hour session. Use an EIP-4361 style message and check the host. Same for the agent sign-in (lower impact: chat and strategies only). | `PENDING` | `server/admin-auth.ts:39`, `server/user-auth.ts:22` | B, assign | Signature produced for another host is refused |
| M3-3 | P3 | `/admin/auth/status` and `/admin/auth/challenge` tell anyone whether an address is a platform admin. | `PENDING` | `server/index.ts:803-813` | B, assign | Same answer for every address |
| M3-4 | P3 | Anonymous callers can use up the daily voice and chat budgets (`voiceBudget.take()` runs before the sign-in check). | `PENDING` | `server/index.ts` (`/agent/transcribe`, `/agent-chat`) | B, assign | Budget is reserved per wallet first |
| M3-5 | P3 | `/relay/watch` accepts any well-formed hash into a 2,000 item list (dropped after 3 hours if Circle never sees it). | `PENDING` | `server/bridge-watch.ts:34-65` | B, assign | Only hashes that exist on the source chain are kept |
| M3-6 | P3 | `ALLOWED_ORIGINS` is empty by default, which turns the origin gate off. Make the preflight fail on mainnet when it is empty. | `PENDING` | `docker-compose.yml:174`, `scripts/coolify/preflight.ts` | O, assign | Preflight fails with it empty |
| M3-7 | P3 | Alert text still says `[arc-terminal]`. | `PENDING` | `server/alerts.ts:26,35` | B, assign | Text says Tactora |
| M3-8 | n/a | Outside audit of `ArcTradeOrders`, `ArcForwarder`, `ArcBridgeReceiver`. | `BLOCKED` | `contracts/` | C, assign | Written audit report, findings closed |
| M3-9 | n/a | Mainnet deploy by the owner using `scripts/mainnet/deploy.ts` and the runbook. Never run from here (only a read-only dry run). | `BLOCKED` | `docs/mainnet-runbook.md` | C, assign | Runbook "Quick path" completes; preflight green |

## Documentation reset (D track)

Done 2026-12-19 (working tree, not committed): `docs/architecture.md` and `docs/operations.md` rewritten from the code, `docs/features.md` written, `README.md` and `docs/README.md` rewritten, fourteen retired docs deleted, every link repaired (a script over 32 markdown files finds none broken). The three new docs cite files, symbols and variables, carry no em dashes, and say "not verified" where a flow was never run.

| Doc | Last commit | Action | Status |
| --- | --- | --- | --- |
| `architecture.md`, `operations.md` | 2026-12-19 | Rewritten (Redis, workers, relayer, bridge, strategies, markets, per-network scoping, the per-process state that blocks scaling `api`) | `COMPLETED` |
| `features.md` | 2026-12-19 | New: implemented features, status per network, fees table, limitations (absorbs `limitations.md`) | `COMPLETED` |
| `README.md`, `docs/README.md` | 2026-12-19 | Rewritten; no "verified 2026-11-11" line; the old env table in `README.md` moved to `operations.md` | `COMPLETED` |
| `configuration.md`, `deployment.md`, `deployment-coolify.md`, `docker-deploy.md`, `scaling.md`, `automation-and-keepers.md` | n/a | Merged into `operations.md` (config, Coolify, scaling, keeper) and `architecture.md`; deleted. The old scaling roadmap items `executeMany` and paged views exist since v2, so only the open-order index and the oracle subscription remain, named in `operations.md` | `COMPLETED` |
| `limitations.md`, `admin-guide.md`, `platform-dashboard.md`, `aggregator.md` | n/a | Merged into `features.md` and `admin-panel.md` (new Contract tab, Statistics and API keys sections), then deleted | `COMPLETED` |
| `pull-requests.md` | n/a | Deleted: PRs #9 to #17 were merged | `COMPLETED` |
| `audit-2026-11-26.md`, `audit-and-roadmap-bn.md`, `mainnet-readiness-checklist.md` | n/a | Deleted. Still-open items (oracle quality, real-calldata fork test, KMS signing, plain tokens only, partial alerting) were copied to `go-live-checklist.md` section 6; `go-live-checklist.md` env rows were corrected (`KEEPER_PRIVATE_KEY_ARC`, bundled Postgres, prebuilt images) | `COMPLETED` |
| `audit-2026-12-mainnet-readiness.md`, `go-live-checklist.md`, `mainnet-runbook.md` | 2026-12-19 | Kept in place. Moving the audit to `docs/audits/` was skipped (it would change links for no gain) | `COMPLETED` |
| `admin-panel.md` | 2026-12-19 | Extended; the other kept docs (`bridge.md`, `gasless.md`, `agent-station.md`, `markets.md`, `indexer.md`, `api-keys.md`, `testnet-harness.md`) had only their links repaired | `IN_PROGRESS` |
| `backend-api.md`, `frontend.md`, `security.md`, `contract-reference.md`, `order-types.md`, `oracle-and-pricing.md`, `testing.md` | 2026-11-12 to 2026-12-08 | Links and the ConnectKit claim in `frontend.md` fixed; still to refresh: route list in `backend-api.md` (no relay, bridge, strategies, agent routes), v3/v4 functions in `contract-reference.md` and `security.md`, test counts in `testing.md`, em dashes | `PENDING` |
| `guide-bn.md` | 2026-11-13 | Owner decision: regenerate from `features.md`, or retire (still titled Lumarc) | `BLOCKED` |
| `test-reports/*.json` reruns | 2026-11-12, 2026-12-02 | Archive the six partial reruns once `test-reports/README.md` is trimmed | `PENDING` |

## `.skills` alignment

- The repo has no `.skills/` folder. The only skill folder, `.agents/skills/example/SKILL.md`, was a placeholder ("Not a real skill. Do not use.") and was deleted on 2026-12-19 (`COMPLETED`).
- The skills that apply live in the user profile, outside the repo: `antislop`, `antislop-copywriting`, `antislop-code`, `antislop-ui`, `antislop-human`, `antislop-layoutmobile`, `frontend-design`, `hallmark`.
- `AGENTS.md` has no antislop pointer block, which the antislop first-run wizard looks for. Status: `PENDING`, needs a decision on whether to add it (see Open Questions).
- The new docs (`architecture.md`, `features.md`, `operations.md`) follow `antislop-copywriting`: numbers and dates come from the code or a command, no empty vocabulary, no em dashes. Still to clean: `docs/contract-reference.md` (28 em dashes) and `docs/order-types.md` (9).

## Open questions

1. Which image tag does the live host run? The compose file defaults to `latest`, so nothing in the repo answers this. (M0-2)
2. The owner approved the cleanup and docs reset on 2026-12-19 and it is applied. Which of the three people take which track (the owner column is still `assign`)?
3. Keep or retire `src/lib/share.ts` and `installShareSync()`, which `AGENTS.md` says to keep? (M0-6)
4. Add an antislop pointer block to `AGENTS.md`, or keep it out of the repo?
5. Keep the Bengali guide, and if so regenerate it?
6. Track the 71 MB of social images in git, or move them to release assets?
