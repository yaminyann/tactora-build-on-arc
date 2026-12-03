# Admin panel (management dashboard)

`#/admin`. Only a wallet in `PLATFORM_ADMIN_ADDRESSES` gets in (one signature, 8 hour session; `ADMIN_TOKEN` stays as the API break-glass key). Left column on a desktop, a scrolling row of tabs on a phone. A status line on every tab says "All systems working" or how many problems there are, and opens the Overview when pressed.

| Tab | What it is for |
| --- | --- |
| Overview | Is it working? The problems in plain words, a **self-test** that really exercises each part, request, memory and event-loop numbers, the Agent, voice and infrastructure at a glance, keeper and indexer per network, the chain connections, and a button that clears the caches. |
| Logs and audit | The **server log** (live tail, or paged with level, source and text filters), the **agent events** and the **admin actions** (who changed what). |
| Agent and chat | Conversation counts, conversations per wallet (counts and times, never text) and the model-call log. |
| Models | Choose, test and cost the chat model (below). |
| Voice | Speech to text: the on/off switch, a test, daily limit and the clip log. |
| Workers | Keeper and indexer status, restart, pause, resume (unchanged). |
| Platform | Volume, revenue, daily chart, users (paged by the server), recent activity. |
| API keys | Model, speech and quote keys: set, replace, remove. Values are never shown again. |
| Contract | The owner's contract controls (the owner wallet signs every change). |

## Is it working? The overview and the self-test

The overview is computed on the server from live facts and refreshes every 8 seconds. A problem is named only when a rule fires, for example: the conversation database is not reachable; Redis is configured but not answering; the keeper or indexer of a network is enabled, not paused and not running; the keeper wallet holds under 1 USDC; the indexer is more than 200 blocks behind; the chat model failed half of at least 5 calls today; voice failed half of at least 5 clips; 10 or more error lines in the server log in 5 minutes; the event loop is more than 250 ms late; a daily limit is used up. A keeper an operator paused on purpose is not reported as broken.

**Run self-test** (`POST /admin/selftest`) is a real check, one line each with its time: a database read, Redis, the chain connection of each served network (latest block), the keeper, the indexer, the chat model (a small real call), and the speech service (a one-second silent clip). Things that are switched off or not set up are listed as skipped, not as passed. The result is also written to the event log.

## Models

- **Chat model**: on or off, the first choice and an optional fallback (used only if the first fails). Each shows its price per 1,000 Agent messages, JSON support, whether it is a reasoning model and its context. Nothing applies until **Save choice**; **Discard** drops the draft.
- **Suggested for the Agent**: from OpenRouter's live list (about 400 models), cheapest first among known makers. A model is suggested only if it is text in and text out, not a reasoning model (they think before answering: slower and dearer for a short task), has at least a 16,000 token context, lists JSON output, and is not marked preview, experimental, batch or a special-purpose tool. Free models come first when there are any; they are rate limited, so a cheap paid fallback is a good pair.
- **Browse models**: the whole catalog, searched, filtered (free only, lists JSON output, hide reasoning models), sorted (cheapest, largest context, name) and paged on the server, 15 a page. The cost column is what 1,000 messages would cost at the listed price (about 1,200 tokens in, 150 out each). Other providers show their presets; a model can also be typed by id.
- **Test** sends one real streamed request and reports the first-word time, the total time and the tokens, and writes a line to the event log.
- **Keys on this server** says which providers can be used, and links to API keys.
- **Use and cost**: calls, failures, average time, tokens in and out per model for 24 hours, 7 or 30 days, from the event log. The cost is worked out from the tokens the provider reported and the listed OpenRouter price; it is blank where either is missing, never guessed.

## Logs

- **Server log**: everything the process prints, kept in memory (the last 2,000 lines, a restart empties it), with level, source (the `[keeper@arc-testnet]` tag) and message. Keys, bearer tokens and secrets are removed before a line is kept. *Follow live* streams new lines (a fetch with the admin token reads the event stream, since a browser EventSource cannot send one; it reconnects from the last line seen). With live off the same log is a table paged by the server (50 a page).
- **Agent events** (`agent_events` table, schema version 5, kept 30 days): one row per model call, voice clip, test, error and admin action: time, wallet, result, duration, provider and model, streamed or plain, language, tokens, and a short machine-written note. It never holds a message, a reply, audio or a key.
- **Admin actions**: the rows of that table made by operators: model choice, key saved or removed (the name only), worker restart, pause or resume, voice switched, caches cleared.

## Privacy

The admin sees how much each wallet talks to the Agent and when, never what was said: the chat statistics are counts and times per wallet, and no admin route returns message text. Wallet addresses are public chain identifiers and are shown in full.

## API (all need an admin session or `ADMIN_TOKEN`)

`GET /admin/overview`, `POST /admin/selftest`, `GET /admin/logs?level&source&q&page&limit`, `GET /admin/logs/stream?after=<id>` (event stream), `GET /admin/events?kind&ok&wallet&page&limit`, `GET /admin/events/stats?hours`, `GET /admin/chat/stats`, `GET /admin/chat/threads?q&page&limit`, `GET|PUT /admin/voice`, `POST /admin/voice/test`, `POST /admin/cache/clear`, `GET /admin/agent-llm/catalog?provider&q&sort&free&json&noreasoning&page&limit`, `POST /admin/agent-llm/test`, `GET|PUT /admin/agent-llm`, `GET /admin/platform/users?network&page&limit&q`, plus the existing system, secrets and platform routes. Every list takes `page` (from 1) and `limit` and returns `rows`, `page`, `limit`, `total` and `pages`.

Checks: `tests/admin-backend.test.ts` (SQLite, and Postgres with `PG_TEST_URL`), `tests/admin.integration.test.ts` (the real backend with stand-ins for the model and speech services), `scripts/verify-admin-panel.ts` (a real browser, every tab).
