# Admin panel (management dashboard)

`/admin`. Only a wallet in `PLATFORM_ADMIN_ADDRESSES` gets in (one signature, 8 hour session; `ADMIN_TOKEN` stays as the API break-glass key).

**A full page of its own.** The admin has no app header, footer or bottom bar. A thin top bar holds the status pill ("All working" or how many problems; it opens the Overview), the signed-in wallet, a link back to the app and Sign out. Below it are a navigation column (a scrolling row of pills on a phone) and one screen. The page itself never scrolls: the navigation and the screen scroll on their own, with a reserved scrollbar gutter, so nothing jumps when a list grows.

**Every screen has its own address:** `/admin/overview`, `/admin/users`, `/admin/stats`, `/admin/strategies`, `/admin/bridge`, `/admin/logs`, `/admin/agent`, `/admin/models`, `/admin/voice`, `/admin/wallets`, `/admin/markets`, `/admin/workers`, `/admin/keys`, `/admin/contract`, and one wallet at `/admin/users/0x...`. They can be linked, reloaded and reached with the back button. The old `/admin/platform` opens Statistics.

| Tab | What it is for |
| --- | --- |
| Overview | Is it working? The problems in plain words, a **self-test** that really exercises each part, a **Business** row (users, volume, open orders, active DCA, swaps, fee wallet; each tile opens its screen), request, memory and event-loop numbers, the Agent, voice and infrastructure at a glance, keeper and indexer per network, the chain connections, and a button that clears the caches. |
| Logs and audit | The **server log** (live tail, or paged with level, source and text filters), the **agent events** and the **admin actions** (who changed what). |
| Agent and chat | Conversation counts, conversations per wallet (counts and times, never text) and the model-call log. |
| Models | Choose, test and cost the chat model (below). |
| Voice | Speech to text: the on/off switch, a test, daily limit and the clip log. |
| Wallets | Wallet connections and passkey sign-up and sign-in results as reported by the app (`POST /wallet/event`, fixed words only, kept 30 days). Numbers are labelled as reported by the app, so they miss visitors whose browser blocked the report. |
| Coin data | Token registry against the pools found, per-service counters and a live probe of DexScreener, GeckoTerminal, Coinbase, the token registry and Circle (`server/admin-markets.ts`). |
| Workers | Keeper and indexer status, restart, pause, resume (unchanged). |
| Users | Every wallet that has traded or connected: totals (users who traded, new and active in 7 days, passkey wallets, connected but not traded), a table **by wallet type** (passkey, browser wallet, WalletConnect, Coinbase, unknown), a list **sorted** (most volume, recently active, newest, most orders and DCA, most swaps), **filtered** by wallet type and **searched** by address, paged by the server. Open a wallet for its own page (below). |
| Statistics | Volume, revenue and the fee wallet, orders, DCA and swaps, a daily volume chart (7, 30 or 90 days), latest activity (each wallet links to its page) and orders by type. |
| Strategies | Strategy Builder rules that wallets saved while signed in, on the chosen network: how many are draft, waiting, active, paused, completed and cancelled, which templates and sources they come from, which wallet type owns them, the wallets, every strategy (with its order and transaction links) and the execution history. Read only. The names traders typed are not shown (below). |
| API keys | Model, speech and quote keys: set, replace, remove. Values are never shown again. |
| Bridge | The CCTP bridge: every deposit the receiver contract has finished and the fee each one paid (read from the chain, not estimated), volume, fees earned, depositors, deposits by fee level, a daily chart (7, 30 or 90 days), the receiver's settings (fee now, the 1% ceiling, treasury, owner, USDC it holds, which should be 0), Circle's live Fast fee per source chain and the relayer that mints for travellers. `GET /admin/bridge?network=&days=`; the ledger starts at the receiver's deployment transaction (`VITE_BRIDGE_RECEIVER_DEPLOY_TX_*`) and is kept in `DATA_DIR/bridge-ledger-<chain>.json`. |
| News | Announcements and the changelog the site shows: write, edit, pin, keep as a draft, delete (`GET/POST /admin/news`, `PUT/DELETE /admin/news/<id>`, table `news_posts`). The public reads `GET /news`, cached a few seconds; the header's bell marks new announcements unread. The first start of a database fills it with the built-in entries (`src/content/news.ts`). |
| Contract | The owner's contract controls (the owner wallet signs every change), including the bridge fee: one transaction, no redeploy. Any other wallet sees the current settings read only. |

## Contract tab (owner wallet)

Two roles control the platform, and they are checked separately. The **contract owner** is the wallet that owns `ArcTradeOrders`; it signs every change on the Contract tab and can never touch escrow, upgrade the contract or renounce ownership. The **platform admin** is a wallet in `PLATFORM_ADMIN_ADDRESSES`; it manages the dashboard, keys and workers and cannot change the contract. One person can hold both, but ownership must be transferred to the admin wallet for that. The tab is visible to everyone who can open the admin page. A wallet that is not the owner sees the current fees, minimum order, limits and treasury read only, with no form; every change is a contract call that reverts for any other wallet anyway. When the owner is a contract wallet such as a Safe the tab says so: a Safe cannot sign in here (the sign-in takes a single key), so changes are sent from the Safe app (`docs/mainnet-runbook.md` section 3).

| Control | Effect | Timelock | Reversible |
| --- | --- | --- | --- |
| Pause trading | Stops new orders, DCA plans and executions. Cancel, refund, expiry and DCA pause or cancel keep working | None | Yes, Resume |
| Minimum order size | Rejects new orders below the minimum. Keeps dust out so keepers are paid for gas | None | Yes |
| Fees (protocol, keeper flat fee, bridge fee) | Owner settings with compiled-in ceilings. Raises are queued behind the timelock, drops are instant | Raise only | Yes |
| Treasury | Where the protocol fee goes | None | Yes |
| Transfer ownership | Two steps: the owner offers, the new owner accepts. `renounceOwnership` is disabled | None | Yes until accepted |
| Disable a token feed or a swap router | Takes effect at once; existing orders can still be refunded | None | Re-adding is queued |
| Queue a token feed or swap router | Becomes applicable after the contract's delay and expires 14 days after it is ready. Listed with a countdown, with Apply and Cancel | Yes | Cancel before apply |

Rules of thumb: allow only audited aggregator routers and never allow a token, or any contract with privileges over the orders contract, as a swap target. Set a feed's staleness a little above its heartbeat (Chainlink feeds on Arc: 24 hours). Use a multisig as owner and a delay of 48 hours or more on mainnet, and check the calldata of every change before signing it. The queued-changes list and the recent owner actions come from the indexer and are confirmed against the chain, so they need `INDEXER_ENABLED=true`. Contract details: [contract-reference.md](contract-reference.md).

### Swap fee and where it goes

The platform swap fee is a server setting, not a contract setting: `PLATFORM_FEE_BPS` (max 100) and `PLATFORM_FEE_RECIPIENT`, in USDC, taken by the aggregator inside the swap and shown in the readback before signing. It is off until both are valid; an invalid pair turns it off and logs a warning. It is not charged on orders or DCA (those pay the protocol fee and the keeper fee to the contract's treasury and the executing wallet). Keep the recipient a multisig or cold wallet: a compromised backend could redirect fee revenue, not user funds. The 0x fee parameters were never run against a live 0x key; KyberSwap's were (a 0.30% fee cut the quoted output by 0.30% on a live mainnet quote).

## Statistics: what the figures mean

Statistics come from the indexer of one chain, so `INDEXER_ENABLED=true` must be on for the network you look at, and they cover one chain at a time.

| Figure | How it is measured |
| --- | --- |
| Total volume | The USDC leg of every trade: USDC spent on a buy order or DCA buy, USDC received on a sell order, USDC sold or bought in a market swap. A swap between two non-USDC tokens is counted but not valued. Nothing is priced from outside |
| Users | Distinct wallets that placed an order, started a DCA plan, had a fill or reported a swap. Active and new users are counted over 7 days. Passkey wallets count like any other: their swaps arrive in ERC-4337 bundles and are attributed to the smart account, not the bundler |
| By wallet type | Every address that traded on this network or connected to the app, counted once. The type comes from what the app reported when the wallet connected (`wallet_profiles`, one row per address, kept), so it is a usage signal and not proof; an address that traded and never reported is Unknown. Connections are not tied to a network |
| Swap fees earned | An estimate: the current fee rate applied to swaps that sold USDC. The real money is paid by the aggregator inside each swap to `PLATFORM_FEE_RECIPIENT` |
| Fee wallet balance | Read live from the chain. This is the number to trust |
| Keeper fees | Paid to the keeper wallet, not the fee wallet |

A market swap appears only after the user's browser reports it. The server re-derives the amounts from the chain receipt, so a forged report cannot add false data, but a swap whose report never arrived (browser closed right after signing) is missing. The figures are cached for 20 seconds and the page refreshes every 30.

**How the figures are kept (M2-1).** The server does not load the history for each request. The first Statistics request after a start reads every event and swap once, in pages of 5,000, into a running total (one small record per wallet, the per-day volume and a few counters), and every later request reads only what is newer: the rows from the last two hours, skipping those already counted, at most once every 3 seconds. Memory therefore follows the number of wallets and open orders, not the length of the history. Checked on 1.2 million rows on SQLite and on Postgres: the first read takes about 4 to 6 seconds per million events, a refresh and an answer take about 15 ms, and the process stays near 105 MB (the earlier code loaded the rows into about 440 MB and stopped at 200,000 rows, which on a larger history left out everything newer). Two limits to know: a row the indexer stores more than two hours behind the newest one is counted only by the full re-read, which runs in the background every 6 hours while the running numbers keep answering; and a change of the swap fee rate (`PLATFORM_FEE_BPS`), or **Clear caches** on the Overview, makes the next request read the whole history again. `GET /admin/platform/stats` returns a `feed` block (when it was refreshed, how long the full read took, rows counted, the last error). If a read fails, the previous numbers stay and `feed.lastError` says why.

## API keys tab

Lists every key the server can use, where each comes from (saved here, the environment, or not set) and the last four characters of a saved one. Saving needs `SECRETS_ENCRYPTION_KEY`; without it nothing is written. Saved keys are AES-256-GCM encrypted in `DATA_DIR/secrets.json`, never returned by any route, and win over the same key in the environment (removing one brings the environment value back). With several `api` replicas on one Redis, a saved or removed key reaches the others within `SHARED_SYNC_MS` (10 s; the shared copy is sealed, never the plain key, M2-5). The keeper and indexer workers read their own environment only, so an admin-saved `ZEROEX_API_KEY` reaches the API, not the keeper (see [architecture.md](architecture.md)). Back up the `api-data` volume and keep a copy of `SECRETS_ENCRYPTION_KEY`. The Circle Client Key is public and compiled into the web build, so it is not here. Where to get each key: [api-keys.md](api-keys.md).

Sign-in needs a plain wallet: a smart-contract wallet, including the passkey wallet, cannot sign in because its signature cannot be checked without an onchain call.

The server never says whether an address is an admin (M3-3). `GET /admin/auth/status` returns `{ configured }` only and `GET /admin/auth/challenge` writes a message for any address. A wallet that is not on the list is refused at the signature with the same `401 SIGNATURE_INVALID` and the same words as a wrong signature. So any connected wallet that opens `/admin` sees the sign-in card (a visitor with no wallet is sent home), and the Admin link in the app header shows only for a wallet that has signed in as an admin in this browser before (`localStorage` key `tactora-admin-wallet`, a hint, not a permission).

### The sign-in message

The wallet signs an EIP-4361 (Sign-In with Ethereum) message, not free text. It names the site (`tactora.xyz wants you to sign in with your Ethereum account`), the checksummed address, the chain, a one-time nonce, when it was issued and when it expires (5 minutes). A wallet that knows the format shows who is asking and warns when that is not the page it is on, which is what stops a look-alike page: the page can fetch a challenge from the real server, but the message it gets names the real site, so the admin sees a mismatch before signing. The warning is the wallet's own, so it is only as good as the wallet; the server cannot see where a message is shown.

The server decides which site a message names, from `ALLOWED_ORIGINS`:

| `ALLOWED_ORIGINS` | Browser origin | Result |
| --- | --- | --- |
| `https://tactora.xyz,https://www.tactora.xyz` | one of them | the message names that origin, so the bare domain and www both work |
| same | any other, including `null` | `403 ORIGIN_NOT_ALLOWED`, for the challenge and for the login |
| same | none (a script, not a browser) | the message names the first listed origin, never the Host the caller sent |
| empty | local host only (`localhost`, `*.localhost`, `127.x.x.x`, `::1`) | works, naming that host |
| empty | anything else | `403 ORIGIN_NOT_SET` with the setting to change |

So **`ALLOWED_ORIGINS` is required for the admin wallet sign-in on a public host**. `ADMIN_TOKEN` still opens the admin API. The API logs a warning at start when admins are listed and the list is empty. The chat (agent) sign-in uses the same message format but does not need the list: with it empty it names the origin that asked.

The chain named in the message is Arc Mainnet. It is a label for the wallet: a session is not tied to a chain. A signature over a message that names another site or chain opens nothing: the server checks the signature against the message it issued, and a challenge works once. Tests: `tests/siwe.test.ts`, `tests/admin-signin.integration.test.ts` (a real server and a real signature).

## One wallet

`/admin/users/<address>` shows what the indexer and the agent logs know about one wallet: volume, orders (filled, open, by type, cancelled, expired), DCA plans and buys, swaps, **realized profit and loss** and fees paid (from the same trade log the Agent's reports use), the latest activity, and the paged trade table. **Agent use is counts and times only**: messages saved, spoken messages, first and last message, model and voice calls in 30 days with failures and average time. What the wallet wrote is private and not readable here. `GET /admin/user?address&network` builds it from only that wallet's own events and swaps (`computeUserStats`), so one busy wallet costs one small read, not a scan of the platform.

## Strategies

`/admin/strategies` reads `agent_strategies` and `agent_strategy_logs` (`server/admin-strategies.ts`). Only strategies saved after a wallet signed in are in the database; one kept only in a browser is not counted. Each line is written from the checked rules (action, token, entry, size, exits), so nothing a trader typed as a name appears, and log messages are redacted like the server log. A strategy is data the browser saved: the chain is the proof of what ran, and the order and transaction links lead there. **Templates used** counts strategies started from a ready-made template; one rewritten from a typed sentence counts as written in chat. Status counts are exact; the other breakdowns are worked out from the newest 20,000 strategies and the page says so when that limit is reached. A wallet's own page under Users lists its strategies and history.

## Is it working? The overview and the self-test

The overview is computed on the server from live facts and refreshes every 8 seconds. A problem is named only when a rule fires, for example: the conversation database is not reachable; Redis is configured but not answering; the keeper or indexer of a network is enabled, not paused and not running; a worker container of a network with an order contract is not reporting at all (with separate workers); the keeper wallet holds under 1 USDC; the indexer is more than 200 blocks behind; the chat model failed half of at least 5 calls today; voice failed half of at least 5 clips; 10 or more error lines in the server log in 5 minutes; the event loop is more than 250 ms late; a daily limit is used up. A keeper an operator paused on purpose is not reported as broken.

**Run self-test** (`POST /admin/selftest`) is a real check, one line each with its time: a database read, Redis, the chain connection of each served network (latest block), the keeper, the indexer, the chat model (a small real call), and the speech service (a one-second silent clip). Things that are switched off or not set up are listed as skipped, not as passed. The result is also written to the event log.

## Models

- **Chat model**: on or off, the first choice and an optional fallback (used only if the first fails). Each shows its price per 1,000 Agent messages, JSON support, whether it is a reasoning model and its context. Nothing applies until **Save choice**; **Discard** drops the draft.
- **Suggested for the Agent**: from OpenRouter's live list (about 400 models), cheapest first among known makers. A model is suggested only if it is text in and text out, not a reasoning model (they think before answering: slower and dearer for a short task), has at least a 16,000 token context, lists JSON output, and is not marked preview, experimental, batch or a special-purpose tool. Free models come first when there are any; they are rate limited, so a cheap paid fallback is a good pair.
- **Browse models**: the whole catalog, searched, filtered (free only, lists JSON output, hide reasoning models), sorted (cheapest, largest context, name) and paged on the server, 15 a page. The cost column is what 1,000 messages would cost at the listed price (about 1,200 tokens in, 150 out each). Other providers show their presets; a model can also be typed by id.
- **Test** sends one real streamed request and reports the first-word time, the total time and the tokens, and writes a line to the event log.
- **Keys on this server** says which providers can be used, and links to API keys.
- **Use and cost**: calls, failures, average time, tokens in and out per model for 24 hours, 7 or 30 days, from the event log. The cost is worked out from the tokens the provider reported and the listed OpenRouter price; it is blank where either is missing, never guessed.

## Logs

- **Server log**: everything the process prints, kept in memory (the last 2,000 lines, a restart empties it), with level, source (the `[keeper@arc]` tag) and message. Keys, bearer tokens and secrets are removed before a line is kept. *Follow live* streams new lines (a fetch with the admin token reads the event stream, since a browser EventSource cannot send one; it reconnects from the last line seen). With live off the same log is a table paged by the server (50 a page).
- **Agent events** (`agent_events` table, schema version 5, kept 30 days): one row per model call, voice clip, test, error and admin action: time, wallet, result, duration, provider and model, streamed or plain, language, tokens, and a short machine-written note. It never holds a message, a reply, audio or a key.
- **Admin actions**: the rows of that table made by operators: model choice, key saved or removed (the name only), worker restart, pause or resume, voice switched, caches cleared.

## Privacy

The admin sees how much each wallet talks to the Agent and when, never what was said: the chat statistics are counts and times per wallet, and no admin route returns message text. Wallet addresses are public chain identifiers and are shown in full.

## API (all need an admin session or `ADMIN_TOKEN`)

`GET /admin/overview`, `POST /admin/selftest`, `GET /admin/logs?level&source&q&page&limit`, `GET /admin/logs/stream?after=<id>` (event stream), `GET /admin/events?kind&ok&wallet&page&limit`, `GET /admin/events/stats?hours`, `GET /admin/chat/stats`, `GET /admin/chat/threads?q&page&limit`, `GET|PUT /admin/voice`, `POST /admin/voice/test`, `POST /admin/cache/clear`, `GET /admin/agent-llm/catalog?provider&q&sort&free&json&noreasoning&page&limit`, `POST /admin/agent-llm/test`, `GET|PUT /admin/agent-llm`, `GET /admin/platform/users?network&page&limit&q&sort&kind` (sort: volume, recent, newest, orders, swaps; kind: passkey, injected, walletconnect, coinbase, other, unknown; the answer also carries `usersTotal`, `active7d`, `new7d` and `wallets`, the counts by wallet type), `GET /admin/user?address&network` (with `connection`, the wallet's type), `GET /admin/strategies?chainId&wallet&status&page&logPage`, plus the existing system, secrets and platform routes. Every list takes `page` (from 1) and `limit` and returns `rows`, `page`, `limit`, `total` and `pages`.

Checks: `tests/admin-backend.test.ts` (SQLite, and Postgres with `PG_TEST_URL`), `tests/admin.integration.test.ts` (the real backend with stand-ins for the model and speech services), `tests/admin-strategies.test.ts`, `tests/admin-wallet-counts.integration.test.ts` (passkey and browser wallet counts on a real server).
