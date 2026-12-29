# Features

What Tactora does today, on Arc mainnet, and what is not built or not verified. Checked against the code and `AGENTS.md` on 2026-12-19. For how the parts fit together see [architecture.md](architecture.md); for running it see [operations.md](operations.md).

Status words used here:

- **Works**: implemented and covered by tests.
- **Not verified**: implemented, but the real external flow was never run from this repository.
- **Not built**: absent on purpose or not started.

The three contracts are deployed on Arc mainnet (2026-12-27, addresses in [architecture.md](architecture.md)) and are unaudited. Their price feeds wait behind the 48 hour delay until 2026-12-29. Everything marked "Works" below means "the code path exists and is tested against fixtures or a dry run", not "proven with real funds".

## At a glance

| Area | State |
| --- | --- |
| Market swaps (instant buy and sell) | KyberSwap, OpenOcean, LI.FI and SushiSwap, best price wins; 0x needs `ZEROEX_API_KEY` (0x fee parameters never run against a live key). Routes checked by simulation, not yet with real money |
| Conditional orders and DCA | Need the order contract and, per token, a Chainlink feed the owner adds through the timelock |
| Limit and take-profit for coins without a feed | KyberSwap limit orders. Built and checked against KyberSwap's live API; no real order has been placed yet |
| Gasless create and cancel | Needs the forwarder, the order contract and a funded `RELAYER_PRIVATE_KEY_ARC` |
| Bridge deposits to Arc (CCTP V2) | Needs the bridge receiver for the fee ledger; do one small real transfer before announcing |
| Agent chat and strategies | Works; strategies running with real funds are not verified |
| Passkey wallet (Circle Modular Wallets) | Not verified |
| WalletConnect | Works when `VITE_WALLETCONNECT_PROJECT_ID` is set (QR dialog checked) |
| Admin dashboard | Works |
| Social post publisher | Off by default, never run against the live X API |

## Trade

| Feature | Details | Where |
| --- | --- | --- |
| Market swap | Quote gateway compares KyberSwap, OpenOcean, LI.FI, SushiSwap and 0x and takes the best price. The browser decodes the calldata and refuses anything that does not match the request before the wallet signs. A platform fee in USDC is added by the aggregator when `PLATFORM_FEE_BPS` and `PLATFORM_FEE_RECIPIENT` are set (hard cap 100 bps, no fee when neither side is USDC) | `server/gateway/`, `src/trading/aggregator.ts`, [backend-api.md](backend-api.md) |
| Order types | Limit (buy or sell), stop-loss, take-profit, stop-limit, trailing stop, OCO. Stop-style orders are sell-side only; buy-side stops are not built | `contracts/ArcTradeOrders.sol`, [order-types.md](order-types.md) |
| Limit orders without a price feed | Limit buy, limit sell and take-profit go to KyberSwap's order book: signed, nothing deposited, may fill in parts or not at all; open orders and history sit with the other orders, each cancelable by signature or all at once on chain. Stops, OCO, trailing stops and DCA need a feed | `src/trading/kyberLimit.ts`, `src/components/KyberLimitForm.tsx`, `KyberOrders.tsx` |
| DCA | Recurring buys with a fixed amount per buy, interval and optional price cap. Pause, resume and cancel work, cancel refunds the rest | [order-types.md](order-types.md) |
| Escrow rules | Each order spends its whole input in one swap or reverts; there are no partial fills. The owner can always cancel; anyone can refund an expired order. Cancel and refund keep working while the contract is paused | [security.md](security.md) |
| Fees on orders | A protocol fee and a flat keeper fee per execution, both in USDC, and a minimum order size. Planned values: 0.10%, 0.02 USDC and 5 USDC (`deploy/mainnet-config.example.json`). Fees are owner settings with compiled-in ceilings: raises are queued behind the timelock, drops are instant | [contract-reference.md](contract-reference.md) |
| Gasless create and cancel | The user signs an EIP-712 request, the relayer pays gas. Daily cap per network (default 500) and per-wallet hourly cap (default 30). The app falls back to the normal wallet route if the relayer is off | `src/trading/gasless.ts`, `server/relay.ts`, [gasless.md](gasless.md) |
| Token picker | Mainnet: about 60 aggregator-routable tokens from `GET /api/tokens`, plus GBPA, XAUM and syrupUSDC added by hand from their issuers' addresses; market swaps work for all of them; escrowed orders need an oracle feed on the contract (limit and take-profit orders work without one, through KyberSwap). Roughly a third of the list has no liquid pool and shows a quote with no chart, never a fake one | `server/gateway/tokens.ts` |

## Markets and Dashboard

| Feature | Details |
| --- | --- |
| Markets page | Arc pools from DexScreener (price, 24 h change, volume, liquidity), GeckoTerminal as a second pool source and for candles, a Spot volume card for the whole chain, sparklines. See [markets.md](markets.md) |
| Trade chart | Candles from the chain, GeckoTerminal or Coinbase (BTC, ETH, EURC) with open orders drawn on them, a market list beside it, and the pool's trades. Free sources only; their limits are tracked by `GECKO_CALLS_PER_MIN` |
| Dashboard | Overview, Analytics, Assets, Orders, Trade history, DCA plans, and Fees and gas: account value and allocation, performance for 7, 30 or 90 days or all time (realized PnL at average cost, volume, win rate, fees, order types, per token, a trading calendar), priced holdings, orders, DCA plans, trade and fee history. From `GET /api/pnl` and `GET /api/activity`; never estimated |
| History | Contract events come from the indexer. Market swaps appear only when the browser reported them to the indexer, so the history of swaps is incomplete by design |

## Agent

| Feature | Details |
| --- | --- |
| Commands | A strict grammar (`src/trading/agent/parser.ts`): buy, sell, orders, DCA, bracket, TWAP, ladder, cancel (also `cancel all`), deposit, plus read-only `order N`, `why`, `tokens`, `status`, `holding`, `dcas`, `estimate`, `markets`, `compare`, `top gainers|losers`, `new markets`. The Agent builds a plan from live data, reads it back and waits for a yes. The wallet signs every transaction; a spoken or typed "yes" never signs by itself |
| Plain wording | Fixed rules read English, Bangla, Banglish, Hindi and Hinglish (`lang.ts`, `chat.ts`). No figure is written from memory: balances, orders, prices and fees come from live data and the indexer |
| Optional chat model | Off unless an admin enables a provider (OpenRouter, Gemini, OpenAI or a custom OpenAI-compatible URL). The model sees the message, token symbols, recent chat lines and, unless the user opts out, a rounded account snapshot; never the address or prices. Its output must pass the strict parser. Which model reads Bangla and Hinglish well enough was not measured; run `scripts/eval-agent-model.ts` before choosing |
| Voice | Microphone clips go to `POST /api/agent/transcribe` (Groq `whisper-large-v3-turbo` with `GROQ_API_KEY`; audio is never stored). Replies are spoken with the browser's speech synthesis, muted by default |
| Saved conversation | One per wallet after a signature sign-in; newest 30 messages shown, older ones on request |
| Reports | `pnl`, `volume`, `fees`, `allocation` with tiles and SVG charts from live data |
| Strategy Studio | A strategy is data, built from a sentence or the builder, checked, then activated as one combined confirmation card. Saved per network in the browser and, after sign-in, in the database. Order-based strategies cannot be paused on chain: pause cancels the orders and keeps the rules. Not verified: a passkey wallet running a strategy, and mainnet |

Details and the grammar: [agent-station.md](agent-station.md).

## Bridge

CCTP V2 between other chains and Arc, in both directions, USDC only (no other assets, no Solana). Fast fees are read live from Circle, never hard-coded. Deposits go through `ArcBridgeReceiver` when its address is set; the app shows the contract's own fee live and it is 0% today (owner ceiling 1%). The passkey wallet cannot bridge because it has no address on other chains. Details: [bridge.md](bridge.md).

## Wallets

| Wallet | Status |
| --- | --- |
| Browser wallets (EIP-6963 announced wallets or the injected fallback, through `src/wallet/ConnectDialog.tsx`) | Works |
| WalletConnect | Works when `VITE_WALLETCONNECT_PROJECT_ID` is set |
| Circle passkey smart account | Not verified. The Client Key given on 2026-12-08 was accepted by Circle only for the `localhost` Allowed Domain while its Passkey Domain Name was `tactora.xyz`, so the live site got 401 "Invalid credentials". The login dialog now reads Circle's options and says which of the two settings to change. Fix in the Circle Console, then register once on the real domain. See [api-keys.md](api-keys.md) |

A connected wallet never sees the landing page; it is sent to Markets.

## Admin

Wallet-signature sign-in for addresses in `PLATFORM_ADMIN_ADDRESSES` (8 hour in-memory session; `ADMIN_TOKEN` stays as break-glass). Tabs at `/admin/<tab>`: Overview (problem list and a self-test), Users, Statistics, Logs and audit, Agent and chat (counts only, never message text), Models (OpenRouter catalog, streamed test, cost per 1,000 messages), Voice, Wallets, Coin data, Bridge, Workers (System), API keys, Contract (owner wallet only). Details: [admin-panel.md](admin-panel.md).

Statistics come from the indexer of one chain. Volume counts the USDC leg only, the swap-fee figure is an estimate, and the fee wallet balance is the real number.

## Fees at a glance

| Fee | Applies to | Paid in | Paid to | Set by |
| --- | --- | --- | --- | --- |
| Protocol fee | Order and DCA executions | USDC | `treasury` of the order contract | Contract owner; raise is queued behind the timelock, ceiling 3% |
| Keeper flat fee | Order and DCA executions | USDC | Whoever sends the execution | Contract owner; ceiling 1 USDC, raise queued, drop instant, never more than a tenth of the swap |
| Platform swap fee | Browser market swaps | USDC | `PLATFORM_FEE_RECIPIENT`, inside the swap | Server environment, max 100 bps. An invalid setting turns it off |
| Bridge fee | CCTP deposits through `ArcBridgeReceiver` | USDC | Receiver `treasury` | Contract owner; ceiling 1%, 0% today |
| Gas | Every transaction | USDC (Arc's gas token) | The chain | Arc, with a 20 gwei fee floor below which transactions are dropped silently |

The fee values are chosen when the owner deploys (`deploy/mainnet-config.example.json`) and can be changed later within the ceilings.

## Limitations

| Area | Limitation |
| --- | --- |
| Order book | None. Arc liquidity is pool-based; the form shows the live quote and route for the size entered |
| Partial fills | Not supported. A triggered order spends its whole input or reverts |
| Stop orders | Sell-side only |
| Fill guarantee | A triggered order is not guaranteed to fill. If the best route is worse than the order's floor it stays open until expiry |
| Trailing stop, stop-limit | Peaks and activation are persisted only by keeper calls. Without a running keeper they trigger late or not at all |
| Failed attempts | Not recorded on chain, so nobody can brick an order with a failure counter |
| Oracle | Mainnet orders need a Chainlink feed per token added by the owner. Public Arc RPC endpoints have no `eth_simulateV1` |
| Automation providers | The built-in keeper is the only one. Chainlink Automation has no evidence of Arc support; Gelato Web3 Functions shut down on 2026-03-31; permissionless third-party keepers can call the same functions |
| Statistics | One chain per dashboard view; swap counts depend on the browser reporting the swap |
| Languages | Agent replies in five languages; the rest of the interface is English |
| Audit | The contracts have had no independent audit. Do not use mainnet funds you cannot afford to lose |

More on risks and the review history: [security.md](security.md), [audit-2026-12-mainnet-readiness.md](audit-2026-12-mainnet-readiness.md), [go-live-checklist.md](go-live-checklist.md).
