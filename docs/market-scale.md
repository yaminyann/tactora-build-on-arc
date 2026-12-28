# মার্কেট ডেটা স্কেল ও Trade পেজ: প্ল্যান ও ট্র্যাকিং

শাখা: `feat/market-scale` (`main` থেকে, 2026-12-28)

## যা পাওয়া গেছে

**Argus (argus.world)**
- নিজেদের সার্ভার চেইন থেকে ট্রেড index করে। তালিকা এক অনুরোধে আসে (`/api/board`), আগে থেকে তৈরি snapshot থেকে (`x-market-cache: fresh`, বয়স ~26 সেকেন্ড)। sparkline, holders, trades সবই তাদের নিজের index থেকে।
- চার্ট তাদের নিজের নয়: GeckoTerminal-এর embed iframe, যা প্রতি ভিজিটরের ব্রাউজারে লোড হয়।

**Tactora কেন আটকায় (যাচাই করা)**
- Key ছাড়া GeckoTerminal মিনিটে ~5টা candle অনুরোধ নেয়। ১৫ জন ১৫টা কয়েন খুললে: 1h চার্টে ১০ জন `CHART_BUSY`, 5m-এ ১৫ জনই। Front end বারবার চেষ্টা করে, তাই "লোডিং" থাকে।
- লাইভ সাইটে এখনো PR 28-এর আগের code (`/api/market/sparks` 404): প্রতি Markets পেজে ~45টা অনুরোধ।
- সাইট Cloudflare-এর পেছনে। `TRUSTED_PROXY_HOPS=2`-এ rate limit-এর key হয় Cloudflare-এর IP, মানে অনেক ব্যবহারকারী একই ঝুড়িতে।

**ফ্রি উৎস**
- Arc public RPC (Circle, Blockdaemon, QuickNode; dRPC ফ্রি প্ল্যান `getLogs` 100 block-এ সীমিত): প্রতি swap event `blockTimestamp` সহ। block 0.5 সেকেন্ড, দিনে ~21,000 swap।
- DEX-গুলো তিন ধরনের event দেয়: v3 `Swap` (Uniswap v3, Aero Slipstream), Uniswap v4 PoolManager `Swap` (Argus, Faze, Peach সহ), আর v2 `Swap` + `Sync` (Dyorswap)।
- Blockdaemon-এর public node পুরনো block রাখে না (শুধু সাম্প্রতিক কয়েক দিন), তাই তাকে শুধু পুরনো অনুরোধ থেকে বাদ রাখা হয়।
- চেইন থেকে হিসাব করা দাম GeckoTerminal-এর সাথে ±1.3%-এর মধ্যে। বড় ফারাকটা 1% ফি-র পুলে, আর সেটা ফি: Gecko দেয় লেনদেনের দাম, আমরা পুলের মাঝের দাম।
- DexPaprika: key ছাড়া `402` (ব্যবহার করা হয়নি)।

## আর্কিটেকচার

1. **চেইন টেপ** (`server/market/tape.ts`): RPC থেকে সব swap পড়ে (আগে সাম্প্রতিক, পেছনে 7 দিন, তারপর প্রতি 3 সেকেন্ডে নতুন)। রাখে 1m bar (4 দিন), 1h bar (7 দিন), পুল প্রতি শেষ 60টা ট্রেড। খরচ ব্যবহারকারীর সংখ্যার ওপর নির্ভর করে না।
2. **Fallback শৃঙ্খল**
   - দাম, 24h বদল, volume: টেপ → DexScreener → GeckoTerminal
   - পুল খোঁজা ও liquidity: DexScreener → GeckoTerminal pool list
   - Candle: টেপ (1m থেকে 1h), লম্বা ইতিহাস GeckoTerminal (4h, 1D, 1W; cache) → শুধু GeckoTerminal → CoinGecko (ঐচ্ছিক key) → পুরনো cache
   - দিনের লাইন, high, low: টেপ → SparkStore (GeckoTerminal)
   - RPC: ফ্রি endpoint-গুলোতে failover, ঐচ্ছিক `RPC_PRIMARY_URL_Arc`
3. **Cache ও de-dup**: route প্রতি stale-while-revalidate cache (একই জিনিসের জন্য একটাই upstream কল), `Cache-Control` হেডার, nginx micro-cache (`/api/market/`, `/api/tokens`)।
4. **Rate limit**: Cloudflare-এর পেছনে আসল IP, পাবলিক মার্কেট রিডের আলাদা বড় সীমা।

## Trade পেজের বদল (নতুন লেআউট, 2026-12-28)

রেফারেন্স: titan.exchange/pro (spot)। নিজেদের ডিজাইন নিয়ম (`DESIGN.md`: glass panel, pill, ink accent, emoji বা em dash নয়) রেখে।

- বাঁয়ে মার্কেট তালিকা (১২৮০px থেকে): All / Your tokens / Watchlist, সার্চ, Top/Trending/Gainers/Losers, প্রতিটা কয়েনে দাম, 24h বদল, FDV ও ভলিউম।
- মাঝে এক কার্ডে টোকেন হেডার (দাম ও 24h বদল, ভলিউম, liquidity, FDV আর watchlist তারা; চওড়া স্ক্রিনে এক সারিতে) আর Chart/Info (O H L C, ভলিউম, MA, full screen, খোলা অর্ডারের দাম-রেখা)। দামের উৎস শুধু একবার, চার্টের নিচে। ব্যবহারকারীর অনুরোধে (2026-12-28) সরানো হয়েছে: Arc price, 24h range, ছবি সেভ, UTC ঘড়ি, হেডারের trades সংখ্যা, oracle দাম আর কপি/explorer/DexScreener আইকন (সব Info ট্যাব আর অর্ডার ফর্মে আছে), চার্টের line/candle, Vol, MA বোতাম (Settings > Chart) আর %/Log/Auto।
- যে টোকেনের কোনো বাজার নেই (pool নেই বা liquidity ১,০০০ ডলারের নিচে) সেগুলো তালিকা, বাছাই আর সার্চে দেখানো হয় না। পুরো ঠিকানা পেস্ট করলে, বা ওয়ালেটে বা watchlist-এ থাকলে খোলা যায়।
- চার্টের নিচে ট্যাব (সবসময় এক লাইনে): Trades, Holdings, Orders, DCA, History, My trades, Fees, Positions। ১৮০০px থেকে trades আলাদা কলামে।
- ডানে অর্ডার প্যানেল: Market/Limit/Stops/DCA, Buy/Sell, Pay with, 10% থেকে Max, Receive, দামের লাইন, বড় বোতাম, Exit orders (আলাদা অর্ডারের শর্টকাট, swap-এর সাথে জোড়া নয়)।
- ওপরের navbar ৪৮px: logo-র পাশে page link, মাঝে token ও page খোঁজার search (`/`), ডানে Deposit, wallet, theme, settings।
- ১২৮০px-এর নিচে তালিকার বদলে নিচের price tape। ফোনে Order / Chart / Orders / Account।
- যা নেই, কারণ ফ্রি নির্ভরযোগ্য উৎস নেই: holders, market cap (FDV দেখাই), order book। কোনো সংখ্যা অনুমান করে দেখানো হয় না।

## টেস্ট চেকলিস্ট (2026-12-28)

- [x] Unit test: টেপের হিসাব (v2/v3/v4, দাম, buy/sell, bar, merge), RPC pool, client IP, SWR cache
- [x] `bun test` (1514 pass, 25 skip: Redis/Postgres লাগে), type-check (web ও server), lint, build
- [x] সংখ্যা GeckoTerminal-এর সাথে: সবচেয়ে ব্যস্ত ১৫টা পুলে 24h volume প্রায় হুবহু (0.1%-এর মধ্যে), trade সংখ্যা প্রায় সমান, দাম ±1.3%
- [x] Load test, 1,000 ব্যবহারকারী: API-তে সরাসরি 25,032 অনুরোধ, সব 200, p99 4ms; nginx হয়ে 19,376 অনুরোধ, সব 200, 98% cache থেকে, p99 40ms। সরাসরি পরীক্ষায় ফ্রি উৎসে মোট ডাক: RPC 79, DexScreener 44, GeckoTerminal 5, একটাও 429 নয়।
- [x] লোকাল ব্রাউজার: Markets, Trade (cirBTC, EURC, ARGUS, ARCAT), Recent trades, Pool info, dark theme, ফোন ভিউ (375px, পাশে scroll নেই)
- [ ] লাইভে deploy-এর পর: `TACTORA_TAG` নতুন commit-এ, Redeploy, তারপর Markets ও Trade দেখা

নতুন করে চালু হলে চেইনের এক সপ্তাহ পড়তে ~৩ মিনিট লাগে (প্রথম ২৫ ঘণ্টা ~১০ সেকেন্ডে)। ততক্ষণ লম্বা চার্টে GeckoTerminal। `RPC_PRIMARY_URL_Arc` (paid key) দিলে আরও দ্রুত ও স্থির হবে।
