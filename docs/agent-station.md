# Agent Station

Type a command, read the exact terms back, say yes, and the agent sends it. It covers everything the forms do: market buy and sell, limit, stop-loss, take-profit, stop-limit, trailing stop, OCO, DCA, and cancel, pause and resume.

You can **chat in plain words** ("sell half my bitcoin if it falls to 80k") or type a command. Underneath, every action is **one command of a small fixed grammar** (`src/trading/agent/parser.ts`), and the same text always gives the same result. Understanding your message costs nothing by default:

1. **Strict grammar** (`parser.ts`). Typed commands are read exactly. A common token name is mapped to the listed symbol ("bitcoin" to cirBTC).
2. **Built-in chat rules** (`chat.ts`, runs in your browser, no network, no model, no cost). Plain wording is rewritten into a command and shown ("I read that as: stop loss 50% cirBTC at 80000"). The rules also answer questions about order types, why an order is waiting, the oracle, the network, wallets, refunds and what Tactora does not do (English and Bangla written in Latin letters), and suggest setups from what you hold. When a detail is missing (amount, price, duration) they ask for it instead of guessing.
3. **Optional language model** (`server/agent-llm.ts`, `server/agent-chat.ts`, off by default). Only when the admin switches it on, wording the rules could not read is sent to an OpenAI-compatible endpoint: OpenRouter, Google Gemini, OpenAI or your own server. The admin picks a primary model and an optional fallback on the Platform page. The model is given the Tactora facts in `src/trading/agent/knowledge.ts` and the network the trader is on, answers only about Tactora, and replies in the language the trader wrote. Keep that file true to the app when behaviour changes. See below.

Whichever route produced it, the result is the same: one command, a plan built from live data, a readback with exact numbers, your yes, and a wallet signature. Nothing in this chain can skip those steps.

## The flow

1. You type a command. Read-only ones (`help`, `balance`, `orders`, `price cirBTC`) answer at once.
2. For an action, the agent builds a **plan from live data**: your real balance, the oracle price, a real quote from the aggregator, the contract's minimum order size. If something does not hold (not enough balance, stop above the price, token has no feed, no route) it says so and stops.
3. It shows the plan: action, amounts, prices, minimum output, slippage, expiry, fees, warnings. It asks **"Is this exactly what you want?"**
4. You answer `yes` (or click **Yes, run it**). `no` or **Cancel** drops it. Typing a new command replaces an unanswered one, so a stray "yes" can only confirm the latest command.
5. It runs the same contract calls as the forms (an exact-amount approval first if needed), then reports the result with transaction links.

A plan older than **one minute** is rebuilt and asked about again, because prices may have moved. A market swap is also re-quoted at send time and refused if the price got more than 0.5% worse than the one you confirmed.

## Where the Agent is

One conversation, two places.

- **Beside any page.** **Ask AI** in the header opens a panel with New chat, voice, open the full page and close. From 1340px wide it sits next to the page, which lays out like a narrower screen (`src/lib/dock.ts`, `postcss.config.js`); narrower it lies over the page, and on a phone it fills the screen. It stays open while you move between pages and is remembered for the browser tab. The panel does not ask for a signature by itself: it offers to sign in so the conversation is saved.
- **The Agent page** (`/agent`): New chat, Chat, Strategy Builder, Strategy History, Permission, Commands and the Voice replies and Share holdings switches beside the view. On a phone the views are tabs.

**New chat** starts a clean view. Nothing is deleted: the saved thread stays on the account, **Show earlier messages** brings it back, and the optional model is given only what came after. A proposal that was waiting is cancelled. While the model is answering, **Stop** ends it and nothing is prepared or sent.

## Chat

**Plain wording reaches the look-ups too**, in all five languages: "why is my order 12 not executed", "mera order kyun nahi bhara", "amar order execute hoy ni", "which tokens can i trade", "how much tbtc do i have", "is everything working", "my dca plans", "what is the status of order 12". A request with an action word (buy, sell, cancel...) is never turned into a look-up.

**More questions have fixed answers**: the difference between any two order types ("dca vs limit", "DCA ar limit order er moddhe difference ki" gives both explanations side by side), whether you can lose more than you put in, the cancel fee, what a stop-limit is, networks, deposits and withdrawals, official links (no handle is ever guessed). Greetings, thanks, goodbyes and a joke get a short in-scope reply, in the user's language where there is a translation.

**A miss is never a red wall.** A command word a letter or two off ("balnce", "ordres", "prise cirBTC") is offered back as a button, without calling the model. Anything else gets one friendly line, the three most useful buttons, and (when the operator's model is on) a real answer from it. A command the user did type (`buy cirBTC` with no amount) still gets its own precise error with an example.

Examples the built-in rules understand:

| You write | It reads |
| --- | --- |
| `I want to buy bitcoin for 10 dollars` | `buy 10 USDC of cirBTC` |
| `sell half my bitcoin if it falls to 80k` | `stop loss 50% cirBTC at 80000` |
| `sell all btc when it reaches 100k` | `take profit all cirBTC at 100000` |
| `sell all bitcoin if it drops 10%` | `stop loss all cirBTC at <10% below the oracle price>` |
| `buy 5 dollars of bitcoin every day for a week` | `dca 5 USDC into cirBTC daily for 7 days` |
| `put a 5% trailing stop on all my btc` | `trailing stop all cirBTC 5%` |
| `what is a stop loss?` | an explanation, with an example to edit |
| `what should I do?` | setups based on your holdings, each with its reason |

**Suggestions** come from simple risk rules on what you hold, not from predictions: an OCO (stop 5% below, target 10% above) or a 5% trailing stop for a token with no stop yet, a one-week DCA from half your free USDC, a limit buy 3% below the current price. Each says why, is labelled as not financial advice, and runs only after you tap it, see the exact terms and say yes.

**Missing details are asked for.** "buy bitcoin" asks how much USDC; a DCA without a length asks for one. Prices and amounts are never invented. A percentage move ("if it drops 5%") uses the oracle price shown in the answer.

## Languages

The agent reads and answers in **English, Bangla, Banglish** (Bangla in Latin letters), **Hindi and Hinglish**. Fixed rules on the device do the work (`src/trading/agent/lang.ts`): the language of a message is detected from its script and from word lists, Bangla and Hindi words for buy, sell and dollars (and non-Latin digits) are rewritten to the words the command rules know, and look-ups ("amar balance dekhao", "मेरा बैलेंस दिखाओ", "ফি কত") become read-only commands. Reply templates exist in all five languages; a phrase without a translation falls back to English. With the optional model on, free-form questions are answered in the language of the message, in the same tone.

The agent never states a figure from memory. Balance, orders, prices, trade history and fees are answered by the app from live data (wallet reads, the oracle, the indexer) and shown as tables. If the history service is down, it says so instead of guessing.

## Voice

Off until the backend has a speech key. **Input:** the microphone beside the box records up to 60 seconds in the browser, sends the clip to `POST /api/agent/transcribe` and gets text back (Groq `whisper-large-v3-turbo` when `GROQ_API_KEY` is set; OpenAI `whisper-1` only when `AGENT_STT_PROVIDER=openai`; `AGENT_STT_URL` points either at another Whisper-compatible server). English, Bangla, Banglish and Hindi are understood, and the token symbols are passed as a spelling hint. The audio is held in memory for that one request and never written anywhere; only the text, once sent, is saved as a normal chat message (with a `voice` flag). Limits: a per-client rate limit, `AGENT_STT_DAILY_CALLS` (500), a size cap by length and an audio type allowlist. A clip with no speech in it is dropped by its own no-speech scores.

**Output:** the speaker button in the side panel's title bar, or **Voice replies** on the Agent page (default muted, remembered on the device). Unmuted, the agent reads its replies aloud with the browser's own speech synthesis (no key, no cost). A table is summed up in one sentence ("5 of your 41 entries, page 1 of 9"), a proposal as its title and total fees.

**Safety:** speech only becomes text and goes through the same parser and readback as typing. A trade ends in the confirmation card and waits for **Confirm and sign**. A spoken "yes" never confirms: the agent explains that only the button signs. A spoken "no" does cancel.

## Reports: profit and loss, volume, fees, allocation

Ask in any supported language (`pnl`, "amar labh-khoti dekhao", "मेरा मुनाफ़ा", `volume`, `fees`, `allocation`). The answer is drawn in the chat from data, never as a picture:

- **KPI tiles** at a glance: Total PnL, Realized, Unrealized, Win rate, Volume, Net fees.
- **Interactive SVG charts** (no image, no chart library): the realized-PnL curve by day, daily volume bars, and a segmented fee bar (protocol fee, flat keeper fee, gas). Move the pointer over a point or bar, or focus the chart and use the arrow keys, to read the real figure for that day.
- **Progress bars** for PnL by token (green gain, red loss) and for portfolio allocation (share of value).
- **Tables** for the detailed trade and fee history (see above), 20 rows a page from the server.

How the numbers are worked out (`server/pnl.ts`, served by `GET /api/pnl`, cached 10 seconds): average cost in USDC over the wallet's own trade log (order fills, DCA buys, market swaps). A sell removes coins at the average cost; realized PnL is the USDC received (already after protocol and flat fee) minus that cost; win rate is profitable sells over sells with a known cost; volume is the USDC leg of each fill. Unrealized PnL is valued in the browser with the oracle prices it holds. Net fees are the protocol and flat fees from the contract's events plus the gas of the filling transactions (receipts, newest 60 trades). A sell of coins the log never saw bought has no known cost, so it counts in volume but not in profit or win rate, and the report says so. A coin with no price is left out of Unrealized and named in a note. A fee the logs cannot give (a batch, a swap with the fee in its price) is counted in a note, so Net fees is then "at least". Nothing is estimated. If the history service is down the agent says so.

Reports are saved in the conversation as data (not pixels) and drawn again after a reload; they show the figures as they were when asked.

## Streaming and many visitors

- **Everything on the chat and voice path is async**, so one visitor's slow model answer or RPC call never blocks another's request.
- **Streaming (SSE).** `POST /api/agent-chat` with `Accept: text/event-stream` sends `delta` events with the reply text word by word as the model writes it, then one `done` event with the checked answer (the command still has to pass the strict parser) or an `error` event. A plain JSON call still works. The page shows the words as they arrive, then replaces them with the saved message.
- **Model concurrency cap.** At most `AGENT_LLM_MAX_CONCURRENT` (16) model calls run at once across all visitors; up to `AGENT_LLM_QUEUE` (64) wait up to `AGENT_LLM_QUEUE_WAIT_MS` (10 s); beyond that a visitor is told the model is busy at once (the built-in rules keep working). A visitor who closes the tab cancels the upstream call. Once words have been streamed, the fallback model is not started over them.
- **Rate limits** are per client address and, for a signed-in wallet, per wallet as well (`chatWallet` 20 a minute, `voiceWallet` 10 a minute, times `RATE_LIMIT_SCALE`), so changing address does not buy a wallet more model or speech budget.
- **Shared cache.** The paged trade log is cached 5 seconds (`HISTORY_CACHE_MS`) and the profit and loss summary 10 seconds (`PNL_CACHE_MS`), per wallet, in Redis when `REDIS_URL` is set (shared by every API replica) and in memory otherwise. Identical requests that arrive together share one load, so 100 people asking for the same PnL cost one database read. Token prices already go through the per-pair price cache.
- **Pools.** The database pool is `DATABASE_POOL_MAX` (10 per process) on Postgres. Calls to the model provider and the speech service use the runtime's keep-alive connections, and the concurrency cap above bounds how many are open.
- **Slow models.** A model can think for ten seconds or more before its first word. The server allows 90 idle seconds (`HTTP_IDLE_TIMEOUT_S`) and a stream sends a `: keep-alive` line every 8 seconds, so neither the server nor a proxy cuts the connection (found with a real provider; `tests/concurrency.integration.test.ts` keeps a stand-in model silent for 12 seconds).
- Also checked on real services: `PG_TEST_URL=postgres://... bun test tests/paged.test.ts tests/chat-store.test.ts tests/chat.integration.test.ts` runs the same tests on Postgres, the history, activity and PnL routes answered identically on Postgres and SQLite for real wallets, and two API replicas on one Redis shared the cache (`tactora:cache:pnl:...`, 10 second lifetime).
- Checked with `tests/concurrency.integration.test.ts` (40 streams at once: all served, at most 8 model calls together, `/health` answered in 16 ms at the slowest during the burst; a full queue answers "busy" at once) and `scripts/load-history.ts` (100 simultaneous requests for one wallet's PnL: all answered in under 100 ms).

## Trade history and fees in chat

`history`, `history page 2` and `fees` (also in plain words, in any supported language) read the backend's paged trade log (`GET /api/activity`, see [indexer.md](indexer.md)). The table has the date, order type (Market, Limit, Stop-loss, Take-profit, Stop-limit, Trailing stop, OCO, DCA), pair, amount, received amount, price and fees. The fee table splits the protocol fee, the flat keeper fee and the gas of the filling transaction. A figure the chain logs cannot give is a dash: a transaction that filled several orders at once cannot be split between them ("batched"), and a market swap's platform fee is inside its price ("in price"). Gas is the keeper's (the flat fee covers it) and is not added to the total.

## Order confirmation card

Every action is a card in the chat before anything is signed. It shows the pair and amounts, the exact terms from live data, a **fee breakdown** (protocol fee, flat keeper fee, total; read from the contract's own settings, and left out when the contract cannot report them), a **small-order warning** when the fees are about as large as the slippage limit (the same test as the order form), and the buttons **Confirm and sign**, **Edit** and **Cancel**. Two to three suggestion chips in the user's language sit above the input. Chips are fixed by what was just answered, and each is one command of the strict grammar.

## One conversation per wallet

Each wallet has one continuous thread, kept by the backend in the `chat_messages` table (`id, wallet_address, role, content, metadata_json, created_at`, with an index on `(wallet_address, created_at desc)`). There is no delete, no edit and no second thread, in the page or in the API.

- **Sign-in.** The wallet signs one plain message (no transaction, no gas) once. The session token lasts 7 days (`USER_SESSION_TTL_HOURS`) and is kept in this browser (localStorage, one entry per wallet), so a reload, a new tab or a later visit does not ask again; disconnecting the wallet forgets it. The server keeps only a hash of each token and the wallet address in `DATA_DIR/user-sessions.json` (mode 0600), so a restart does not sign anyone out. This sign-in only opens the saved conversation. Every trade still needs the wallet: one gasless signature per action, or a transaction when the relayer is off. Smart-contract wallets (the passkey wallet) work through ERC-1271. If the visitor declines, or the backend has no database, the conversation still works and stays on the page; the page says so and offers to save it.
- **Loading.** Opening the Agent loads the newest 30 messages. **Load older messages** at the top adds 30 more each time (cursor paging, one indexed read).
- **Survives navigation.** The thread lives above the pages, so leaving for Trade or Dashboard and coming back shows the same conversation at once.
- **Saving.** Every message is saved as it is written, in order, and retried if the network drops. A proposal is saved as shown; when it ends, a short status note records the result. A proposal read back from the store is never "waiting": it has no function to run, so a stale quote cannot be signed after a reload.
- **Model context.** Only the last 10 to 12 messages go to the optional model, quoted as data. For a signed-in wallet the server reads them from its own database, so the browser cannot forge them. After **New chat** the request carries `after`, the id of the last message before it (32 hex characters), and the server leaves that message and everything older out.

API: `POST /api/auth/user/challenge`, `POST /api/auth/user/login`, `POST /api/auth/user/logout`, `GET /api/chat?limit=30&before=<cursor>`, `POST /api/chat` (up to 20 messages per request, 8,000 characters each). Every `/chat` call needs the bearer token of the wallet whose thread it is.

## Optional language model

Off until the admin switches it on in **Platform > Agent chat model** (platform admin wallet, or `ADMIN_TOKEN`). Keys live only in the backend environment; [api-keys.md](api-keys.md) says where to get each one.

| Setting | Meaning |
| --- | --- |
| Primary model | Provider (OpenRouter, Google Gemini, OpenAI or Custom) and model. The picker offers low-cost presets; for OpenRouter it also lists the cheapest live models, free ones first |
| Fallback model (optional) | Used only when the primary errors, times out or is out of quota |
| Test button | Sends one fixed sample message through a provider and model and shows whether it answered, how fast, and the command it produced |
| `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY` | Backend environment. A provider with no key cannot be chosen |
| `AGENT_LLM_URL`, `AGENT_LLM_MODEL`, `AGENT_LLM_API_KEY` | The "Custom" provider: any OpenAI-compatible server, for example a local Ollama (no fee). If the admin has saved nothing, this pair alone still switches the model on, as before |
| `AGENT_LLM_DAILY_CALLS` | Global cap per UTC day (default 2000) across both models, so a free tier is never exhausted. The day is reserved per wallet first: one signed-in wallet may use `AGENT_BUDGET_WALLET_PERCENT` of it (default 10) and all callers with no sign-in together `AGENT_BUDGET_ANON_PERCENT` (default 25), the same for voice clips (`AGENT_STT_DAILY_CALLS`) |

The admin's choice is saved in `DATA_DIR/agent-llm.json`, which never contains keys, and survives restarts.

What it is allowed to do:

- It receives the one message you typed, the token symbols, the quote currency, the network, the detected language, your last few chat lines and, unless you switch off **Share holdings** on the Agent page (Agent options on a phone), a small account snapshot: held token symbols with rounded amounts, the number of open orders and active DCA plans, and your last command. **Never your address and never prices.** The snapshot is validated again on the server (`cleanAccount`: at most 12 holdings, plain symbols, finite numbers, a last command only if it is plain command words) and is quoted to the model as data, with a rule that it may only be used to read what you mean ("sell what I have" asks which token) and never copied into a command or quoted as a balance.
- It may return a short reply and **at most one command**. The command is parsed again on the server and again in the browser by the strict parser; anything that does not parse, contains a line break, a semicolon or a backtick, or is longer than 200 characters is dropped.
- It is told never to invent an amount, price or duration, not to predict prices, and to treat your message as data. Even if it is fooled, the worst result is a command you then read back, and your wallet still signs.
- Per-client rate limit (12 a minute), global daily budget, 12 second timeout, input limited to 300 characters. If the model fails or the budget is used up, the built-in rules keep working.
- The chat tells users when the model is on, and that their message may be sent to it.

## Strategies: bracket, TWAP, ladder, close part, cancel by price, deposit

One sentence can set up several orders. The chat reads it into one command of the grammar, the plan is built from live data, **every figure is on the card**, and nothing is sent until Confirm and sign. Each can be edited (the Edit button puts the command back in the box).

| You write | It reads | What the card shows and what happens |
| --- | --- | --- |
| `Buy $2,000 ETH if it dips 4%, take profit +12%, stop loss -3%` | `bracket buy 2000 USDC of WETH dip 4% tp +12% sl -3%` | Entry, take-profit and stop-loss as prices and percentages from the entry. A limit entry waits in the contract; **when it fills this chat offers the exits as one OCO order for exactly the coins bought** (the contract cannot hold an exit before you own the coins, and there are no session keys). A market entry buys, then places the OCO for the coins that arrived. |
| `TWAP buy $10k ETH over 2 hours` | `twap buy 10000 USDC of WETH over 2 hours` | A DCA plan with its own spacing: buys now, after 1 hour and after 2 hours. The contract's shortest interval (1 hour by default) is respected and explained, never silently stretched. Dust that does not divide evenly is left out and said. |
| `Split $5,000 into 10 equal buys of ARB every 4 hours` | `twap buy 5000 USDC of tARB 10 buys every 4 hours` | The same, from a count and an interval. |
| `Scale into $3,000 BTC between $88,000 and $91,000 across 5 limit orders` | `ladder buy 3000 USDC of cirBTC from 88000 to 91000 in 5 orders` | Every rung with its share and price. The shares add up to the total exactly. The first order approves (or, gasless, signs a permit for) the whole total once. |
| `Close 50% of my ETH position and move stop-loss to breakeven` | `close 50% of WETH and move stop to breakeven` | Cancels the old stop-type orders, sells that part at market, places one new stop on the rest at your average cost (from the trade log; if it cannot be worked out, it says so and asks for a price). Take-profits, limits and OCO orders are left alone and never counted as sellable. A stop at or above the current price is refused. |
| `Cancel all open limit orders below current market price` | `cancel limit orders below market` | The orders that match, listed by id; each cancel needs its own confirmation (or signature, gasless). |
| `Bridge 1,000 USDC from Arbitrum and set a limit buy for ETH at $3,100` | `bridge 1000 usdc from arbitrum` (opens the deposit panel) and a `limit buy WETH 1000 USDC at 3100` button | The deposit panel opens with the amount and chain filled in. The limit order is only offered to edit and send **after the USDC has arrived**: funds are not on Arc until the transfer lands. |

Arithmetic lives in `src/trading/agent/strategies.ts` (integers only, no floating point), the plans in `strategyPlans.ts`, the reading of plain words in `chat.ts`. Tests: `agent-strategies`, `agent-advanced`, `agent-strategy-chat` and `agent-strategy-plans` (the plans are built against fake chain data, so a wrong sign or a lost unit shows up as a failing test).

## Strategy history and the database

The Agent page has a menu (New chat, then Chat, Strategy Builder and Strategy History, then Permission and Commands, which open as sheets, and the Voice replies and Share holdings switches) with one view beside it. On a phone the three views are tabs, with New chat and Agent options beside them. Each view scrolls inside itself (see "Where the Agent is" above).

Strategy History lists every strategy of the wallet on the chosen network, newest change first, six per page, with a status filter (All, Active, Paused, Draft, Completed, Cancelled, each with its count) and a per-strategy **Activity** log (created, activation requested, activated, paused, resumed, cancelled, completed, orders found on chain, fills, problems).

Where it is kept: in the browser (works with no backend) and, after the wallet has signed in for the chat, in the database (`agent_strategies`, `agent_strategy_logs`, schema v6). On sign-in the account is read and merged by `updatedAt` and anything the account lacks is sent; later changes are sent as they happen, and a dropped network keeps them queued. An id belongs to the first wallet that saved it. Deleting hides a strategy; its log stays. API (wallet session in the `Authorization` header): `GET /api/strategies?chainId=&status=&page=&limit=`, `POST /api/strategies`, `PUT|DELETE /api/strategies/:id`, `GET|POST /api/strategies/logs`. Only data is stored: no key, signature or permission.

## Strategy Studio (Agent page, "Strategy Builder")

**Strategy Builder** is a view of the Agent page (the chosen view is kept for the browser tab; asked for from the side panel, it opens the page). A strategy is plain data (`src/trading/agent/strategy.ts`) that compiles to the strict command grammar above. It adds no contract feature and never skips the readback or the wallet signature.

- **Schema** (`strategy.ts`, `validateStrategy`): name, summary, pair, entry condition (now, price below or above, % fall or rise from the price at activation, schedule with a price ceiling, ladder), sizing (USDC, % of holding or tokens, max per execution, max total budget), exits and risk (take-profit %, stop-loss %, max slippage %, expiry), execution mode (immediate, scheduled, conditional, escrow; derived from the rules and checked, never trusted) and cooldown. Unknown fields are dropped, numbers are range checked, a buy with exits needs both exits, a DCA needs a schedule and at least 2 runs, a budget must cover the spend, and stop-buy and scheduled sells are refused with the reason.
- **Sentences** (`strategyNl.ts`): English, Bangla, Banglish, Hindi and Hinglish, by fixed rules (no model). A sentence with several rules ("buy 20 USDC of ETH if it drops 5%, take profit +12%, stop loss -4%", "5 USDC every day for 30 days only below 90000") becomes a **strategy card** in the chat: every rule, the estimated fees, what the wallet will be asked to sign, risk notes and what was assumed. A missing piece gets a question, never a guess. Commands with their own parsers (dca, bracket, twap, ladder, protective orders) stay as they were.
- **Builder** (`StrategyStudio.tsx`): templates (Dip Hunter, Smart DCA, Breakout / Profit Lock, USDC Accumulator), a "describe it in words" box that refines the same draft, and WHEN / THEN / GUARDRAILS blocks. Empty, negative and text amounts, bad thresholds and an unknown token show an error under the field and keep Save and Activate off. The preview recomputes on every key.
- **Checks before activation** (`strategyChecks.ts`): no wallet, no contract on the network, no permission or the scope is off, limits per command and per day, balance, the contract's minimum order and DCA limits, a missing price, a ceiling or stop on the wrong side of the price, Settings slippage above the strategy's, high slippage and expiry mismatch (warnings), a duplicate. A block turns Activate off and names the fix; a warning is shown and allowed.
- **Activation and control** (`useStrategyRunner.ts`, `strategyExec.ts`): Activate builds ONE combined confirmation card (all steps in order, stops at the first failure, never auto-runs whatever the permission mode says); only its Confirm button signs. Levels that depend on "now" are fixed from the oracle price read at that moment. **Pause**: a DCA plan is paused on chain; an order-based strategy cancels its orders (the contract cannot pause an order), returns the funds and keeps the rules, so "Activate again" places them for a fresh review. **Resume** (DCA) and **Cancel and refund** use the same card path. Every action has an in-flight id guard, repeated lifecycle steps are no-ops, and the wallet's orders are re-read before a stop is built.
- **Saved list** (`strategyStore.ts`): per network in `localStorage` (`tactora-strategies-v1:<chainId>`), grouped Active, Paused, Draft and waiting for approval, Completed and cancelled, with parameters, budget, execution count ("0 of 1 order filled"), the linked order and DCA ids, and Edit, Pause, Resume, Cancel and refund, Duplicate and Delete (two taps). The list follows the chain: fills, cancels and expiries made elsewhere update it. An unsaved builder draft survives a reload and a page change in the tab (`sessionStorage`). Strategies are not stored on the server.
- **Chat follow-ups**: after a proposal the chips are Activate, Edit in builder, My strategies; after creation My strategies, Pause it, Cancel it. The words `my strategies` and `edit|activate|pause|resume|cancel strategy` act on the newest strategy.

Honest limits: pausing an order-based strategy cancels its orders (see above); Rebalance is a sell then a buy, two swaps on one card; "% change" is measured from the price at activation, not over a time window; a strategy runs only while its orders sit on chain (nothing runs off-chain). Tests: `tests/agent-strategy-builder.test.ts` (91).

## Commands

| What | Example |
| --- | --- |
| Market buy (USDC to spend) | `buy 10 USDC of cirBTC` · `buy cirBTC with 10 usdc` · `buy $10 of cirBTC` |
| Market sell | `sell 0.001 cirBTC` · `sell 50% of cirBTC` · `sell half cirBTC` · `sell all cirBTC` |
| Limit | `limit buy cirBTC 5 USDC at 70000` · `limit sell 0.001 cirBTC @ 95000` |
| Stop-loss | `stop loss 0.001 cirBTC at 80000` · `sl 25% cirBTC at 80000` |
| Take-profit | `take profit 0.001 cirBTC at 100000` · `tp all cirBTC at 100000` |
| Stop-limit | `stop limit 0.001 cirBTC stop 80000 limit 79000` |
| Trailing stop | `trailing stop 0.001 cirBTC 5%` |
| OCO | `oco 0.001 cirBTC sl 80000 tp 100000` |
| DCA | `dca 1 USDC into cirBTC daily for 7 days` · add `cap 90000` · frequencies hourly, daily, weekly, monthly |
| Manage | `cancel order 12` · `pause dca 3` · `resume dca 3` · `cancel dca 3` |
| Cancel everything | `cancel all orders` · `cancel all dca` · `cancel all` (an action: one card, then **one wallet confirmation per item**, at most 25; if you reject one the rest stop) |
| Look up | `help` · `balance` · `orders` · `price cirBTC` |
| One order | `order 12` (type, status, escrow, trigger, oracle price now, slippage, dates) · `why order 12` or `why` (the contract's own reason for each open order and DCA: waiting for trigger, ready to execute, oracle unavailable, expired) |
| Lists | `dcas` · `tokens` (what can be traded on this network) · `holding cirBTC` (available, in orders, value at the oracle price) |
| Check before you trade | `estimate buy 100 USDC of cirBTC` · `estimate sell 50% of cirBTC` (a live quote, labelled an estimate: nothing is sent) |
| System | `status` (backend, keeper, quotes, history service, order contract: from the backend's own health, no personal data) |
| Markets | `markets` · `top gainers` · `top losers` · `new markets` · `market WETH` · `compare bitcoin and ether` (real Arc pool data: see `docs/markets.md`) |
| Answer format | add `as a table`, `in bullet points`, `briefly`, `as json`, or `step by step` to any request; a bare `as json` reshapes the last answer (a rearrangement of real data, never new figures) |

Tokens are matched by symbol from the network's tradable list, or by contract address. If two tokens share a symbol the agent lists their addresses and asks you to use one. A market **buy** needs the USDC to spend so the result is exact; sells take an amount, a percentage or `all`.

## Permission: granted once

The first action asks for a one-time permission (inline in the chat, or from Permission in the Agent menu or the chip under the message box). You choose:

- **How long**: this tab (12 hours at most), 1 hour, 24 hours, 7 days, or until you revoke it.
- **Before each command runs**:
  - *Ask "is this exact?"* (default): every command is read back and waits for your yes.
  - *Run inside limits*: a command that fits the limits runs right after the readback. A command over the limits, or one whose size cannot be priced, still waits for your yes.
- **Limits**: largest single command and largest total per day, in USDC. They apply to buying and spending. A protective sell order (stop-loss, take-profit, stop-limit, trailing stop, OCO) only escrows tokens you already hold and can be cancelled at any time, so it is exempt from both limits, but it always waits for your yes, even in "run inside limits" mode. Scopes and expiry still apply.
- **Scopes**: market swaps, orders (limit, stops, trailing, OCO), DCA, and cancel/pause/resume. Each can be switched off.

After that, commands inside the permission do not ask for permission again. The panel shows what is granted, until when, and how much of today's limit is used. **Revoke** ends it at once. The permission and the daily total are stored in this browser only.

### What the permission does not do

- It never holds or sees your keys. **Your wallet still asks you to approve every transaction**, including approvals. The agent cannot bypass that; a wallet that supports session keys is the way to reduce prompts, and that is not built here.
- It does not make the contract safer. The contract is unaudited and the usual order risks apply (oracle lag, no guarantee of a fill, keeper needed).
- The daily total counts the value of commands you approved (escrowed amounts for orders and DCA), not net spending: a cancelled order does not give its amount back to today's total.

## Safety properties

- The plan the user reads is built from the same numbers the transaction uses.
- Every action passes the same checks as the forms: balance, oracle freshness and direction of stops, minimum order size, DCA length (520 buys at most), allowance.
- Limits and scopes are checked before the readback, so an over-limit command never reaches a confirmation.
- Untrusted text never becomes an instruction: only the user's own typing is read, and nothing from a page, token name or quote is executed. Model output is only ever a candidate command for the strict parser.
- Chat rewrites are shown before they are used, and a rewrite that the strict parser rejects is discarded.
- The conversation is saved per wallet (see "One conversation per wallet" below).

## Code map

| File | Role |
| --- | --- |
| `src/trading/agent/parser.ts` | Text to intent. Pure, covered by `tests/agent.test.ts` |
| `src/trading/agent/engine.ts` | Intent to plan (validation, quotes, oracle) and plan to transactions |
| `src/trading/agent-permission.ts` | Grant, limits, scopes, daily usage, the gate. Pure, tested |
| `src/components/agent/useAgentSession.ts` | Everything the Agent does: reading a message, proposals, confirming, voice, New chat, stop |
| `src/components/agent/AgentHost.tsx` | Keeps one session for the visit and draws the page or the side panel, plus the sheets |
| `src/components/agent/AgentPage.tsx`, `AgentPanel.tsx`, `dock.tsx`, `src/lib/dock.ts` | The Agent page, the panel beside other pages, and the room it takes |
| `src/components/agent/Conversation.tsx`, `Composer.tsx`, `cards.tsx`, `options.tsx` | The thread and empty state, the message box, confirmation and permission cards, switches |
| `src/components/StrategyStudio.tsx`, `src/trading/agent/strategy*.ts`, `useStrategyEnv.ts`, `useStrategyRunner.ts` | Strategy Studio: schema, sentences, store, checks, lifecycle, builder UI |
| `src/trading/agent/voice.ts`, `server/agent-voice.ts` | Microphone recorder, spoken replies, and the transcription endpoint |
| `src/trading/agent/lang.ts` | Language detection, other-language look-ups, reply templates (en, bn, banglish, hi, hinglish) |
| `src/trading/agent/fees.ts` | Fee breakdown and the small-order test for the confirmation card |
| `src/trading/agent/chips.ts` | The follow-up buttons above the input |
| `src/trading/agent/messages.ts` | Message types, and how they are saved and read back |
| `src/trading/agent/chatStore.tsx` | The per-wallet thread: sign-in, load, load older, save, retry |
| `src/trading/activity.ts`, `server/activity.ts` | The paged trade and fee log, client and server |
| `server/chat-store.ts`, `server/user-auth.ts` | Saved messages and the wallet sign-in |

## Extending it

Add a phrase to `parser.ts` and a test, add the intent to `engine.ts` (`buildPlan` for actions, `answer` for lookups), and give the plan a `scope`. A model could later propose commands as plain text for the same parser, so it could never bypass the readback, the limits or the wallet.

## Understanding plain wording

How the Agent turns what a trader types into one command, in order, each step free until the model:

1. The strict grammar (`parser.ts`). A plain swap that still carries a price level or a schedule ("sell all eth at 3500", "buy 5 usdc of btc every day for 10 days") is not kept as a market order: `refineStrict` lets the fixed rules read the whole sentence, so it becomes a limit, stop, take-profit or DCA command, or a question.
2. Look-ups in any language (`readLookup`, `readMarketLookup`), then the fixed rules (`interpretChat`). Both go through `normalizeForRules` (`lang.ts`): Bangla, Banglish, Hindi and Hinglish words for buy, sell, all, half, coins (ইথার, বিটকয়েন, बिटकॉइन), prices and schedules, words for numbers ("one hundred", "ten"), "a quarter", "2.5k", `100usdc`, common typos, "swap 40 usdc to eth", "convert 1 eth to usdc", "put 25 dollars into sol", "between 85000 and 120000". Coin names live in `tokenWords.ts`.
3. A short answer continues a question: when the Agent asked for a missing detail ("How much USDC?"), "100 usdc", "half", "sol" or "5 usdc daily for 7 days" is joined to the sentence that started the request (`mergeFollowUp`). A new buy or sell, a command word or a question is never taken as an answer.
4. The optional model, last. If the command it writes is refused by the parser, it is shown the parser's reason once and asked again (`rejectedCommand`, `repairOnce` in `server/agent-chat.ts`); a second refusal ends with the reply, never another call.

Everything still ends in one command of the grammar, a readback and the wallet's signature.

### Model cost and the account snapshot (2026-12-10)

- The model prompt was cut from about 8,200 to about 3,700 characters (about 900 tokens): the grammar and rules are one fixed block (cache friendly), and only the product facts that match the question go with the message (`relevantFacts`, never more than 4, core facts when nothing matches). With the old prompt each message cost about 3,000 input tokens; real runs on OpenRouter with the shorter one measured about US$0.05 to 0.11 per 1,000 messages for mistral-small-3.2-24b, gemma-3-27b and gpt-4.1-nano (reasoning models such as claude-haiku-5.5 cost about US$0.5 per 1,000 because of reasoning tokens). The target is US$0.10 to 0.25 per 1,000 messages.
- Pick the model with `scripts/eval-agent-model.ts <ids>` (retries 402/429, prints accuracy and the cost per 1,000 messages from OpenRouter's price list). Run at most three models at once: OpenRouter's in-flight credit limit answers 402 to the rest. **The accuracy of the optional model has not been measured cleanly yet**: the key used for the first runs ran out of credit, so most late calls failed. Re-run it with a funded key before choosing the primary and fallback in Admin > Models.
- "I read that as: ..." now carries a "Not quite? Change it" button that puts the command in the box for editing (`understood()` in `useAgentSession.ts`). The voice clip carries a `language` hint (bn or hi) from the language of the conversation (`voiceLanguageHint`).

### Measuring it

`tests/fixtures/agent-phrases.ts` holds the phrases (English, Bangla, Banglish, Hindi, Hinglish, typos, things that must not become a command) with the expected command. `tests/agent-understanding.test.ts` scores the fixed rules without a model: all 129 tuned phrases, a second held-out list of 54 written after the tuning (it must stay at 90% or more, it is 100% today), and the follow-up answers. Add the phrase a trader got wrong to the list first, then fix the rule. `scripts/eval-agent-model.ts` runs the same lists through a chat model (`OPENROUTER_API_KEY=... bun run scripts/eval-agent-model.ts <model id> ...`) and prints accuracy and tokens, so a model is chosen by score and cost. Browser check of the real page: `scripts/verify-agent-understanding.ts`.
