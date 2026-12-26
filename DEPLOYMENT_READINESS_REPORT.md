# Deployment readiness report: Tactora on Arc mainnet

Date: 2026-12-23, updated 2026-12-24 (RPC failover, owner handoff, keeper fee, admin panel, launch defaults, live Arc Testnet run, fee-gap notice, mainnet config file, Safe rehearsal on a fork; no contract source changed). Branch: `audit/mainnet-readiness` (cut from `origin/main` at `dc3b512`). Contract and deploy-kit code as of commit `09fbd4a` (later only the config reader and the example config changed, to name unfilled caps). Later commits fix the app (live walkthrough) and add Slither annotations to two contracts: comments only, and the code fingerprints in section 7 are unchanged.

This is an internal review done by the agent that also made the fixes. It is **not an external audit**.

**Verdict: not cleared to broadcast yet.** Nothing was broadcast, no mainnet key exists in this work, and no real USDC was spent. The code gates below pass; the open gates are decisions and checks only you can close.

## 0. Go / No-Go

| Decision | Today | Why |
| --- | --- | --- |
| Send the code to an external auditor | **Go** | Tests and Slither pass, the three code fingerprints (section 7) are fixed |
| Broadcast on mainnet | **No-Go** | Boxes 0 to 6 below are yours and are open |

Before the broadcast:

- [ ] 0. **This branch is on `main` and the images are built.** Servers run prebuilt images, and `.github/workflows/images.yml` builds them from `main` only. None of this branch is on GitHub yet, so a redeploy today would run the old code. Push, merge, wait for the Images workflow, then pin `TACTORA_TAG` to the merge commit.
- [ ] 1. **External audit** of the three contracts at the exact commit; fixes re-tested; fingerprints compared again. None has been done.
- [ ] 2. **Owner is a Safe on chain 5042** (2 of 3 or better), created at app.safe.global, and it has sent one harmless transaction. Safe's hosted app serves Arc (section 2).
- [ ] 3. **`deploy/mainnet-config.json`** filled. The file now exists (git-ignored, a copy of the example, in the checkout of this branch at `.claude/worktrees/mainnet-audit`) with four values left to you: `owner`, `treasury`, `usdcEscrowCap` and cirBTC's `escrowCap`, or replace the cirBTC entry with another coin (O6). The USDC/USD and BTC/USD feeds are filled in (checked on chain and against Chainlink's directory on 2026-12-26). The dry run names each one left and stops.
- [ ] 4. **Keeper fee 0.02 USDC and minimum order 5 USDC** confirmed in that file (`keeperFlatFeeUnits: 20000`, `minOrderUsdc: "5"`). They are now the defaults of the example file and of the config reader.
- [ ] 5. **Dry run** with your config passes and its three fingerprints match section 7. Run on 2026-12-24 and again on 2026-12-26 from this checkout with these defaults and a throwaway owner: they matched (about 0.23 USDC of gas, at most 0.27).
- [ ] 6. You have read the gas estimate, the bytecode diff and the test results, you run the broadcast yourself, and the **deployer holds 2 USDC**.

After the broadcast, before users: section 11.

## 1. Gates

| Gate | State |
| --- | --- |
| Contracts build, size limit | Pass. `ArcTradeOrders` 24,240 of 24,576 B |
| `forge test` | Pass (run again 2026-12-24). 306 passed, 0 failed (plus 14 fork tests, skipped unless run through the fork script) |
| Fuzz and stateful invariants | Pass (section 4) |
| `bun test` | Pass (2026-12-24, after the last change). 1507 passed, 25 skipped (Redis and Postgres suites), 0 failed, 89 files |
| `bun run typecheck`, lint | Pass. Both TypeScript configs; oxlint without `--fix` (type-aware on `src` and `scripts`) reports nothing |
| Production build (`vite build`) | Pass. Only chunk-size warnings (some chunks are over 500 kB) |
| Fork end to end, live liquidity and feeds | Pass (run again 2026-12-24). 14 of 14 |
| Deploy dry run against real Arc mainnet | Pass (read-only) |
| Rehearsal: deploy, apply, verify on a local fork | Pass |
| Rehearsal with a 2-of-3 Safe as owner on a local fork | Pass (2026-12-24, section 6) |
| Slither 0.11.6 | Pass. 0 High, 0 Medium, 21 Low, 10 Informational. The 3 High and 7 Medium of the first run were reviewed, found safe and suppressed where they occur (section 5) |
| **External audit** | **None** |
| **Owner wallet** | **Your decision.** Use a multisig |
| Flat keeper fee and minimum order | Applied as defaults: 0.02 and 5 USDC (finding O3). **Confirm in your config** |
| RPC from environment, with failover and an optional paid primary | Pass (2026-12-24, section 2) |
| Fee change and pause rehearsed on a local fork | Pass (2026-12-24): 0.01 to 0.02 after the delay, back to 0.01 at once, pause and unpause |
| Live app walkthrough and testnet run | Watch-only walkthrough, then a signed Arc Testnet run on 2026-12-24: passed, with one behaviour to know (O17) (section 9) |

## 2. Architecture, trust boundaries, privileges

### Components

| Part | What it does |
| --- | --- |
| `ArcTradeOrders` | Holds escrow for limit, stop-loss, take-profit, stop-limit, trailing-stop and OCO orders and DCA plans; checks Chainlink prices; swaps through an allowlisted router |
| `ArcForwarder` | Gasless requests: EIP-712 signature, only create, cancel, pause and resume |
| `ArcBridgeReceiver` | Finishes a Circle CCTP V2 burn on Arc, takes the bridge fee (0 by default), pays the trader |
| Web app | Builds and checks every transaction; the wallet signs |
| `api` | Aggregator quote gateway, relayer (pays gas for signed requests and bridge mints), read-only RPC proxy, chat |
| Keeper | Sends the execution transaction when an order triggers |
| Indexer, Postgres, Redis | History, statistics, locks, sessions |
| Outside | KyberSwap, 0x, Chainlink, Circle CCTP, Circle passkey wallet |

### Trust boundaries

| Boundary | What the receiving side does not trust, and how it checks |
| --- | --- |
| API or aggregator to browser | Swap calldata. Decoded and compared with the request before signing (router, tokens, receiver, amount, minimum). Unknown shapes are refused |
| Keeper to contract | Everything. The contract checks the trigger against its own oracle, approves exactly the amount, resets the approval, and counts what it actually received |
| Router to contract | Allowlisted behind a timelock. It can pull at most the order amount and must deliver the minimum |
| Relayer to forwarder | Content. The user's signature binds sender, target, nonce, deadline and call data. The relayer only pays gas |
| Chainlink to contract | Trusted for price and trigger. Age and round are checked |
| Owner to contract | Trusted within compiled-in ceilings and the config delay (finding O2) |
| Circle attestation to receiver | Verified by Circle's `MessageTransmitterV2`; the receiver checks it is the mint recipient and only destination caller |

### Privilege matrix

| Action | Who | Delay |
| --- | --- | --- |
| Create, cancel, pause, resume own orders and DCA plans | The order's owner, directly or by signature through the forwarder | None. Creating stops while paused; cancel and refund never do |
| `execute`, `executeMany`, `executeDca` | Anyone, or only allowlisted keepers when the allowlist is on | None |
| `activateStop`, `pokeTrailing`, `expireOrder` | Anyone | None |
| Add or replace a price feed, add a router, raise a fee, shorten the delay | Owner (queue, then apply) | `configDelay`, 48 h in the plan; lapses 14 days after it is ready |
| Pause, unpause, disable a feed or router, lower fees, lengthen the delay, set treasury, limits, minimum order, escrow caps, keeper allowlist | Owner | Instant |
| Transfer ownership | Owner offers, new owner accepts. Renouncing is disabled | Two steps |
| Take a user's escrow | Nobody. No function does it; a fill must pay the user at least their minimum | |
| Bridge fee (ceiling 1%), bridge treasury, `rescue` of stray funds in the receiver | Receiver owner | Instant. A deposit never pays more than the fee it was shown |
| Forwarder | No owner. A signer can void a nonce with `invalidateNonce` | |
| Admin panel | Wallets in `PLATFORM_ADMIN_ADDRESSES`. Cannot change any contract | |
| Keeper and relayer keys | Hot wallets holding a little USDC for gas. No rights over user funds | |

No contract is a proxy, so there is no upgrade path and no storage layout to keep compatible. Replacing a contract means pausing the old one, letting users cancel, and deploying a new one.

### Owner and multisig handoff

- The constructor sets the owner of the order contract and of the bridge receiver. A wrong address cannot be corrected. Ownership can move later in two steps (`transferOwnership`, `acceptOwnership`).
- **A Safe cannot use `/admin`.** Admin sign-in accepts single-key signatures only and the Contract tab sits behind it. A Safe sends calldata from its own interface; `deploy.ts` and `apply-config.ts` print it. The runbook (section 3) said to use the Contract tab; corrected, with the pause, unpause and disable calls.
- Safe's canonical contracts (v1.3.0 and v1.4.1) are deployed on chain 5042 (code checked on-chain, and listed in `safe-deployments`).
- **Safe's hosted web app (app.safe.global) supports Arc 5042** and Arc Testnet (checked 2026-12-24: Safe's chain list returns 5042 as "Arc" with a live transaction service, `https://api.safe.global/tx-service/arc`, and Transaction Builder lists Arc). No other interface or command-line tool is needed. Two limits there: sign through a browser extension wallet (it can hold a hardware wallet; the app's direct Ledger, Trezor and WalletConnect options are switched off for Arc), and there is no transaction simulation, so compare calldata with the script's output. No Safe was created or signed with from here: rehearse on Arc Testnet first. Steps: runbook section 3.
- New guard: `deploy.ts --broadcast` refuses an owner that is not a Safe unless `MAINNET_ALLOW_NON_SAFE_OWNER=yes`.
- When the deployer is not the owner, the deploy only deploys; the setup transactions are signed by the Safe (11 in the rehearsal, with cirBTC listed and both escrow caps set), and 6 more apply the queued ones after 48 h.
- **If the web app fails you:** the runbook has a raw-call fallback (section 3): approve the hash on chain, simulate with `eth_call`, execute. It was used for every Safe call of the rehearsal.

### RPC endpoints

No contract stores an RPC address and no image holds one, so a provider can be added or swapped after the deploy with a restart.

| Consumer | Reads from | Failover |
| --- | --- | --- |
| Browser | `/api/rpc/<net>` proxy first, then `VITE_RPC_URL_ARC*` (public, written to `/env.js` at start) | Yes |
| API, quote gateway, RPC proxy, relayer, indexer | `RPC_PRIMARY_URL_Arc`, then `RPC_URL_Arc`, then the public endpoint | Yes |
| Keeper | The same, plus `KEEPER_WS_URL_ARC` to wake on new orders | Yes; the WebSocket has none, polling covers it |
| `deploy.ts`, `apply-config.ts`, `verify.ts` | `MAINNET_RPC_URL` used alone, else the server settings above | Yes |

To add Alchemy: set `RPC_PRIMARY_URL_Arc` server side and recreate `api`, `keeper-mainnet`, `indexer-mainnet` (a plain restart keeps the old environment; steps in [docs/mainnet-runbook.md](docs/mainnet-runbook.md) section 7). Never put a keyed URL in a `VITE_` setting. Alchemy's free tier serves log searches over 10 blocks only, so log reads would fall back to the public endpoints; Pay As You Go serves 10,000.

OpenZeppelin 5.6.1 provides `Ownable2Step`, `Pausable`, `ReentrancyGuard`, `SafeERC20`, `EIP712`, `SignatureChecker` and `Math`. `AccessControl` was not adopted: with 336 B of room left, role tables do not fit comfortably, and one owner held by a multisig covers the same need.

## 3. Feature coverage

| Feature | Enforced by | Main refusals | Proven by |
| --- | --- | --- | --- |
| Market buy and sell | KyberSwap or 0x (not our contract); the browser checks the calldata; the aggregator enforces the minimum | Unknown calldata, wrong receiver or token, price moved after confirmation | `tests/swap-calldata.test.ts`; fork buy and sell on live KyberSwap. 0x not exercised (no API key) |
| Limit | `ArcTradeOrders` | `NotTriggered`, `InsufficientOutput`, `OrderExpired`, `OrderNotOpen`, `OrderTooSmall` | Unit, fuzz, fork buy and sell |
| Stop-loss, take-profit, stop-limit, trailing | Same, with `activateStop` and `pokeTrailing` | Same | Unit, fork (trigger reached by mocking the feed) |
| OCO | One order with two legs: one fill closes both | `OrderNotOpen` on any second fill or cancel | Fuzz `FillsAtMostOneLegOnce`, adversarial invariant, fork both legs |
| DCA | `createDca`, `executeDca`, `pauseDca`, `resumeDca`, `cancelDca` | `DcaNotDue`, `DcaNotActive`, `PriceAboveCap`, `InvalidDca` | Fuzz of the schedule, invariants, fork |
| Strategy Builder | Off-chain: rules compile to agent commands. A one-time permission with limits and scopes, one confirmation card, the wallet signs each transaction | No permission, scope off, over a limit | `tests/agent-strategy-builder.test.ts` and related. No on-chain strategy contract exists |
| Fees and solvency | Protocol fee to treasury in USDC, flat fee to the executor | `FeeTooHigh`, `EscrowCapExceeded` | Exact-balance invariant with fees at their ceilings |

There is no order book, so there are no partial fills and no maker or taker sides: a fill swaps the whole order against aggregator liquidity or reverts (finding O4).

## 4. Tests

- `forge test`: 320 tests in 19 suites (306 run, 14 fork tests skipped), Foundry 1.7.1, solc 0.8.28, `via_ir`, 200 optimizer runs.
- Fuzz: 17 fuzz tests, run at 5,000 cases each. All pass.
- Invariants: `Adversarial` suite, 4 invariants, 96 runs of depth 320 (30,720 calls each), with a hostile router, a re-entering router, theft attempts, double-fill detection, fees at their ceilings, and a final unwind with the contract paused and tokens disabled that must leave zero balances. `Invariant` suite, 4 invariants, 64 runs of depth 120.
- The one accounting identity: contract balance of each token equals the open escrow of that token, exactly.

## 5. Static analysis

Slither 0.11.6 (102 detectors), with `slither.config.json` in the repo root. It covers the three contracts that go to mainnet; tests, scripts, testnet-only contracts and dependencies are filtered out.

```bash
python -m venv .scratch/slither/venv && .scratch/slither/venv/Scripts/pip install slither-analyzer
PATH="$HOME/.foundry-v1.7.1:$PWD/.scratch/slither/venv/Scripts:$PATH" slither .
```

Solidity files are pinned to LF line endings (`.gitattributes`). With CRLF on Windows, Slither maps findings to the wrong lines and ignores the suppression comments.

| Run | High | Medium | Low | Informational |
| --- | --- | --- | --- | --- |
| First | 3 | 7 | 21 | 10 |
| Now | 0 | 0 | 21 | 10 |

No High or Medium needed a logic change. Each is suppressed with a `slither-disable-next-line` comment that states the reason. Read these yourself or give them to the auditor: a suppression records a judgement, it does not prove it.

### High and Medium, reviewed and suppressed

| Finding | Where | Why it is safe |
| --- | --- | --- |
| `reentrancy-balance` (High, 2) | `ArcTradeOrders._swap` | Balance differences around the router call are how the fill is measured. Every path into `_swap`, and into any other token movement, starts in a `nonReentrant` function (`executeFor` is self-only). Tests: `test_Reenter_*`, adversarial invariants with a re-entering router |
| `reentrancy-balance` (High, 1) | `ArcBridgeReceiver.finish` | `finish` and `rescue`, the only token movers, are `nonReentrant`. Test: `test_rescue_cannot_run_in_the_middle_of_a_deposit` |
| `incorrect-equality` (Medium, 4) | `finish`, `_execute`, `_executeDca`, `_swap` | Two are enum comparisons. Two are refusals on an exact zero (`minted`, `net`), where a different value from a donation only takes the normal path |
| `uninitialized-local` (Medium, 2) | `answer` in `_usdPrice18`, `userPrice` in `_orderMinOut` | `answer` is set in the `try` branch and the `catch` reverts. A zero `userPrice` means the order type sets no price of its own |
| `unused-return` (Medium, 1) | `_usdPrice18` | Only `startedAt` is dropped. `updatedAt`, the round ids and the answer are all checked |

### Low, accepted

| Finding | Where | Justification |
| --- | --- | --- |
| `calls-loop` (1) | `executeMany` | Each item is a self-call in `try/catch`, so one failure does not stop the rest. The keeper chooses the batch size and pays the gas |
| `missing-zero-check` (2) | constructor `owner_`, `forwarder_` | A zero owner is refused by OpenZeppelin `Ownable`. A zero forwarder turns gasless requests off, which is a valid setting |
| `reentrancy-events` (3) | `_execute`, `_swap`, `ArcForwarder.execute` | Only event order is at stake. The first two are behind `nonReentrant`; the forwarder marks the nonce used before its external calls |
| `timestamp` (15) | `ArcTradeOrders`: `createOrder`, `activateStop`, `pokeTrailing`, `expireOrder`, `checkOrder`, `_execute`, `_executeDca`, `checkDca`, `applyConfig`, `_usdPrice18`, `_time`, `_swap`, `getOrder`, `getDca`; `ArcForwarder.execute` | Expiries, deadlines, DCA intervals, feed age and the config delay work in minutes to days, so a few seconds of block time drift does not matter. `_time` only guards a cast. The `_swap`, `getOrder` and `getDca` hits compare amounts or addresses, not time |

### Informational, accepted

| Finding | Where | Justification |
| --- | --- | --- |
| `assembly` (3) | `_swap`, `ArcForwarder.execute`, `_user` | Two pass the callee's revert data through, one reads the ERC-2771 sender suffix. All marked memory-safe |
| `cyclomatic-complexity` (3) | `_validateOrderPrices`, `_swap`, `queueParam` | Maintainability only. Splitting them costs bytecode, and 336 B are left |
| `low-level-calls` (2) | `_swap`, `ArcForwarder.execute` | The result is checked. The router call is also measured by balances; the forwarder calls only the signed target with a forwardable selector |
| `unused-state` (2) | `DEST_CALLER_OFFSET`, `MINT_RECIPIENT_OFFSET` | False positive: `finish` uses both as calldata slice offsets |

Adding the comments changes the metadata hash at the end of the bytecode, not the code. Verify the sources on the explorer from the exact commit you deploy.

## 6. Fork simulation

`bun run scripts/fork-mainnet-test.ts` (set `FORGE` if `forge` is not on PATH). It asks KyberSwap for live calldata and replays every order type on a fork of Arc mainnet with the real router, pools and feeds.

Arc's USDC moves the native coin through a precompile Foundry does not have, so the test replaces its code with a stand-in that reads the same native balances. Not proven by this: the behaviour of the real USDC contract (its blocklist, its exact gas).

Scenarios passed: market buy and sell; limit buy and sell; stop-loss; take-profit; OCO limit leg and stop leg; stop-limit; trailing stop; DCA twice; DCA cancel with refund; a limit the market cannot pay is refused; calldata that pays the keeper is refused; pause stops fills and cancel still works. The contract ended each scenario with no balance and no allowance.

| Operation | Gas inside the contract call (approximate) |
| --- | --- |
| Create order | 210,000 to 235,000 |
| Create DCA | 263,000 |
| Execute limit, stop, take-profit, OCO, trailing, stop-limit | 433,000 to 591,000 |
| Execute DCA buy | 416,000 |
| Activate stop-limit, poke trailing | 13,000 to 14,000 |
| Cancel order or DCA | 11,000 |

Add 21,000 and the calldata cost for the transaction total. The stand-in token changes the USDC part, so measure the first real fills.

`scripts/fork-mainnet-test.ts` replaces an older script that no longer compiled against the v4 contract.

### Safe rehearsal (2026-12-24)

On a local fork of Arc Mainnet (chain 5042), with throwaway keys and Safe's canonical 1.4.1 contracts already on the chain:

1. A 2-of-3 Safe was created and set as `owner` in a copy of the config. The dry run recognised it ("a Safe needing 2 of 3") and printed the three fingerprints of section 7.
2. `deploy.ts --broadcast` deployed the three contracts and printed 11 owner calls. All 11 were sent through the Safe.
3. `verify.ts` before the delay failed on 8 items, as it should (fees, feeds and routers not applied). `apply-config.ts` reported 6 changes still waiting.
4. The fork's clock was moved 48 h. The 6 changes were ready, sent through the Safe, and `verify.ts` then exited 0: "The deployment matches the configuration and this checkout."
5. The Safe paused the order contract and unpaused it.

This proves the kit and the calls with a Safe as owner. It does not prove Safe's web app, a hardware wallet, or anything on the real chain.

## 7. Cost, funding, bytecode

Dry run against `https://rpc.mainnet.arc.io`, first on 2026-12-23 and again on 2026-12-24 with the new defaults (no key, nothing sent):

| | Gas |
| --- | --- |
| `ArcForwarder` | 838,710 |
| `ArcTradeOrders` | 5,500,770 |
| `ArcBridgeReceiver` | 733,106 |
| 12 owner transactions (allowance) | 2,400,000 |

- At 25 gwei: **about 0.24 USDC, at most about 0.27 USDC** at the fee cap (2026-12-24: 0.2368 and 0.2747). An earlier run at 21.5 gwei gave 0.20 and 0.24. The dry run prints the figure for the moment you run it.
- Applying the queued settings 48 h later is 7 more small transactions.
- `forge script` without `--broadcast` gave an independent upper figure: 9.1M gas (it adds 30%) at 50 gwei, 0.46 USDC.
- **Fund the deployer with 2 USDC.** Fund the keeper and the relayer with a few USDC each, separately.

The dry run used a throwaway owner and treasury, so it proves the code and the feeds, not your values. Run it again with your `deploy/mainnet-config.json`.

### Code fingerprints

The keccak256 of each contract's runtime code with immutables blanked and compiler metadata removed. The dry run prints them; `scripts/mainnet/verify.ts` checks the chain against them. **If the dry run prints anything else, you are not deploying the reviewed code.**

| Contract | Fingerprint | Runtime size (`origin/main` to now) |
| --- | --- | --- |
| `ArcForwarder` | `0x3a21088a6e8c6bbd07b354bbd23aa3fff5004ca5d76118924bb4ed95382268ed` | 3,368 to 3,525 B |
| `ArcTradeOrders` | `0x652f5117dfe1830b40adbdae9d3333516911c4d9fe187ab31d7f628d583e8615` | 23,956 to 24,240 B |
| `ArcBridgeReceiver` | `0xb4703ba1503f3617c6f63590d37117dc200897583f8774494314e3feedf62468` | 2,488 to 2,725 B |

The source changes behind the difference: `git diff origin/main -- contracts/ArcForwarder.sol contracts/ArcTradeOrders.sol contracts/ArcBridgeReceiver.sol` (67 added, 6 removed, comments included).

### Keeper fee against gas

Execution gas measured on the fork, plus 21,000 and about 20,500 for a real KyberSwap calldata of 3 kB. Mainnet on 2026-12-24: 20 gwei base fee, `eth_gasPrice` 25 gwei, `maxFeePerGas` 29 gwei.

| Fill | Gas, about | USDC at 25 gwei | USDC at 29 gwei |
| --- | --- | --- | --- |
| DCA buy | 458,000 | 0.0114 | 0.0133 |
| Limit buy | 475,000 | 0.0119 | 0.0138 |
| Limit or other sell | 632,000 | 0.0158 | 0.0183 |
| OCO leg | 633,000 | 0.0158 | 0.0184 |

- **0.01 USDC covers none of these. 0.02 covers all**, by about 27% at 25 gwei and 9% at 29; the heaviest fill breaks even at about 31.6 gwei.
- Not covered by any fee: `activateStop` (about 0.0018 USDC), each `pokeTrailing` (about 0.0021, sent on every new high) and the relayer's gas for a gasless order (about 0.007).
- A higher flat fee needs more slippage room on small market-triggered orders (stop, take-profit, trailing, OCO): at the default 0.5% slippage, an order below about 5 USDC cannot fill with 0.02, even when the swap costs nothing. With a 0.05% to 0.10% pool fee the real floor is about 5.7 to 6.7 USDC. The order form warns about it.
- **Applied:** flat fee 0.02 USDC, minimum order 5 USDC, `KEEPER_REQUIRE_PROFIT=false` (with `true`, a gas spike would stall fills). `setMinOrderQuote` changes the minimum at once, in both directions. Arc Testnet keeps its own settings.
- The dry run warns when the fee is below the heaviest fill or the minimum order cannot fill at default slippage. With these defaults it warned about neither.

### Changing the fee after the deploy

No redeploy and no rebuild.

| Where | What |
| --- | --- |
| On chain, raise | `queueParam(4, units)`, wait `configDelay` (48 h), `applyConfig` within 14 days. It also applies to orders already open |
| On chain, lower | `setKeeperFlatFee(units)`, at once |
| On chain, related | Percentage keeper fee `queueParam(3, bps)` or `setKeeperFeeBps` (to lower); minimum order `setMinOrderQuote` (at once) |
| Fixed in the code | Ceiling 1 USDC, never more than a tenth of a swap, paid to whoever executes, in USDC |
| Off chain, required | `keeperFlatFeeUnits` in `deploy/mainnet-config.json`, or `verify.ts` reports a FAIL |
| Off chain, nothing to do | The keeper re-reads the fee every 30 s; the app reads it live |
| Off chain, optional | `KEEPER_REQUIRE_PROFIT`, `KEEPER_PROFIT_MARGIN_BPS`, `KEEPER_MIN_FEE_USDC_MICRO`, `KEEPER_MIN_GAS_PRICE_GWEI` (restart `keeper-mainnet`); any text that quotes the old figure |

## 8. Findings

### Fixed in this audit

| # | Severity | Finding | Commit |
| --- | --- | --- | --- |
| H1 | High | 0x calldata: the contract allowed to move the funds was not checked in the browser | `ecf6a97` |
| H2 | High | 0x calldata: the receiver and minimum inside the settlement payload were not checked | `ff074b6` |
| M1 | Medium | Relayer accepted a permit for any token and had no gas cap | `e5cf79a` |
| M2 | Medium | The trade panel signed a firm quote without comparing it with the one the user confirmed | `ff074b6` |
| M3 | Medium | Deploy script left the 0.10% keeper fee on when the config said 0, and would have stopped half way for a value above it | `6f94a27` |
| M4 | Medium | `apply-config` asked for a log range the public RPC refuses, so the queued settings could not be applied with it | `6f94a27` |
| M5 | Medium | A keyed primary RPC did not fail over on a free-plan log refusal or on a refused key, and no setting made it the primary; the mainnet scripts had one endpoint and printed its full URL | 2026-12-24 |
| L5 | Low | `preflight.ts` could print a full RPC URL, and `wss://` URLs were not redacted from keeper messages | 2026-12-24 |
| L1 | Low | Orders were closed after the swap rather than before it | `2acc20e` |
| L2 | Low | The treasury could be set to the contract itself | `2acc20e` |
| L3 | Low | A gasless signature could not be withdrawn | `2acc20e` |
| L4 | Low | Stray funds in the bridge receiver could not be recovered | `2acc20e` |
| Hardening | | Optional per-token escrow cap, off by default | `566adcb` |
| L6 | Low | Order forms and the Agent card showed a contract minimum below the real one for limit, take-profit and stop-limit orders (slippage was taken off the trader's own price), and warned limit buys that fees would stop them | 2026-12-24 (`src/trading/fill.ts`) |

### Open or accepted, with the reason

| # | Severity | Finding | Why it stands, and what to do |
| --- | --- | --- | --- |
| O1 | Medium, by design | Execution is permissionless, so whoever fills can take up to the order's slippage | Inherent to open keepers. Keep default slippage tight, or turn the keeper allowlist on |
| O2 | Medium, trust | After the 48 h delay the owner can add a router and replace a feed, and together they could fill open orders at a bad price | The delay is the protection and cancel is never paused. Use a multisig and alert on `ConfigQueued` |
| O3 | Low, economic | A fill costs about 0.011 to 0.018 USDC of gas at 25 to 29 gwei; the 0.02 USDC default covers it up to about 31.6 gwei | Above that the keeper still fills (`KEEPER_REQUIRE_PROFIT=false`) and you pay the difference, or raise the fee (48 h delay) |
| O4 | Info | No partial fills, no maker or taker accounting | Not part of the design. Adding them is a new contract feature |
| O5 | Low | No maximum order size | Set escrow caps for the launch |
| O6 | Medium if listed | cirBTC has no feed of its own and is priced with BTC/USD. If cirBTC trades below BTC, a filler of a buy order can keep the difference | Consider not listing cirBTC for orders at launch, or give it a small cap |
| O7 | Low | A feed price may be up to 25 h old in the plan (contract accepts 48 h) | Matches the 24 h heartbeat |
| O8 | Low | A market swap's minimum comes from the aggregator's own quote; no oracle cross-check | The user sees the quote and it cannot worsen by more than 0.5% after confirming |
| O9 | Low | Extra routers added through `VITE_SWAP_TARGETS_ARC` have no calldata decoder | Leave it unset |
| O10 | Low | A USDC-blocklisted owner can neither be filled nor refunded | Property of USDC |
| O11 | Info | Anyone can emit `Delivered` by paying for their own CCTP message | Affects bridge statistics only |
| O12 | Low | An EIP-7702 account is checked as a contract, so gasless signing fails unless its delegate supports ERC-1271 | The app falls back to a normal transaction |
| O13 | Info | Minimum-output conversion rounds down by at most one smallest unit | Negligible |
| O14 | Info | The RPC proxy lets through a log range one block over the upstream limit | The upstream refuses it |
| O15 | Info | A revoked or expired agent permission also blocks pausing or cancelling a strategy through the Agent | Orders can still be cancelled from the Orders tab |
| O16 | Info | `ArcTradeOrders` has 336 B left | Any new feature there needs size work and a new review |
| O17 | Low, by design | A limit, take-profit or stop-limit **sell** (and the take-profit leg of an OCO) fills only once the market has passed its price by the fees, because the trader must net at least that price (`_swap`). A limit **buy** is different: its fees come out of the spend and the minimum is scaled down to match, so only the pool's own cost moves the price needed. At 5 USDC a sell needs about 0.50% (0.40% flat plus 0.10%) plus the pool fee, about 0.55%; at 1.2 USDC about 1.8% (below the 5 USDC mainnet minimum). Seen live with 1.2 USDC testnet sells | The order forms and the confirm window now say so, with the figure for the order being typed. While such an order waits, the keeper counts each refused attempt as a failed execution (retry at most every 60 s) and the admin lists it under attention |
| O18 | Info | "Connected, not traded" wallet counts and wallet types come from the app's own reports (rate limited to 20 a minute per client). Someone could inflate them | They are labelled in the admin. Trade counts and volume are read from the chain |

## 9. Live checks

### Watch-only walkthrough

Run on 2026-12-23 in the built-in browser, on the audited code with a local api and Vite server, no `.env`, public Arc Testnet addresses, keeper off. The wallet was a watch-only test provider on a public test address that refuses every signature, so **nothing was signed or sent**.

### Feature by feature

| Feature | What worked | What failed or was not exercised |
| --- | --- | --- |
| Home | Sections, live prices, the prompt reads a plain sentence as the right order, brand films (after the fix below) | |
| Markets | 37 markets, trending, movers, ticker, pagination, "Mainnet data" marks | |
| Trade | Chart and timeframes; market buy quote and confirm dialog; limit form, fee warning, review and confirm (refused signature handled); stop, take-profit, stop-limit, trailing, OCO and DCA forms with their guards | No order was signed or filled. OCO review needs tBTC the wallet does not hold |
| Dashboard | Balances, value tiles, tabs with empty states | History could not be checked: the indexer was rate limited |
| Agent chat | Balance, open orders, permission grant and revoke, market-buy card with fee breakdown, below-minimum refusal | OCO and DCA cards not seen: the RPC was rate limiting. Voice and the chat model are not configured |
| Strategy Builder | Template, plain-words summary, preview, blockers, Activate off while blocked | Activation (needs funds and a signature) |
| Strategy History | Empty state and filters | Saving to the database (needs a sign-in signature) |
| Bridge | Both directions, live fee lines, button off with no balance | Burn, attestation, mint |
| Settings | Sections, light and dark theme, About | |
| Admin | Sign-in card for a connected wallet | The panel (needs an admin signature) |
| Docs, API reference, SDK, changelog, announcements, brand kit | Render with their honesty labels; no broken images | The brand kit ZIP is built only in the Docker image |
| Phone width (375 px) | Eight pages with no sideways scroll, bottom bar, More sheet | |

Also not exercised: gasless (no relayer key), passkey and WalletConnect (not configured), the Mainnet switch.

### Signed testnet run (2026-12-24)

This branch with its own api, keeper and indexer, order contract v4 `0xc4eeb5a8518f20fb90fa907971b382e55d1484b6` on Arc Testnet, test wallets derived from the testnet deployer key, an injected test wallet in headless Chrome for the app flows, and a primary RPC that answered every call with 429. The testnet USDC came from the project's own test wallets, so no faucet was needed. Scenario records: `docs/test-reports/e2e-mainnet-audit-2026-12-24.json` and `...-rerun.json`.

**What this run did not cover.** The testnet v4 contract was deployed before the audit fixes and is **not the build that goes to mainnet** (its fingerprint is `0x842977e6...`, the build's `ArcTradeOrders` is `0x652f5117...`; checked 2026-12-24, and no testnet contract matches). The run proves the app, keeper, indexer, admin and RPC failover, not the audited bytecode. That is covered by `forge test`, the fork run and the Safe rehearsal (section 6).

| Flow | Result |
| --- | --- |
| Market buy and sell through the Trade page | Pass: quote with the platform fee, signed, balances changed on chain |
| Limit sell, stop-limit | Pass on the rerun with 2.7 and 4.4 USDC orders. The first run failed with 1.2 USDC orders (O17) |
| Stop-loss, take-profit, trailing stop, OCO, cancel with refund, expiry refund | Pass, filled by the keeper |
| DCA: buy, pause, resume, cancel with refund | Pass |
| Swap through the test router, below-minimum refusal, paged views, `executeMany` | Pass |
| Strategy Builder: proposals in three languages, templates, blockers, activation, pause, cancel and refund | Pass, signed on testnet |
| Admin: order types, DCA, swaps, wallet pages, user list | Pass. (One check of the first run failed only because it expected "Stop-loss" where the screen says "Stop loss") |
| Admin: passkey counting, Strategies panel, read-only contract view, 390 and 360 px | Pass. The passkey users were simulated with connection reports |
| RPC failover | Pass. The refusing primary was asked 96 and then 23 times; quotes, reads, fills and the app carried on through the public endpoints |

### Admin panel: wallet counting and Strategy Builder data (2026-12-24)

| # | Severity | Finding | State |
| --- | --- | --- | --- |
| A1 | Medium | A passkey wallet's market swaps were never indexed: a smart account's swap reaches the chain as a bundle sent to the EntryPoint, which was refused as not a swap. A passkey user who only swapped was missing from users, volume and statistics, and a bundle of two wallets could store only one row | Fixed. Each user operation is read on its own logs; swaps are keyed by chain, transaction and owner (schema 9) |
| A2 | Low | The admin could not tell passkey wallets from browser wallets, and the connection reports were pruned after 30 days | Fixed. One row per address is kept (schema 10); Users has a by-type table and filter; every wallet is counted once |
| A3 | Low | A failed passkey operation could read as a success in the app | Fixed: `userOpTransaction` throws |
| A4 | Feature | Strategy Builder data was not in the admin | Added: a Strategies tab (status, template, source and wallet type, strategies, execution history, wallet per strategy; typed names are never shown) |
| A5 | Low | A wallet that is not the owner saw no contract settings in the admin | Fixed: read only, with a line saying a Safe signs from its own app |
| A6 | Low | The admin header scrolled sideways on a phone | Fixed (checked at 390 and 360 px) |
| A7 | Low | A public testnet node that had pruned history kept the indexer stuck | Fixed: that endpoint is skipped for that read |

**Deploy note:** the two schema steps run by themselves when the new version starts (`bun scripts/migrate-db.ts` also runs or checks them). Passkey swaps made before this version were never stored and are not back-filled.

### Fixed during the walkthrough

| # | Severity | Finding | Commit |
| --- | --- | --- | --- |
| W1 | Medium | Confirm on a market swap did nothing, silently, once the quote had gone | `49cb4fd` |
| W2 | Medium | Before the chain had answered, the Agent reported 0 USDC and no orders as facts | `c058909` |
| W3 | Medium | A failed request read as zero balances, and orders and DCA plans vanished from the list | `d88b5ca`, `c911e9d` |
| W4 | Medium | An Agent command got no reply at all when a read failed | `3308d8e` |
| W5 | Low | All four brand films stood still (the WebM files do not decode in Chrome on Windows) | `4c55953` |
| W6 | Low | Settings said a connected wallet opens Trade (it opens Markets); two docs said `/admin` redirects a non-admin | `90c8814`, `92ea3f9` |

### Found and not fixed

- **Add a paid RPC endpoint.** The public Arc endpoints throttled this one machine within minutes, and reads then failed for both the app and the indexer. Set `RPC_PRIMARY_URL_Arc` (section 2).
- Testnet only: the test swap router reports any RPC error as "No route has liquidity" (`server/gateway/testrouter.ts`).
- On the development machine, `.env` still points `VITE_ORDERS_ADDRESS_ARC_TESTNET` at the old v2 test contract; the current one is v4 (above). Not changed: it is your file.
- The confirm dialog is confined to the trade card and does not cover the page. Fixing it changes the live layout, so it is left to you.
- Settings > About points to "the risk notice in the footer", and app screens have no footer.
- The WebM films need rebuilding in limited colour range; the brand kit still offers them for download.

## 10. The broadcast, gated

Do not run until you have closed every open gate in section 1 and filled `deploy/mainnet-config.json`. Run the dry run first and compare the three fingerprints with section 7.

```powershell
bun run scripts/mainnet/deploy.ts
```

Broadcast, for your sign-off only. It is commented out on purpose:

**Never type the key inside a command.** PowerShell saves every command line to its history file (checked on this machine, PSReadLine 2.0.0, which filters nothing). The first line below asks for the key instead. Run it in a plain PowerShell window, not in a terminal that another tool can read.

```powershell
# $env:MAINNET_DEPLOYER_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Deployer key' -AsSecureString)).Password
# $env:MAINNET_CONFIRM = "DEPLOY_TO_MAINNET"
# bun run scripts/mainnet/deploy.ts --broadcast
# Remove-Item Env:MAINNET_DEPLOYER_PRIVATE_KEY, Env:MAINNET_CONFIRM
```

With a Safe as owner this needs no override. For a single-key owner the script also asks for `MAINNET_ALLOW_NON_SAFE_OWNER=yes`.

`forge build` needs `node_modules` in the checkout (OpenZeppelin): run `bun install` there first, or link an installed one.

Then close that terminal, so the key does not stay in its environment. On this machine `bun` on PATH is broken: use `$HOME\.bun\bin\bun.exe`.

After the config delay, list what is ready, then apply it with the owner key (or send the printed calldata from the multisig):

```powershell
bun run scripts/mainnet/apply-config.ts
```

```powershell
# $env:MAINNET_DEPLOYER_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Owner key' -AsSecureString)).Password
# $env:MAINNET_CONFIRM = "APPLY_ON_MAINNET"
# bun run scripts/mainnet/apply-config.ts --broadcast
# Remove-Item Env:MAINNET_DEPLOYER_PRIVATE_KEY, Env:MAINNET_CONFIRM
```

Then check the chain against the config and this checkout (read-only; run `forge build` first so the fingerprints come from this code):

```powershell
bun run scripts/mainnet/verify.ts
```

## 11. After the deploy

No step below needs a new contract.

1. **Save the output of the broadcast:** the three addresses, the deployment transaction, the five environment lines, and the calldata for the Safe.
2. **Safe transactions.** Send the printed setup calls from the Safe (Transaction Builder, value 0). Queued settings start their 48 h here.
3. **Server settings.** On a new server, write them with `bun run scripts/coolify/gen-env.ts --mainnet --new-keeper-key`, paste the five lines, set `PLATFORM_ADMIN_ADDRESSES` (single-key wallets; a Safe cannot sign in) and `ALLOWED_ORIGINS`. **On a stack that already runs, do not replace its environment with that file:** its new database and Redis passwords would not match the existing data, and saved API keys could no longer be read. Add only the five lines, `KEEPER_PRIVATE_KEY_ARC`, `RELAYER_PRIVATE_KEY_ARC`, `KEEPER_REQUIRE_PROFIT=false` (empty means `true` on mainnet) and any of the two settings above that are missing, then recreate `api`, `keeper-mainnet`, `indexer-mainnet` and `web`. Fund the keeper and the relayer with a few USDC each.
4. `bun run scripts/coolify/preflight.ts deploy/coolify/production.env`, then start the stack.
5. **After 48 h:** `bun run scripts/mainnet/apply-config.ts`, send what it prints from the Safe (within 14 days), then `bun run scripts/mainnet/verify.ts` must pass: code, owner, treasury, fees (0.02 USDC flat), minimum order (5 USDC), limits, feeds, routers, caps.
6. **Verify the three sources** on `https://explorer.arc.io` in the browser, with standard JSON input: `forge verify-contract --chain 5042 --show-standard-json-input <address> contracts/ArcTradeOrders.sol:ArcTradeOrders > orders.json` (same for the other two).
7. **Circuit breaker rehearsal:** with one small open order, the Safe pauses; creating an order must fail; cancel must succeed; unpause.
8. **Smoke test** with small amounts: market buy and sell, one limit order that fills, one cancel, one DCA buy, one bridge deposit, one passkey sign-up and swap (then check it appears under Admin, Users).
9. **Monitoring:** `ALERT_WEBHOOK_URL` set; keeper and relayer balances; indexer lag; alerts on `ConfigQueued`, `ParamQueued`, `OwnershipTransferStarted`, `TreasurySet`, `Paused`. Verify again after every owner change.
10. **Alchemy Pay As You Go, whenever you want it** (full steps: runbook section 7). Set `RPC_PRIMARY_URL_Arc=<your https endpoint>` in the server environment (never in a `VITE_` setting), then recreate `api`, `keeper-mainnet` and `indexer-mainnet`: Redeploy in Coolify, or `docker compose --env-file deploy/coolify/production.env up -d --no-deps api keeper-mainnet indexer-mainnet` (`restart` keeps the old values). No contract is redeployed and no image rebuilt; the public endpoints stay as fallbacks. Check with `preflight.ts`, `/api/health` and Admin, System.

**Incident plan:** pause, tell users to cancel. There is no upgrade path.

## 12. Not exercised

- Any analyzer other than Slither (no Mythril, Echidna or Halmos), and any external audit.
- The real USDC contract under a test (stand-in on the fork).
- 0x with a live API key.
- A real CCTP attestation and mint on mainnet.
- The Circle passkey wallet with a working Client Key and domain. The passkey counting was proven with tests that build real EntryPoint bundles and with simulated connection reports, not with a real passkey transaction.
- A Safe on the real chain or through Safe's web app: the rehearsal used a Safe on a local fork.
- The production Docker stack and load test in this pass.
- A browser-extension or WalletConnect wallet in the web app: the signed testnet flows used an injected test wallet.
