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
| Which pools exist, liquidity | DexScreener pools on Arc, through the backend |
| Price, 24h change, 24h volume, trade counts | The chain itself (every swap, `server/market/tape.ts`), else DexScreener |
| Sparkline, 24h high and low | The chain once it holds the whole day, else GeckoTerminal hourly candles (`src/lib/dayStats.ts`, also used by the Trade header for its 24h change) |
| Volume trend | GeckoTerminal hourly volume of the top five pools |

Backend routes (no key, cached): `GET /market/board?chainId=`, `GET /market/sparks?chainId=`, `GET /market/spark?chainId=&token=`,
`GET /market/trend?chainId=` (`server/market/board.ts`, `sparks.ts`, `server/index.ts`). Markets need at least $1,000 of liquidity.

## The chain tape

The free APIs answer only a few calls a minute, so many visitors at once were left waiting. The api process reads the chain
itself, once whatever the number of visitors: the `Swap` events of Uniswap v3 style pools (Uniswap v3, Aero Slipstream), Uniswap v4
(from its PoolManager) and v2 style pairs (with their `Sync`, for the price after the trade). It reads backwards from the newest
block (the last day is in within seconds, the week in about three minutes over the public RPCs), then new blocks every 3 seconds, and
keeps one minute bars for 4 days, hourly bars for 7 days and the newest 60 trades per pool, in memory (about 150 MB for the process).
Arc is final at once, so there are no reorgs to undo.

- Prices are pool mid prices in USD: the raw ratio is turned by the token order and decimals that agree with the price DexScreener
  lists, and a pool quoted in another token uses that token's own USDC pool. On 1% fee pools this differs from GeckoTerminal by about
  the fee (they chart what a trade paid).
- Candles 1m to 1h come from the chain alone when it reaches far enough back; longer ones are GeckoTerminal history with the chain's
  recent candles over it (`source` in the answer says which).
- A pool with no swap in the window, or of another kind, has nothing here and the APIs answer as before. `MARKET_TAPE=off` turns the
  tape off. It uses `RPC_URL_Arc` (or the public list) and spreads its reads over the endpoints.
- Every `/market/*` answer is worked out once every few seconds and served from memory (stale while it refreshes), and nginx keeps a
  copy too (`deploy/market-proxy.conf`), so the cost does not grow with the number of visitors.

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

Behind the tape, two free public APIs, no key, with the second one standing in for the first:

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

To grow past one process: run more than one api replica (each reads the chain itself, and nginx shares one cached answer between
visitors), set a paid RPC as `RPC_PRIMARY_URL_Arc`, or use a paid GeckoTerminal/CoinGecko key for longer chart history. Load test:
`bun scripts/load-test-markets.ts --url http://localhost:3001 --users 1000 --metrics http://localhost:3001/metrics` (the API needs
`TRUSTED_PROXY_HOPS=2`, as behind Coolify). The listed-token list is the other limit: markets of tokens outside the KyberSwap registry
count toward the chain volume but have no row (they cannot be traded here).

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
the bottom edge. Since 2026-12-28 it shows on Trade only between lg and xl: from xl the market list (`MarketList.tsx`) does its job. `MarketTradeTicker.tsx` feeds it the same rows as the Markets page (same hooks) and every coin is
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
