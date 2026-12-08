# Tactora design direction

Tactora (tactora.xyz) is an intelligent on-chain trading platform on Arc: advanced order tools and natural-language AI agents, from the user's own wallet. Read this before touching UI.

Design read: a soft glass trading terminal. A lavender and peach wash across the whole viewport (no outer frame), white cards on frosted panels, pill controls, a near-black primary action. It matches the supplied Voltrex reference screens (desktop and mobile). Real product shown working, no mock windows.

## Look

| Part | Decision |
| --- | --- |
| Page | `.app-bg`: a pale lavender to peach wash that fills the full width and height. Header, page and footer sit directly on it; there is no outer frame or inset |
| Panels | `.glass` (Panel `glass`): frosted white at 55 to 60 percent, blurred, no hard border. Inside it, plain white cards (`bg-panel`, 18 to 22px radius, `shadow-card`) hold inputs, tiles and tables |
| Header | Logo left, centred pill nav (the active page is a white pill with a soft shadow), right side: wallet pill, network chip, round icon buttons. On phones: compact bar with a menu, and a floating bottom tab bar (`BottomNav.tsx`) |
| Controls | Everything tappable is a pill (`rounded-full`): tabs, timeframe chips, quick percentages, buttons. The selected state is a near-black fill with white text (`bg-accent text-accent-ink`) |
| Primary action | Full-width near-black pill (`Button` variant `primary`, `buy`, `sell`). It greys out until the form is valid |
| Type | DM Sans for everything, regular weight for big numbers (price is 44 to 56px), tabular numerals (`.num`). No monospace, no tracked capitals |
| Numbers | Big amount fields with the unit on the right (`Field`), plain label and value rows (`Row`), no boxes around summaries |
| Charts | Candles in mint (`--candle-up`) and butter (`--candle-down`), a faint horizontal grid only, a dashed black crosshair with a black price label |
| Price tape | The Markets page's marquee (`MarketTicker.tsx`) fixed along the bottom of Trade and Markets: logo, symbol, price and 24h change, pauses under the pointer, every coin a button that loads it into the terminal (`MarketTradeTicker.tsx`) |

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
| `--brand` | `91 63 208` | The Tactora purple, allowed as text and in the logo |

The accent is chosen in Settings: Ink (default), or one of the logo colours `#7138FF`, `#963BFF`, `#C18AFF`, `#E5C5FF`. It always carries its own text colour (`ACCENTS` in `settings.tsx`). Names from older builds map to the brand purple. Both light and dark ship; light is the default. Dark is obsidian and slate (page 8 9 12, card 16 18 23, raised 26 29 36, hairline 40 44 54, soft indigo brand 143 153 255), neutral rather than violet, with one faint indigo glow.

## Rules

- The footer is shown to visitors only. A connected wallet never sees it. It carries no backend or keeper status text.
- The Trade page has no inner scrollbars: the right column is sticky on tall screens, the order tabs run full width under both columns, and the market row fills its grid (eight cards).
- Pages start at the top, fade in without sliding, and phones never slide content (Reveal only fades on screens under 768px).
- The landing page is short and visual: headline with the circled word, a prompt that runs the real parser into stacked cards, a dark live-prices band, one product card, a trust row that says the contract is not audited, four questions, a closing card.
- Soft depth only: glass frames and white cards with `shadow-card`. No glow, no neon, no gradient fills on controls.
- No emoji, no em dashes, no tracked or all-caps labels, no eyebrows above headings, no decorative status dots (a dot marks a real state, such as testnet or mainnet).
- Every number on the landing page is live or a plain fact about the product. No invented users, volume, TVL, partners, audits or testimonials. Where something is not done (an audit, a mainnet contract), the page says so.
- The landing page answers the visitor's questions in order: who it is for, whether to trust it, whether it understands the problem, what they get, how it works, what it costs, what if it goes wrong.
- The Agent never looks like it executed something it only proposed. A proposal says so, and the wallet approval is a separate, visible step.
- Mobile is an app shell: compact header, floating bottom tab bar, 44px targets, safe-area padding and 16px inputs so iOS does not zoom. The page never scrolls sideways.
- Focus is a visible 2px ring everywhere (`:focus-visible`). Status is never colour only: gains and losses carry a sign, states carry words.
- Motion goes through `components/motion.tsx` and obeys Settings > Motion and `prefers-reduced-motion`.
- Chart colours are read from the CSS tokens (`cssRgb` in `PriceChart.tsx`), so a theme or accent change recolours the chart.
