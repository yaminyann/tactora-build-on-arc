# Tactora design direction

Tactora (tactora.xyz) is an intelligent on-chain trading platform on Arc: advanced order tools and natural-language AI agents, from the user's own wallet. Read this before touching UI.

Design read: a soft glass trading terminal. A lavender and peach wash across the whole viewport (no outer frame), white cards on frosted panels, pill controls, a near-black primary action. It matches the supplied Voltrex reference screens (desktop and mobile). Real product shown working, no mock windows.

## Look

| Part | Decision |
| --- | --- |
| Page | `.app-bg`: a pale lavender to peach wash that fills the full width and height. Header, page and footer sit directly on it; there is no outer frame or inset |
| Panels | `.glass` (Panel `glass`): frosted white at 55 to 60 percent, blurred, no hard border. Inside it, plain white cards (`bg-panel`, 18 to 22px radius, `shadow-card`) hold inputs, tiles and tables |
| Header | One slim 48px bar (`--header-h`, redesigned 2026-12-28 after a Polyester-style reference supplied by the user): logo with a small Mainnet tag (from xl; its tooltip is the real-funds warning, and the Trade page shows that warning as a slim line only below xl), the page links beside it as small text pills (the active one white), a search box in the middle (`GlobalSearch.tsx`: tokens and pages, opened with `/`; an icon below xl), and on the right Deposit (the bridge drawer), the USDC balance, the wallet button, then theme and settings. A Resources menu (`ResourcesMenu.tsx`, from lg up) holds the information pages and Liquidity Hub as Soon. On phones: compact bar with a menu, and a floating bottom tab bar (`BottomNav.tsx`): four pages plus More, the current page grows into a named pill (flex-grow easing, off with Settings > Motion), the rest show icons only; Bridge, Settings, resources and the theme sit in the More sheet |
| Controls | Everything tappable is a pill (`rounded-full`): tabs, timeframe chips, quick percentages, buttons. The selected state is a near-black fill with white text (`bg-accent text-accent-ink`) |
| Primary action | Full-width near-black pill (`Button` variant `primary`, `buy`, `sell`). It greys out until the form is valid |
| Type | Geist for everything (Geist Mono only for code in the docs, SDK and API pages), regular weight for big numbers (price is 44 to 56px), tabular numerals (`.num`, real `tnum` support, which DM Sans lacked). No tracked capitals |
| Numbers | Big amount fields with the unit on the right (`Field`), plain label and value rows (`Row`), no boxes around summaries |
| Charts | Candles in mint (`--candle-up`) and butter (`--candle-down`), a faint horizontal grid only, a dashed black crosshair with a black price label |
| Price tape | The Markets page's marquee (`MarketTicker.tsx`) fixed along the bottom of Markets, and of Trade between lg and xl (from xl the Trade page's market list does its job). **Desktop only (lg and up)**: hidden on phones and tablets by request. Logo, symbol, price and 24h change, pauses under the pointer, every coin a button that loads it into the terminal (`MarketTradeTicker.tsx`) |

## Colour

Tokens live in `src/index.css` (`:root` light, `.dark` dark) as space-separated RGB so Tailwind can add opacity.

| Token | Light | Use |
| --- | --- | --- |
| `--bg` | `221 224 240` | Page wash base |
| `--panel` | `255 255 255` | White cards |
| `--panel2` | `242 242 247` | Quiet fills, inputs on a card |
| `--fg` / `--muted` | `24 23 26` / `104 104 118` | Text (muted is 5.4:1 on white) |
| `--accent` | `27 26 29` | Near-black fill. In dark it flips to near-white |
| `--up` / `--down` | `20 128 104` / `200 55 66` | Text for gain and loss, always next to a sign or word |
| `--pill-up` / `--pill-down` | `226 245 239` / `251 230 230` | Change pill backgrounds |
| `--candle-up` / `--candle-down` | `62 199 165` / `247 209 103` | Candles and sparklines |
| `--brand` | `81 49 250` (dark `127 160 250`) | Brand indigo, and periwinkle on dark where indigo is too dark for text. Allowed as text and in the logo |

The accent is chosen in Settings: Ink (default), or one of the indigo tones Indigo `#5131FA`, Deep indigo `#3B1BDA`, Pale indigo `#C2C4FE`, Periwinkle `#7FA0FA` (`src/brand/palette.ts`, the same palette as the Brand kit page; one hue, no purple; the saved keys `violet` and `lavender` now point at the deep and the pale indigo, so saved choices survive). It always carries its own text colour (`ACCENTS` in `settings.tsx`). Names from older builds map to the brand indigo. Both light and dark ship; light is the default. Dark is obsidian and slate (page 8 9 12, card 16 18 23, raised 26 29 36, hairline 40 44 54, brand periwinkle 127 160 250), neutral rather than violet, with one faint indigo glow.

## Rules

- The footer is shown on the landing page and on the information pages (Docs, API reference, SDK, Changelog, Announcements, Brand kit), never on an app screen. It carries no backend or keeper status text. It is a flat deep-indigo card (`bg-tactora-deep`, neutral obsidian in dark) with Font Awesome Free icons: round brand buttons for the social links that are configured (GitHub always), a small solid icon before each link, real `<a href>` addresses for our own pages. Icons come from the `@fortawesome` npm packages through `components/Icon.tsx` (one icon, one named import, sized by the parent's font size, stylesheet bundled, no CDN or kit script); an icon next to a text label is decoration, an icon-only control needs an aria-label.
- Brand assets (logo, colours, type, images, motion, avatars, partner banners) live in the Brand kit page (`/brand-kit`) and are built by scripts, see `docs/brand-kit.md`. Do not redraw the logo by hand: change `scripts/brand/logo-geometry.ts` and rebuild.
- Anything that is not live says so where it appears: Liquidity Hub is Coming soon (no figures, no notify form), the SDK is a preview, announcements are demo data, API samples are marked sample responses.
- The Trade page is a three-column terminal (2026-12-28, after a Titan-style reference supplied by the user): a market list (`MarketList.tsx`: All, Your tokens, Watchlist, search, Top/Trending/Gainers/Losers, FDV and 24h volume per coin; from xl), one chart card with the token's figures on top (`MarketHeader` inside `ChartCard`: token, price with its 24h move, 24h volume, liquidity, FDV and the watchlist star, on one row from 2xl; nothing else) and the order and history tabs under it (always on one line, with a small "this token only" box on the tabs that have it), and the order panel on the right (order type, Buy/Sell, Pay with, quick shares, Receive, price line, one big button, exit-order shortcuts). From 1800px the pool's trades get their own column. Below lg one section shows at a time (Order, Chart, Orders, Account). Keep it compact: the tabs under the chart and their first rows must stay on screen at 1536x695. Only the market list and the trades column scroll inside themselves. Figures that no free source gives (holders, market cap, order book) are left out, never estimated. Nothing is said or offered twice (2026-12-28, on request): the price's source is named once, in the line under the chart; chart style, volume bars and the moving average are set in Settings, Chart, so the chart has only timeframes, full screen and the open-order lines; contract, pool, explorer and DexScreener links and the trade count are in the Info tab; the oracle price is in the order form. Tokens with no market are left out of the lists, the picker and the search (`withMarket`), and are reached by pasting the full address or through Your tokens and Watchlist.
- Pages start at the top, fade in without sliding, and phones never slide content (Reveal only fades on screens under 768px).
- The landing page is an editorial page (redesigned 2026-12-20): large Geist type, hairline rules (`border-ink/15`) instead of boxes and cards, indigo as the one accent, generous and uneven spacing between sections, the app wash untouched behind it. In order: headline with the real parser's reading of a sentence on a deep band that plays the `hero-loop` film; every order type (three plain lines, then a ruled list); live prices on the `blades-light` film (dark theme: a flat deep band); what surrounds the order as a ruled list with no icons; the Liquidity Hub band (Coming soon, no figures); docs, API and SDK as three large rows; what to know before trading (not audited, public contract); four questions; a closing line with the `mark-indigo` film. No gradients except the scrim that keeps text readable over a film, no background grids, no icon tiles, no feature-card grid. Text on the wash is ink at 70 to 75 percent, which is legible on the wash in both themes.
- Soft depth only: glass frames and white cards with `shadow-card`. No glow, no neon, no gradient fills on controls.
- No emoji, no em dashes, no tracked or all-caps labels, no eyebrows above headings, no decorative status dots (a dot marks a real state, such as a service being up or down).
- Every number on the landing page is live or a plain fact about the product. No invented users, volume, TVL, partners, audits or testimonials. Where something is not done (an audit, a mainnet contract), the page says so.
- The landing page answers the visitor's questions in order: who it is for, whether to trust it, whether it understands the problem, what they get, how it works, what it costs, what if it goes wrong.
- The Agent never looks like it executed something it only proposed. A proposal says so, and the wallet approval is a separate, visible step.
- Mobile is an app shell: compact header, floating bottom tab bar, 44px targets, safe-area padding and 16px inputs so iOS does not zoom. The page never scrolls sideways.
- Focus is a visible 2px ring everywhere (`:focus-visible`). Status is never colour only: gains and losses carry a sign, states carry words.
- Motion goes through `components/motion.tsx` and obeys Settings > Motion and `prefers-reduced-motion`.
- Chart colours are read from the CSS tokens (`cssRgb` in `PriceChart.tsx`), so a theme or accent change recolours the chart.
