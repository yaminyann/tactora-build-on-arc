# Frontend

React 18, Vite, TypeScript, Tailwind, wagmi v2 (injected and WalletConnect connectors) plus a Circle passkey wallet, viem, TanStack Query, Lightweight Charts, lucide icons.

## Pages

| Page | Component | Contents |
| --- | --- | --- |
| Trade | `Terminal` | A slim real-funds warning below xl (from xl the header's network chip carries it in its tooltip), then three columns: the market list (from xl), the chart card (token figures over the Chart and Info tabs) with the order and history tabs under it, and the order panel (Market, Limit, Stops, DCA) with the account box. From 1800px the pool's trades have their own column. |
| Dashboard | `Dashboard`, `components/dashboard/` | A side menu (pills below lg) and seven pages, each with its own address; the head has Deposit, Withdraw (the bridge, Arc out), Swap and an eye that blurs balances; live prices run along the bottom from lg. **Overview** (`/dashboard`): who is connected, the account value with its 24h price move and a chart (realized PnL, volume or fees over 7D, 30D, 90D or all time), profit and loss with daily gains and losses, what is in the wallet and in orders, allocation, recent trades, a trading calendar and the most traded coins. **Analytics** (`/dashboard/analytics`): the same window in detail (average and largest trade, profit factor, best and worst sell, volume, daily gains and losses, buys against sells, volume by weekday, order types, per token). **Assets** (`/dashboard/assets`): holdings with price, source, escrow and unrealized PnL, plus allocation and unrealized PnL by coin. **Orders** (`/dashboard/orders`), **Trade history** (`/dashboard/trades`) and **DCA plans** (`/dashboard/dca`, with performance): the tables under a few totals. **Fees and gas** (`/dashboard/fees`): totals, where the fees went, fees over time and the fee of each fill. The old `/dashboard/activity` opens Orders |
| Home | `Landing` | The landing page, written to answer a visitor's questions in order: a hero where the real command parser reads a prompt at a live price beside a real chart, who it is for, trust (contract links, networks, token count read live, "no audit yet"), the problems in the trader's words, what you get (AI agent trading, advanced trading, dashboard), six steps from wallet to fill, what it costs (fee read live from the backend), an FAQ, and a closing call. Nothing on it is invented. A connected wallet skips this page and lands on Trade |
| Agent | `components/agent/` (`AgentHost`, `AgentPage`, `AgentPanel`) | Command-driven trading with readback and one-time permission, as a page and as a panel beside any page (Ask AI). See [agent-station.md](agent-station.md) |
| Settings | `SettingsPanel` | A side panel over whatever page is open: appearance, trading, preferences and more, each row opening its own view. The gear in the header or the More sheet opens it; `/settings` opens it over Markets |
| Admin | `Admin` | Owner only. See [admin-panel.md](admin-panel.md#contract-tab-owner-wallet) |
| Brand kit | `BrandKitPage` | `/brand-kit`: logo, colour, type, the share card and avatars, motion, each downloadable. See [brand-kit.md](brand-kit.md) |
| Docs, API reference, Changelog, Announcements | `DocsPage`, `ApiReferencePage`, `ChangelogPage`, `AnnouncementsPage` | Information pages in `src/components/content/`. Docs and API text is in `src/content/`; announcements and the changelog come from `GET /api/news`, which a platform admin writes (Admin, News), and the header's bell shows the latest announcements. They show the footer. Reached from the More menu in the header, the More sheet on phones and the footer |
| Platform | `Platform` | Platform admin wallets only (`PLATFORM_ADMIN_ADDRESSES`). Wallet sign-in, volume, users, revenue and fee wallet balance, daily chart, activity, API keys and the chat model. See [admin-panel.md](admin-panel.md). The header link shows only for an admin wallet; the server checks every request |

The layout follows the exchange-terminal pattern: a price header, chart and order form on top, then the orders table beside an account box. The look is a soft glass terminal (light by default, dark available); see [DESIGN.md](../DESIGN.md). The brand (name, tagline, social and legal links) lives in `src/brand.ts`; the logo is `Logo.tsx`.

Pages have clean addresses (`/trade`, `/agent`, `/docs/orders`), so any page can be linked and the back button works. `src/lib/route.ts` holds the list of pages and their paths (`PAGE_SLUG`), `navigate()`, and `installRouter()`, which makes a plain click on one of our own links a client-side move (files such as `/brand/tactora-brand-kit.zip`, other sites and `#fragment` links load as usual) and rewrites an old `/#/markets` address once. The API reference is `/api-reference`, not `/api`, because `/api/` is the backend proxy (`deploy/nginx.conf`, the Vite proxy); nginx serves `index.html` for every other unknown path, so a refresh on any address works. Page changes fade; landing sections reveal as they scroll into view. On phones a fixed bottom tab bar (`BottomNav`) carries Home (Dashboard once a wallet is connected), Markets, Trade, Agent and More; the current page is a named pill and the More sheet holds Bridge, Settings, the information pages and the theme. The price tape on Trade, Markets and the Dashboard shows from lg up only. Motion obeys Settings and the system "reduce motion" request (`html[data-motion]`), and "off" removes every animation and transition.

Navigation with a More menu, the token and page search (`GlobalSearch`, `/`), Ask AI (the Agent panel), Deposit, the network chip (or a Switch to Arc button on another chain), the wallet button with its USDC balance, the notification bell and the settings gear live in `Header` (a 48px bar, its height is the CSS variable `--header-h`); `Footer` shows live status (backend, network, keeper), links, socials and the risk notice. A page that crashes shows a recovery card with a reload button (`ErrorBoundary`) instead of a blank screen. Social links appear only when their `VITE_SOCIAL_*` variable is set (GitHub defaults to this repository); Terms and Privacy open a plain-language placeholder until `VITE_TERMS_URL` / `VITE_PRIVACY_URL` point at real documents.

While the Agent panel sits beside the page (from 1340px wide), `html[data-dock]` and `--dock` are set, every layout above 1024px switches 360px later (`postcss.config.js` splits those media queries, `useMediaQuery` shifts the same ones) and the fixed price tape and toasts stop at the panel.

### Settings

Every setting applies the moment it changes and is remembered in this browser (`src/trading/settings.tsx`, sanitised on load, so old or hand-edited values cannot break the app):

Settings is a side panel (`components/settings/`). The first view holds the everyday rows; a row with an arrow opens its own view with a back button.

| Group | Rows |
| --- | --- |
| Appearance | Mode (light, dark, system), accent colour, display (interface size, table density, motion), hide balances |
| Trading | Slippage and expiry (and which order type the form opens on), chart (candles or line, timeframe, volume bars, moving average), gasless orders |
| Preferences | Notifications, time (12 or 24 hour, local or UTC), the page the app opens on, keyboard shortcuts (`g` then h, t, d, a or s), Agent permission |
| More | Data and privacy (export, import, clear swap history, reset all), About (network, contract, links, risk notice) |

On phones the Trade page shows one pane at a time (Order, Chart, Orders, Account) under the pair header; from the `lg` breakpoint everything is visible and the trade panel is a right-hand column. The Agent page works the same way (Chat, Permission, Commands). A setup with no tokens or contract (until it is configured) shows a single "Trading is not enabled" card instead of disabled panels. Only tokens with an oracle feed are offered for trading (`tradableBases`): the other tokens can still be swapped at market price.

Token picker: on mainnet it lists every token the aggregator can route (about 60, loaded from `/api/tokens`, searchable by name, symbol or pasted address, with the contract address shown), so market swaps work for all of them. Each row says whether the token has a price feed for orders. Price, 24h change, volume, liquidity and candles for these tokens come from free DexScreener and GeckoTerminal data via the backend (`/market/token`, `/market/candles`, no keys); about two thirds of the list have a liquid pool. A token with no pool shows the aggregator's price for a 10 USDC trade and a "no chart data" note, never a made-up chart. Orders and DCA also need an oracle feed on the contract and say so when a token has none.

**Admin** (`Admin`): a tab visible only to the contract owner. Contract controls (pause, minimum order, ownership transfer), fees, tokens/routers/timelocked changes and backend status. See [admin-panel.md](admin-panel.md#contract-tab-owner-wallet).

Removed on purpose: the swap depth panel, the automation provider list and the EMA 50 chart toggle. The old Prompt Station placeholder is replaced by the working Agent Station. The keeper status is one line under non-market order forms.

## Trade panel

`TradePanel` chooses the order type and side. Stops are sell-only and DCA is buy-only, so the side is derived from the type.

| Type | Form | Needs |
| --- | --- | --- |
| Market | `MarketForm` | 0x supported on the network, API key, backend running |
| Limit, Stop-loss, Take-profit, Stop-limit, Trailing stop, OCO | `ConditionalForm` | Contract address, oracle feed for the token |
| DCA | `DcaForm` | Contract address, oracle feed |

If a requirement is missing the panel shows a specific notice instead of a disabled form. Validation mirrors the contract (for example stop price must be below the current oracle price) so users see errors before signing.

Every create flow goes through `ConfirmModal`: summary rows, warnings, and real step progress (approve exact amount if needed, then create). Steps reflect actual wallet and receipt states, never timers.

## Order tabs

Open orders, DCA plans, Order history, Trades, Positions. On the Trade page the same tabs sit in one row with shorter names (Orders, History, My trades, Fees), after Trades and Holdings. Tabs read the same cached queries. Tables paginate at 25 rows. Actions: cancel, refund expired, pause/resume/cancel DCA.

Order history lists every closed order with its status (executed, cancelled, expired), so stop-loss, take-profit and failed or expired orders are filtered by the Type and Status columns rather than separate tabs. Open orders shows a note when orders are ready but not yet filled (waiting on a keeper or an unfavourable market). The contract intentionally has no failure counter, so there is no "failed attempts" list.

Positions only count what was bought through the contract: a sell larger than the tracked purchases never makes the quantity negative, and the untracked part is left out of realized PnL.

## Data layer (`src/trading`)

| File | Purpose |
| --- | --- |
| `networks.ts` | Network config and token lists, reads contract addresses from `VITE_*` |
| `hooks.ts` | `useOracle`, `useOraclePrices`, `useBalances`, `useAllowance`, `useOrders`, `useDcas`, `useExecutionLogs`, `useBackendHealth`, `useNowSeconds` |
| `tx.ts` | `useTx`: ensure the wallet is on the right chain, send, wait for receipt, toast, parse errors |
| `aggregator.ts` | Quote adapter with calldata checks (and the firm quote after an approval), 0x adapter, backend health fetch |
| `routers.ts` | Reads OpenOcean, LI.FI and SushiSwap calldata; the server and the browser use the same rules |
| `kyberLimit.ts`, `useKyberLimit.ts` | KyberSwap limit orders for coins without a price feed: build, check, sign, post, list, cancel |
| `market.ts` | Coinbase candles (paged), 4h and 1W aggregation, SMA/EMA, live ticker |
| `math.ts` | Price and amount math mirrored from the contract |
| `portfolio.ts` | Positions and PnL from executed orders and DCA totals |
| `holdings.ts` | What a wallet holds, priced (oracle, else market), the unrealized PnL of open positions and the 24h price move; used by the Dashboard and the Trade page's account box |
| `stats.ts` | The statistics for a window (`GET /api/pnl?days=N`) and their chart series: a point for every day, weeks for long windows, weekday totals, the calendar |
| `localTrades.ts` | Market swaps sent from this browser |
| `settings.tsx` | Theme, slippage, expiry, network, page (persisted in local storage) |

All reads that touch many contracts use Multicall3. Query keys include the network and owner, so switching networks never shows another network's data.

## Charts

Real data only. BTC, ETH and EURC use Coinbase Exchange candles (`BTC-USD`, `ETH-USD`, `EURC-USDC`) with a WebSocket ticker moving the latest candle. Every other mainnet token uses GeckoTerminal candles for its best DexScreener pool, through the backend cache (`src/trading/market.ts`). Coinbase has no 4h and 1W bars, so those are aggregated from 1h and 1D candles (weeks start Monday 00:00 UTC). If a request fails, or no pool exists, the chart says so and shows no candles. The footer states the source: a Coinbase reference price or a DEX pool price. Indicators: volume, MA 20, EMA 50.

## Wallets

The connect button opens `ConnectDialog` (`src/wallet/`). Browser wallets are listed from the wallets that announce themselves (EIP-6963), with the plain injected connector as the fallback, and WalletConnect appears when `VITE_WALLETCONNECT_PROJECT_ID` is set (`src/config.ts`). When `VITE_CIRCLE_CLIENT_KEY` is set, a **Passkey wallet** option appears: sign in or create an account with a fingerprint, Face ID or a security key. It is a Circle Modular Wallet, an ERC-4337 smart account whose owner is the passkey, so the private key stays in the device's secure hardware.

- `circle.ts` loads the Circle SDK only when someone uses it, keeps the signed-in credential in `sessionStorage` (this tab only) and builds the smart account and bundler per chain.
- `circleProvider.ts` is an EIP-1193 provider: a transaction becomes a user operation (sponsored by Circle Gas Station when `VITE_CIRCLE_SPONSOR_GAS` allows it), signing goes to the passkey, and reads go to the chain RPC. Its dependencies are injected, so it is unit tested without a browser (`tests/circle-wallet.test.ts`).
- `circleConnector.ts` is the wagmi connector. Because the rest of the app talks to wagmi, every form, the Agent and the Dashboard work with a passkey account without changes.

Things to know: the passkey account has its own address; every action asks for the fingerprint, so an order that needs an approval first asks twice; cancelling the prompt reads as a rejected request, not an error; a wrong Passkey Domain in the Circle Console gives a plain message. Setup: [api-keys.md](api-keys.md).

## Portfolio and PnL

The Dashboard and the Trade page's account box show the same figures:

- **Account value** is every held token plus what orders and DCA plans hold, priced by the contract's oracle where it has a feed, else by the token's busiest pool. A token neither can price is shown and counted, never guessed.
- **Realized PnL, volume, fees and win rate** come from the trade log (`GET /api/pnl`, `server/pnl.ts`): order and DCA fills and the market swaps made in this app. The average cost is kept over the whole log, whatever window is shown. A swap between two coins has no USDC side, so it counts as a trade with no volume and no PnL.
- **Unrealized PnL** is the coins the log still sees bought and the wallet or an order still holds, at the current price, minus their average cost.
- **24h price move** (Overview) is what the last day's price changes did to the coins held now; USDC counts as unchanged, and nothing is said when no coin's change is known.
- Swaps made elsewhere are not counted.

The **Positions** tab under the orders (`portfolio.ts`) counts only order and DCA fills and says so: average entry is total quote spent over total base bought, realized PnL is sell proceeds minus the average cost, unrealized PnL is the rest at the oracle price (a token without a feed reads "No oracle"). Keeper fees per fill come from execution logs.

## Design system

A soft glass trading terminal, written up in [DESIGN.md](../DESIGN.md): a lavender and peach wash behind one rounded frame, frosted panels with white cards, pill controls, a near-black primary action, DM Sans with tabular numbers, mint and butter candles. Light is the default; a dark theme ships too. The Trade page is a market list, a chart card (token, big price and figures, timeframes, chart) over the order tabs, and the order panel on the right; between lg and xl the Markets price tape (`MarketTradeTicker.tsx`) stands in for the list.

## Accessibility and responsiveness

- Tap targets are at least 44 px on phones; inputs are 16px so iOS does not zoom; the bottom bar and the page respect the safe area.
- Tab lists use `role="tablist"` / `tab` / `aria-selected`; modals trap Escape and use `role="dialog"`.
- Layout is two columns on large screens and a single column on tablet and mobile; tables scroll horizontally.

## Extending

- **New token**: add it to `networks.ts` and queue its feed on the contract.
- **New order field**: update `ordersAbi.ts` (regenerate from the build artifact), `types.ts`, the form, and `math.ts` previews, then add a test.
- **New aggregator**: add a provider in `server/gateway/`, its router to `swapTargets` and, when its calldata is new, a reader to `src/trading/routers.ts`; allowlist the router on the contract for the keeper (see the market swap flow in [architecture.md](architecture.md)).
- **Regenerating the ABI**: after any contract change, rebuild and regenerate `src/trading/ordersAbi.ts` from `contracts/out/ArcTradeOrders.sol/ArcTradeOrders.json`.
