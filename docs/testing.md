# Testing

## Commands

| Command | What it runs |
| --- | --- |
| `bun run contracts:test` | Foundry test suite for the contract |
| `bun test` | Application unit tests (`tests/trading.test.ts`) |
| `bun run check` | Lint (oxlint, type-aware) and typecheck of the app and of the server and tests |

## Contract tests

304 tests run by default, plus 14 fork tests that are skipped (2026-12-23). The table lists the original suites; `Hardening`, `Adversarial` (hostile-router invariants), `Forwarder`, `V2`, `V3`, `Config` and the bridge receiver suite have been added since.

Located in `contracts/test/`. Shared mocks in `ArcTradeMocks.sol`: configurable-decimals ERC-20, a reentrant token, a settable Chainlink-style aggregator, a swap target that behaves like AllowanceHolder, and a malicious swap target that under-delivers or spends less than the input.

| File | Count | Coverage |
| --- | --- | --- |
| `Config` | 29 | Constructor bounds, timelock queue/apply/cancel, immediate disables, keeper fee only decreasing, ownership, decimals bounds |
| `Lifecycle` | 22 | Create, cancel, expire and refund for every order type, validation reverts |
| `Execute` | 19 | Happy paths on 6, 8 and 18-decimal bases, keeper fee payout, user price floors, no leftover approvals |
| `Advanced` | 21 | Stop-limit activation persistence, trailing peak and reversal, OCO legs, preview/check views |
| `ExecRevert` | 30 | Every failure: not triggered, stale/zero/negative price, unallowlisted target, partial fill, under-delivery, zero output, expired, paused |
| `Dca` | 24 | Schedule, late execution without backfill, pause/resume/cancel, price cap, completion, fuzzed budget conservation |
| `Security` | 11 | Reentrancy through hostile tokens and hostile swap targets on all entry points |
| `Fuzz` | 9 | Price conversion against a 512-bit reference, monotonicity, round trips, trailing threshold |
| `Invariant` | 4 | Balance covers open escrow, exact equality (no stranded dust), no standing approvals, DCA accounting |

Run a subset: `forge test --match-path 'contracts/test/ArcTradeOrders.Dca.t.sol'`. Deeper fuzzing: `forge test --fuzz-runs 5000`.

What these tests do not cover: the real 0x contracts or the real USDC contract (blocklist, proxy upgrades). Real Chainlink feeds and KyberSwap are covered by the mainnet fork test below.

## Application tests

`tests/trading.test.ts` runs with Bun and covers pure logic:

- Order math matches the contract convention for 6/8/18-decimal tokens, zero-price safety, slippage floors, input parsing, DCA sizing.
- Positions: average entry, realized/unrealized PnL, partial sells, open orders excluded, unknown decimals skipped.
- Candles: 4h aggregation, SMA/EMA.
- Token formatting keeps four significant digits for small amounts and never prints `-0`; positions never go negative and sells without a tracked purchase add no phantom PnL.

`tests/fees-tokens.test.ts` covers the platform fee and the token list: fee settings fail closed (above 100 bps, missing or zero recipient, non-numeric all turn the fee off), fee amount rounding, KyberSwap fee parameters on browser quotes and none on keeper quotes, and the token registry filter (whitelisted only, no honeypot or fee-on-transfer, bad addresses and decimals dropped, text sanitised, http logos dropped, duplicates removed), caching, concurrent-load coalescing, serving the last good list when the registry fails, and no registry call for unsupported chains.
- 0x adapter: "no liquidity" never becomes a quote, firm quote parsing, server-side request validation (unsupported chains, bad amounts and addresses, slippage cap).
- Scaling helpers: cache coalescing, expiry and eviction, failures not cached, rate limiter windows, shard coverage (each id in exactly one shard), backoff growth and cap, chunking, bounded concurrency.

`tests/agent.test.ts` covers the Agent Station and settings: the command parser (every command in several spellings, `$10`, `95,000`, percentages, `all`/`half`, refusal with an example for anything unclear, one token per command), the permission gate (no grant, expiry, scopes, per-command and daily limits, auto-run only with a priced size), clamping of hand-edited permission storage, daily usage reset, and settings sanitising (legacy v1 theme, out-of-range slippage, unknown accents and sizes).

`tests/chat.test.ts` covers the built-in chat rules: token names (bitcoin, ether, solana) resolving to listed symbols, plain wording rewritten into stop-loss, take-profit, limit, OCO, trailing, DCA and market commands (every rewrite must pass the strict parser), a token amount converted to USDC with a note, missing details asked for instead of guessed, questions explained without producing an order, suggestions from holdings (with reasons, no repeat for a protected token, samples to edit without a wallet), and price formatting. `tests/agent-chat-server.test.ts` covers the optional model: off unless configured, the daily budget and its UTC reset, input validation and control-character cleanup, a prompt with no balances or address, model output parsing (code fences, invalid or chained commands dropped, garbage ignored) and the call itself against a mocked endpoint.

`tests/swap-calldata.test.ts` checks the swap calldata guard against a real captured KyberSwap quote (`tests/fixtures/`): the genuine calldata passes; a different receiver, tokens, amount, a minimum return far below the accepted slippage, unrecognised calldata and a mismatched request are all refused; a fee taken from the sell amount is accepted when the parts add up; 0x `exec` token and amount are checked. `tests/testnet-gateway.test.ts` also covers a test router that cannot pay out USDC answering "no liquidity". The latest full browser walkthrough is in [test-reports/ui-walkthrough-2026-11-26.md](test-reports/ui-walkthrough-2026-11-26.md).

`tests/market-dex.test.ts` covers the free market data: choosing the best pool by liquidity, 20-byte and 32-byte pool ids, parsing and ordering of GeckoTerminal candles, weekly bucketing, the per-minute call budget, caching and serving stale candles when the upstream fails. It uses recorded response shapes, not live calls.

`tests/agent-llm.test.ts` covers the chat model chain: config sanitising (unknown providers and bad model names dropped), keys read only from the environment and never returned, primary then fallback on error, timeout or exhausted quota, the daily budget, the legacy `AGENT_LLM_*` pair, and the cheap-model filter for OpenRouter. All calls go to a mocked endpoint.

`tests/circle-wallet.test.ts` covers the passkey wallet without a browser or a Circle key: the EIP-1193 provider (account, chain switch, `eth_sendTransaction` as a user operation with the sponsor flag, signing, unsupported methods), the mapping of a cancelled prompt to a rejected request, the Client Key and sponsor-gas settings, and the session credential. **A real passkey registration and a sponsored transaction need your Circle Client Key and domain and are not covered**; run one on testnet before release.

`tests/platform-admin.test.ts` covers the Platform dashboard backend: the admin address list, wallet sign-in (a real signature round trip through viem, a wrong signer, a replayed challenge, expiry, a wrong address, malformed signatures, session end), encrypted key storage (off without a key, ciphertext on disk, restore on removal, a wrong encryption key) and the statistics maths (USDC legs, fee estimate, ranking, empty and malformed data). The routes themselves were exercised against a running server: wrong or missing credentials get 403, a replayed signature 401, a logged-out session 403.

## Browser walkthrough (done for every release)

The Agent Station is also walked through live on Arc Testnet: help and balance, the one-time grant, a market buy, a stop-loss, a DCA plan, pause, resume and cancel of the plan, cancelling the order, refusals (unknown token, balance, stop above the price, daily limit), and "run inside limits" mode executing right after the readback.

With a funded testnet wallet (a local signing bridge on loopback, testnet key only) every feature is clicked through in the browser: market swap, stop-loss created and filled by the keeper, DCA create/pause/resume/cancel with refund, OCO create/cancel, portfolio, settings, light and dark themes, mobile width, the mainnet token picker with a live KyberSwap quote and the platform fee row (quote only, no mainnet trade), and the Admin page with the owner wallet (pause/resume, queue/cancel a router change). Docker Compose is built and started locally on a spare port and `/healthz` and `/api/health` are checked before a deployment guide is published.

## Manual and integration checks

These need a wallet or network access and are not automated:

| Check | How |
| --- | --- |
| Wallet connect and chain switch | Connect an injected wallet, switch networks in the header |
| Approve and create order | Needs an oracle feed; use your own deployment with a feed |
| Cancel and refund | Create an order, cancel it from Open orders |
| Market swap | Arc mainnet, 0x key set, small amount |
| Keeper | Run with a dedicated key against your deployment; watch `/metrics` and `/health` |
| Failure cases | Stop the backend (expect "Quote service offline"), remove the API key (expect the key notice), use testnet (expect disabled controls with reasons) |

A mainnet fork is the best place for an end-to-end rehearsal: fork Arc mainnet, deploy the contract, queue real feeds and the real AllowanceHolder, advance time past the delay, and run a keeper against real 0x quotes.

## Adding tests

- Contract: add a file under `contracts/test/` that extends the base test and reuse the mocks.
- App: add cases to `tests/trading.test.ts`. Keep tests pure; do not call live APIs from unit tests.
- Any change to math must be mirrored in both `ArcTradeOrders.sol` and `src/trading/math.ts` with a test that pins known values.

## Lint and typecheck notes

The app is checked with `tsc` and type-aware oxlint. Server and tests use Bun types and are checked by `tsconfig.server.json`, which the `typecheck` script runs after the app check. React purity rules apply: do not call `Date.now()` during render (use `useNowSeconds`) and do not set state synchronously in effects.

## Backend integration tests

`tests/server.integration.test.ts` starts the real backend as a child process (no providers, keeper or indexer, so no network) and checks the abuse controls end to end: rotating `x-forwarded-for` cannot bypass the rate limit, `/metrics` needs the operator token, public `/health` hides the keeper address, and `POST /swaps` needs a running indexer.

## Keeper and watchdog tests

`tests/keeper-tick.test.ts` drives the keeper's `tick()` (`server/keeper.ts`) against a fake chain and a fake quote source, so nothing touches a network or a key. It covers discovery (new ids, a failed read retried, shards, finished orders dropped, settings and balance read once), execution (sell, buy, DCA with the protocol and flat fee taken off the quoted amount, a reverted transaction, a refused send), items that cannot be filled (a simulation that reverts and its doubling backoff, no quote, a target the owner has not allowlisted, a fallback to the second provider, fees that would not cover gas, one unreadable order, expired orders, trailing and stop-limit maintenance, no swap provider, the per-pass cap), the keeper allowlist, `executeMany` (batching, one member skipped, fallback to single sends, batch size, v1 detection), item claims between keepers, the standby grace period, and the start-up refusals (off, no contract address, no key). The tick takes its quote source from `Ctx.quotes`, which defaults to the process-wide gateway. Breaking the nonce, the claims, the standby gate, the allowlist block, the gas padding or the failed-simulation backoff makes these tests fail. A second group starts a keeper from the saved state (100,000 orders ever created and 40 open: the first read pass makes 100,000 `getOrder` calls, a restart from the copy at most 240), checks that orders created since are found, a closed one is dropped, the history check finds an open order or paused plan the copy lacked, a cursor past the contract is dropped, a failing node pauses the check without stopping the keeper, and a keeper of another shard does not use the copy.

`tests/watchdog.test.ts` covers the alert rules with an injected clock and a fake webhook (hold times, one message per condition, the recovery message, a Redis outage leaving worker alerts as they are, a crash loop counted from the leader only). Not covered by any automated test: `server/worker.ts`, `server/indexer/runtime.ts` and the keeper's `startKeeper` loop (supervision, stall exit, event wake), and the alert path against a real Redis, which was checked by hand (see M1-1 in [implementation-tracker.md](implementation-tracker.md)).

`tests/worker-run.test.ts` covers `server/worker-run.ts`, the logic behind `server/worker.ts`, with a fake election, fake Redis calls and a manual timer: leadership starts and stops the work, a failed or unconfigured start is retried with pauses that double up to the cap (and not once leadership is gone), the heartbeat contents, pause then resume (the worker must start again), restart, a start that finishes after leadership was lost, shutdown, the stall rules and the three-strike exit, item claims in memory while Redis is down, and every branch of the `/healthz` answer. 15 deliberate breakages each fail it.

`tests/indexer.test.ts` also covers the re-read of the newest blocks (`rescanBlocks`): a fake reader whose log node stops at a lower head than the head node, with and without the re-read, the exact window, the start block and a raised one, a cursor that never moves back when a later batch fails, a head behind the cursor, bad window values and the progress calls; `tests/indexer-runtime.test.ts` covers `INDEXER_RESCAN_BLOCKS`, the `lateEvents` count and log line, and the whole path through a started indexer (17 deliberate breakages fail these two files). `tests/keeper-state.test.ts` covers `server/keeper-state.ts`: what is saved (never an empty copy, failed reads saved as open), the ways a copy is refused (another chain, contract, shard or format, bad or out-of-range ids), the restore, how often the copy is written (throttle, unchanged copy, forced write, failed write, one write at a time) and the history check arithmetic; 43 deliberate breakages of the saved-state code each fail the keeper suites. `tests/infra.test.ts` has one more Redis test for the saved copy (key per network and shard). `tests/keeper-loop.test.ts` covers the keeper loop and its supervisor (`runKeeperLoop`) with a fake tick, the alerts through a fake alerter, the saved-state hooks (restore once before the first tick, even after a crashed pass; save after each tick and on stop; a failing store is ignored), and what `startKeeper` wires up against a local JSON-RPC node that refuses every call. `tests/indexer-runtime.test.ts` covers `server/indexer/runtime.ts`: the viem readers on a fake client, the indexing loop (status, alert, recovery, stop) and the start from the environment with an in-memory database. Tests that move the clock with `setSystemTime` wait on `performance.now()`, because `Date.now()` stops after it.

`tests/relay-state.test.ts` and `tests/relay.test.ts` cover the relayer across API replicas (`server/relay-state.ts`). Two `RedisRelayState` objects on one `FakeRelayKv` (`tests/fixtures/fake-relay-kv.ts`, a stand-in with the same one-step guarantees as the Redis scripts) are two API processes on one Redis, and `fakeChain` (`tests/fixtures/fake-relay-chain.ts`) rejects a transaction whose nonce was already used and can report a transaction count that lags. They check: 20 submits at once across two replicas all sent with nonces 0 to 19 and no rejection (and that the same 20 without shared state do collide), the daily cap exact under 20 parallel requests, a cap and a network share that other replicas see, a use given back when the send fails or the simulation reverts, the network share counting an IPv6 /64 and an IPv4-mapped address as one client, a turn that never comes ending in a busy answer, a claim per burn so one deposit is minted once, and every counter falling back to the process when Redis does not answer. `tests/security.test.ts` covers `clientNetwork`. In `tests/infra.test.ts` (needs `TEST_REDIS_URL`) the Redis scripts themselves run for real: a bounded counter that lets exactly its limit through when 30 ask at once, a claim with one holder, a number that only goes up, a rate-limit counter that always has a lifetime, and two relayers on one Redis. `scripts/verify-relay-replicas.ts` is the live check on Arc Testnet (two processes, one relayer key, 20 sends at once; it spends about 0.1 testnet USDC of gas).

`tests/leader.test.ts` runs the leader election on a fake clock against a fake lock store with the semantics of the Redis locks. Each worker has its own link that the test cuts, slows down or hangs. It covers the lease (a leader stands down before its lock can expire, counted from when the request was sent), a Redis that never answers, a lock request that was cut short but took the lock, a yield while a round is in flight, and a property test: three workers, 40 simulated minutes of random cuts per seed, never two leaders at once (8 seeds in the suite; 150 more were run once when it was written).

`tests/redis-deadline.test.ts` points the Redis helpers at a fake server that answers and can be frozen: a frozen Redis gives "not answering" within `REDIS_COMMAND_TIMEOUT_MS`, the connection is dropped, the next calls fail at once, and a new connection works after the pause.

`tests/rpc-proxy.test.ts` also covers the log guard: a wide query is refused before it reaches a provider whether its end is a number, `latest` or missing (the chain head is read once through the shared cache), the edges are exact, bounds that are not numbers or `earliest`/`latest` are refused, and the filter must name at most 10 valid contract addresses.

`tests/preflight-origins.test.ts` covers the preflight's ALLOWED_ORIGINS judgement (`scripts/coolify/origins.ts`): empty is a warning on testnet and a failure once mainnet is configured, entries a browser could never match fail, plain http fails off a local host. The preflight script itself calls two public market APIs and each chain, so it is not run in `bun test`.

`tests/siwe.test.ts` covers which site a sign-in message names (`ALLOWED_ORIGINS` set or empty, Origin, Referer, Host, local hosts matched exactly), the EIP-4361 text read back with viem's parser, and that a signature made over a message naming another site or chain opens no admin session. `tests/admin-signin.integration.test.ts` starts two real backends (list set, list empty) and checks the sign-in routes: the message, the browsers turned away, a full admin sign-in with a real signature, and the agent sign-in.

`tests/rpc-batch.test.ts` pins the browser RPC batch size: 50 for the server proxy, 10 for the public endpoints (dRPC answers a larger batch with HTTP 400). A fake `fetch` receives 35 concurrent reads through `getClient` and the test checks that no request carries more than 10.

## Load test

`scripts/load-test.ts` simulates many wallets asking for prices on a few pairs and reports throughput, latency percentiles, rate-limit hits, cache hit ratio and which provider answered. Start the backend with a high `RATE_LIMIT_SCALE` (every simulated wallet shares one IP), then:

```bash
bun run scripts/load-test.ts --url http://localhost:3001 --chain 5042002 --requests 800 --wallets 80 --concurrency 40
```

Reference run on this project (local backend, Arc Testnet, public RPC): 800 requests from 80 wallets finished in 5.8 s (137 requests/s), all 200, 4 upstream lookups (99.5% cache hits), p50 under 1 ms, p95 1.8 s (cold per-wallet allowance reads), max 5.8 s. Mainnet quotes through KyberSwap: 120 requests, 2 upstream lookups, p50 307 ms. Numbers depend on your RPC and network; measure on your own setup.

## Mainnet fork test

```bash
bun run scripts/fork-mainnet-test.ts     # FORGE=/path/to/forge if forge is not on PATH
```

Fetches live KyberSwap calldata, checks the market-swap calldata with the browser's own guard, then runs `contracts/test/ArcTradeOrders.ForkMainnet.t.sol` on a fork of Arc mainnet with the real router, pools and Chainlink feeds: every order type, DCA, cancel, pause, and two refusals (a price the pools cannot pay, calldata that pays the keeper). It sends nothing and uses no key. Without `FORK_E2E=true` (which the script sets) the 14 tests are skipped, so `forge test` needs no network.

Arc's USDC moves the native coin through a precompile Foundry does not have, so the test replaces the token's code with a stand-in that reads the same native balances and records moves in storage. It does not exercise the real USDC contract.

A rehearsal of the deploy kit on a fork: run `anvil --fork-url https://rpc.mainnet.arc.io`, then `deploy.ts`, `apply-config.ts` and `verify.ts` with `MAINNET_RPC_URL`, `MAINNET_CONFIG_FILE` and `MAINNET_OUT_FILE` pointed at the fork and at throwaway files, with a throwaway key.

## Live testnet campaign

[test-reports/README.md](test-reports/README.md) holds the latest live campaign against the v2 contract on Arc Testnet: per-scenario results with transaction hashes, what was verified and what was not, and the defects it found. Scripts: `server/testnet/e2e.ts` (order types, DCA, batching), `server/testnet/e2e-security.ts` (access control, timelock, pause, oracle protection, router allowlist, failover), `server/testnet/refill-routers.ts` (top up the test routers). The test routers pay sells from their own USDC, so a full run needs a few USDC of liquidity; testnet USDC comes from a captcha-gated faucet.

## Testnet harness tests

| Suite | Where | What it covers |
| --- | --- | --- |
| Harness contract tests | `contracts/test/TestnetHarness.t.sol` (6 tests) | Faucet cap, feed set and refresh, router quote maths, and the production order contract executing a limit sell, a stop-loss and DCA buys through the test router. |
| Harness unit tests | `tests/trading.test.ts` ("testnet harness") | Deployment record is well formed, test assets are listed first and flagged, testnet uses the test router and mainnet uses 0x. |
| Live end-to-end | `server/testnet/e2e.ts` | Real transactions on Arc Testnet for every order type, cancel, expiry, DCA and a market swap, with a keeper executing. See [testnet-harness.md](testnet-harness.md). |
