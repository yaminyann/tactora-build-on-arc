# Markets page

The Markets page (`/markets`, key `g` then `m`) lists the markets that exist on Arc, with real data only. Nothing on it is generated or
estimated. A figure that is not available is shown as a dash.

## What is on the page

- Hero: a brand film (`BrandVideo`, `hero-loop` from `public/brand/video/`, a quiet loop of the mark on the deep field; a still poster when motion is reduced or off) with the title, a Live badge naming the data
  source, and two buttons (Open Trade, Ask the Agent). It shows no figures of its own.
- Three equal cards: Trending pairs (Volume or New), Top movers (Gainers or Losers) and Deepest liquidity (the five markets with the
  biggest pools, from the same rows as the table). Each row opens the trade.
- The market table: favorites star, last price, 24h high and low, 24h volume, 24h change, a sparkline, and a Trade button. Tabs Top,
  Favorites, New, Gainers, Losers; every sortable column; `/` focuses the filter box; paged.
- A live price tape along the bottom (`MarketTicker.tsx`).

## Where the data comes from

| Figure | Source |
| --- | --- |
| Price, 24h change, 24h volume, liquidity | DexScreener pools on Arc, through the backend |
| Sparkline, 24h high and low | GeckoTerminal hourly candles (last 24 bars) |
| Volume trend | GeckoTerminal hourly volume of the top five pools |
| Test tokens (tBTC, tETH, tSOL, EURC, ...) on Testnet | Coinbase reference price and candles, no volume or liquidity |

Backend routes (no key, cached): `GET /market/board?chainId=`, `GET /market/spark?chainId=&token=`, `GET /market/trend?chainId=`
(`server/market/board.ts`, `server/index.ts`). Markets need at least $1,000 of liquidity. GeckoTerminal calls are limited by
`GECKO_CALLS_PER_MIN`; sparklines keep part of that budget back (`reserve`) so the Trade chart is never starved, and a row that could not
load shows a quiet "busy" state and retries.

## Sources, fallbacks and limits

Two free public APIs, no key, with the second one standing in for the first:

| Need | First source | Fallback |
| --- | --- | --- |
| Pools of the listed tokens (price, 24h change, volume, liquidity) | DexScreener, 30 tokens per call, cached 60 s | GeckoTerminal's list of the network's busiest pools (`/networks/arc/pools`, up to 5 pages, cached 5 min), read through the same picker |
| One token's pool (Trade page price) | DexScreener | the same network list; a token it does not list is an **error**, never "no market" |
| Whole-chain volume, active pools, liquidity | GeckoTerminal network pool list | DexScreener pools of the listed tokens, labelled "listed tokens" |
| Candles, sparklines, hourly volume | GeckoTerminal | the last good answer, marked stale |
| Token list (what can be traded) | KyberSwap registry | the last good list |

Protection against limits (`server/market/dex.ts`): every upstream call is cached, identical concurrent requests share one call, GeckoTerminal calls
are held under `GECKO_CALLS_PER_MIN` (default 24, the public limit is about 30) with 8 kept free for the Trade chart, a run that is cut short
(budget or a 429 part way) returns what it read, says so (`coverage: top`) and asks again after 60 s instead of 5 minutes, and a failed call
serves the last good answer. If both sources fail the endpoint answers 502 and the page says "unavailable": no number is ever filled in.

To grow past one process: put Redis-backed caching in front of `/market/*` (the response cache and `TtlCache` already support it), run
more than one api replica (they share the cache), or use a paid GeckoTerminal/CoinGecko key for a higher limit. The listed-token list
is the other limit: markets of tokens outside the KyberSwap registry count toward the chain volume but have no row (they cannot be traded here).

## Spot volume (route only)

The page no longer draws a Spot volume card: a single whole-chain figure needs more sources than the free ones give. The route stays (the
hero's Live badge reads its source and time) and may feed a future card.

`GET /market/activity?chainId=5042` returns the headline of the card: `totalVolume24hUsd`, `totalLiquidityUsd`, `activePools`, `pools`,
`shares` (the five busiest pools and "Other pools" as fractions of the total), `trackedVolume24hUsd` (the table's markets, each token's deepest pool),
and two labels: `source` (geckoterminal or dexscreener) and `coverage` (`all` pools, the `top` pools only, or the pools of the `tracked` tokens).
Each pool is counted once (by pool address), a pool with no liquidity is skipped, and the page writes the coverage in words under the figure
("Counted over the 10 busiest pools on Arc. Source: GeckoTerminal."), so a partial figure is never presented as the whole. The old figure was
the deepest pool of each listed token only, which understates the chain whenever a token trades in several pools.

## The price tape on the Trade page

The small coin cards under the Trade chart were replaced by the same marquee the Markets page uses (`MarketTicker.tsx`), fixed along
the bottom edge. `MarketTradeTicker.tsx` feeds it the same rows as the Markets page (same hooks, same Mainnet marking) and every coin is
a button. A coin of the current network loads into the chart and the order form; a Mainnet-only coin on Testnet opens the Mainnet prompt
(`MainnetPrompt.tsx`, shared with the Markets page) first. Choosing "Switch to Arc Mainnet" changes the network, selects the coin at once,
and then asks a connected wallet to follow. Browser check: `scripts/verify-trade-ticker.ts`.

## The Mainnet fallback and the trade warning

Arc Testnet has no DEX pools, so most real markets exist on Mainnet only. The rule, in `src/trading/markets.ts`:

1. On Mainnet every row is a Mainnet market.
2. On Testnet the table starts with the Testnet tokens, then adds the Mainnet markets that have no Testnet token (a symbol a test token
   already carries is not repeated). Their numbers are real Arc Mainnet (chain 5042) data and each row carries a **Mainnet data** mark; a
   notice above the table says so.
3. Pressing Trade on a Testnet market opens the Trade page on that token (`pickMarketForTrade`).
4. Pressing Trade on a Mainnet-only market while on Testnet does not pretend a Testnet trade exists. It opens a prompt: the market is a
   Mainnet market, nothing can be traded on Testnet, Mainnet uses real funds. The buttons are "Stay on Testnet" and "Switch to Mainnet
   and trade", which changes the network and then opens the Trade page on the token. The wallet is not touched until the user acts.

The Agent follows the same rule (see below): a buy or sell of a Mainnet-only token on Testnet gets a plain answer with the real Mainnet
figures and an instruction to switch the network; no confirmation card is built.

## Agent: markets and answer formats

New read-only commands in the strict grammar (`parser.ts`): `markets`, `top gainers`, `top losers`, `new markets`, `market <token>`,
`compare <a> and <b>`. Plain wording in English, Bangla, Banglish, Hindi and Hinglish maps to them (`marketIntent.ts`), for example
"how is bitcoin doing today" or "aaj market kemon". Answers are built in `marketAnswers.ts` from the same board the page uses
(`marketData.ts`), so the Agent and the page never disagree.

Any message may ask for a format (`formats.ts`): **table**, **bullets**, **short summary** ("briefly", "in short"), **JSON or code**
(a fenced block with a Copy button), **comparison**, and **step by step** (for actions: a numbered list of what will happen and what
the wallet will ask). The wording is removed before the message is parsed, so `buy 10 USDC of tBTC step by step` is the same trade
request as without it. A bare "as json" or "as a table" re-shows the last answer in that format. The format only rearranges data the
answer already holds; it never adds a figure. The confirmation card also shows "Your wallet will ask", derived from the plan lines
(network fee, gasless relay when it applies), so the signing step is transparent. `ArcForwarder` and every contract are unchanged;
each action is still signed once, in the wallet.

## Checks

- `tests/markets-page.test.ts`, `tests/agent-markets.test.ts` (`bun test`)
- Browser: `scripts/verify-agent-markets.ts` (page, filters, favorites, the Mainnet prompt, Agent answers and formats, a cancelled trade
  card). Run with `SITE=http://localhost:5173 bun --env-file=.env.stack --env-file=.env.v4 run scripts/verify-agent-markets.ts`.
