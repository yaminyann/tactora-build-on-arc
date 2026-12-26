# Markets page

The Markets page (`/markets`, key `g` then `m`) lists the markets that exist on Arc, with real data only. Nothing on it is generated or
estimated. A figure that is not available is shown as a dash.

## What is on the page

- Hero: a brand film (`BrandVideo`, `hero-loop` from `public/brand/video/`, a quiet loop of the mark on the deep field; a still poster when motion is reduced or off) with the title, a Live badge naming the data
  source, and two buttons (Open Trade, Ask the Agent). It shows no figures of its own.
- Three equal cards: Trending pairs (Volume or New), Top movers (Gainers or Losers) and Deepest liquidity (the five markets with the
  biggest pools, from the same rows as the table). Each row opens the trade.
- The market table: favorites star, last price, 24h high and low, 24h volume, 24h change, a sparkline, and a Trade button. Tabs Top,
  Favorites, Trending, New, Gainers; every sortable column; `/` focuses the filter box; paged.
- A live price tape along the bottom (`MarketTicker.tsx`).

## Where the data comes from

| Figure | Source |
| --- | --- |
| Price, 24h change, 24h volume, liquidity | DexScreener pools on Arc, through the backend |
| Sparkline, 24h high and low | GeckoTerminal hourly candles of the last 24 hours (`src/lib/dayStats.ts`, also used by the Trade header) |
| Volume trend | GeckoTerminal hourly volume of the top five pools |

Backend routes (no key, cached): `GET /market/board?chainId=`, `GET /market/sparks?chainId=`, `GET /market/spark?chainId=&token=`,
`GET /market/trend?chainId=` (`server/market/board.ts`, `sparks.ts`, `server/index.ts`). Markets need at least $1,000 of liquidity.

## Day lines, highs and lows

GeckoTerminal answers about 5 calls a minute without a key and one market is one call, so the page does not ask for candles when it is
opened. `SparkStore` (`server/market/sparks.ts`) reads the markets one at a time in the background, at most two calls a minute (the rest
stays for the Trade chart), the longest-waiting first. The first page that asks for markets starts it. A market is read again after 20
minutes while somebody is looking and after an hour otherwise, so every market of a list of 47 is read once within about 25 minutes of a
first start. Candles a Trade chart reads (5m, 15m, 1h) fill their market too. What was read is kept in `DATA_DIR/market-sparks.json` (and
Redis when there are several api replicas, where only one of them reads), so a restart or a deploy does not start from nothing. Candles
older than six hours give no numbers. A market not read yet shows a small pulse; one whose pool has no candles shows a dash. The background
reading never uses the CoinGecko key: that is for charts people open.

## Sources, fallbacks and limits

Two free public APIs, no key, with the second one standing in for the first:

| Need | First source | Fallback |
| --- | --- | --- |
| Pools of the listed tokens (price, 24h change, volume, liquidity) | DexScreener, 30 tokens per call, cached 60 s | GeckoTerminal's list of the network's busiest pools (`/networks/arc/pools`, up to 2 pages, cached 15 min), read through the same picker |
| One token's pool (Trade page price) | DexScreener | the same network list; a token it does not list is an **error**, never "no market" |
| Whole-chain volume, active pools, liquidity | GeckoTerminal network pool list | DexScreener pools of the listed tokens, labelled "listed tokens" |
| Candles, sparklines, hourly volume | GeckoTerminal | the last good answer, marked stale |
| Token list (what can be traded) | KyberSwap registry | the last good list |

Protection against limits (`server/market/dex.ts`): every upstream call is cached, identical concurrent requests share one call, GeckoTerminal calls
are held under `GECKO_CALLS_PER_MIN` (5, about what the service allows without a key) with part kept free for the Trade chart, an optional free CoinGecko Demo key (`COINGECKO_API_KEY`) takes the calls beyond that, a 429 pauses the keyless calls for a minute, a run that is cut short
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
the bottom edge. `MarketTradeTicker.tsx` feeds it the same rows as the Markets page (same hooks) and every coin is
a button. Pressing a coin loads it into the chart and the order form.

## Agent: markets and answer formats

New read-only commands in the strict grammar (`parser.ts`): `markets`, `top gainers`, `top losers`, `new markets`, `market <token>`,
`compare <a> and <b>`. Plain wording in English, Bangla, Banglish, Hindi and Hinglish maps to them (`marketIntent.ts`), for example
"how is bitcoin doing today" or "aaj market kemon". Answers are built in `marketAnswers.ts` from the same board the page uses
(`marketData.ts`), so the Agent and the page never disagree.

Any message may ask for a format (`formats.ts`): **table**, **bullets**, **short summary** ("briefly", "in short"), **JSON or code**
(a fenced block with a Copy button), **comparison**, and **step by step** (for actions: a numbered list of what will happen and what
the wallet will ask). The wording is removed before the message is parsed, so `buy 10 USDC of cirBTC step by step` is the same trade
request as without it. A bare "as json" or "as a table" re-shows the last answer in that format. The format only rearranges data the
answer already holds; it never adds a figure. The confirmation card also shows "Your wallet will ask", derived from the plan lines
(network fee, gasless relay when it applies), so the signing step is transparent. `ArcForwarder` and every contract are unchanged;
each action is still signed once, in the wallet.

## Checks

- `tests/markets-page.test.ts`, `tests/sparks.test.ts`, `tests/agent-markets.test.ts` (`bun test`)
