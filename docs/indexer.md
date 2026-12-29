# Indexer and history API

The backend can index the order contract's events into a database and serve history from it, so the browser no longer has to scan logs per user and market swaps are no longer stuck in one browser's local storage.

It is optional and off by default (`INDEXER_ENABLED=true` to start it). Nothing else depends on it: orders, quotes and the keeper work without it, and the frontend falls back to reading logs itself.

## What it stores

| Table | Content |
| --- | --- |
| `events` | Every event the order contract emits (`OrderCreated`, `OrderExecuted`, `DcaExecuted`, `ConfigQueued`, ...), with chain, block, block time, transaction hash, log index, `owner` and `item_id` columns for lookups, and the decoded arguments as JSON. Large numbers are stored as decimal strings so nothing is lost |
| `swaps` | Market swaps reported by browsers and verified against the chain (see below) |
| `meta` | The scan cursor per chain and contract |

Writes are idempotent (`on conflict do nothing`), so restarts, crashes and re-scans never duplicate rows. To re-scan from an earlier block, lower the cursor row in `meta`.

## Database

The code uses Bun's SQL client, so one code path runs on both engines:

- **SQLite** (default): `sqlite://./data/indexer.db`. Good for development and a single backend. Put `data/` on a durable volume in any container; it is git-ignored.
- **Postgres**: `DATABASE_URL=postgres://user:pass@host:5432/db`. The SQL is portable, but only SQLite has been run against it so far. Test your Postgres before relying on it.

## How scanning works

Each pass reads the chain head, then fetches logs from the cursor in ranges (2,000 blocks to start). If the RPC rejects a range, the range halves until it is accepted. The cursor moves forward after every committed batch. Logs are requested for the contract address only and decoded locally, because a filter listing every event topic exceeded a public RPC's request limit.

The first run starts at the deployment block (from `VITE_ORDERS_DEPLOY_TX_ARC_*`), or `INDEXER_START_BLOCK`, or the last 50,000 blocks if neither is set. Arc has deterministic finality, so there is no reorg handling; do not point this at a chain that can reorg without a longer re-read window (below).

### Reading the newest blocks again

Arc has no reorgs, but a block can still be missed. The RPC pool answers request by request and fails over when a node errors or is rate limited, so the head can come from one node and `eth_getLogs` from another that is a few blocks behind. Such a node may answer a range that reaches past its own head with what it has, or with nothing, and no error. The cursor then moved past blocks whose logs had never been seen, and nothing read them again.

Every pass now reads again the last `INDEXER_RESCAN_BLOCKS` blocks before the cursor (default 120, about a minute on Arc at roughly two blocks a second; `0` turns it off, the most is 10,000). Inserts are idempotent, so this costs no duplicate rows; it makes the pass's `getLogs` range 120 blocks longer, which is one request either way (the pass already makes one). An event that turns up in the re-read part that was not stored before is counted:

- the indexer status has `lateEvents` (since the process started) and `rescanBlocks`;
- the log says `the re-read of blocks A..B found N event(s) that an earlier pass had missed: an RPC node answered from behind the head`.

A `lateEvents` that keeps growing means one of the RPC endpoints is often behind: check `rpc-pool` failovers in the admin System tab or the provider. The stored cursor only moves forward, so a failed pass in the middle of the re-read part cannot pull it back. Limits: a node more than the window behind is not covered (the event is then found only by lowering the cursor row in `meta` by hand), and a provider that rejects ranges longer than the window makes each pass halve its range once or twice before it is accepted, as it already does when catching up.

## Endpoints

All read endpoints return `503 INDEXER_DISABLED` when the indexer is off, and honour `ALLOWED_ORIGINS`.

| Endpoint | Purpose |
| --- | --- |
| `GET /history?owner=0x..&limit=50&before=<block>` | The owner's events, newest first. `next` is the block to pass as `before` for the next page, or `null` at the end |
| `GET /swaps?owner=0x..&limit=50` | The owner's verified market swaps |
| `GET /history?owner=0x..&page=2&limit=20`, `GET /swaps?owner=0x..&page=2` | The same lists cut by page number (1 is the newest). Returns the rows plus `page`, `limit`, `total` and `pages` |
| `GET /pnl?owner=0x..&days=30` | Profit and loss, win rate, volume, fees (protocol, flat keeper, gas), buys against sells, order types, per-token figures, best and worst sell, positions at average cost and a per-day series, worked out from the owner's whole trade log (newest 5,000 rows). `days` narrows every figure except the positions to the last N days (0 or absent: all); the average cost is still kept over the whole log. A swap between two coins has no USDC side: it counts as a trade with no volume and no PnL. Cached 10 seconds. See [agent-station.md](agent-station.md) for the method |
| `GET /activity?owner=0x..&page=1&limit=20&gas=1` | The trade and fee log: order fills, DCA buys and market swaps in one list, each with its type, amounts, price, protocol fee, flat keeper fee and (with `gas=1`) the filling transaction's gas in USDC units. Always paged |
| `GET /stats` | Cursor, head, lag in blocks, event counts per name, swap count |
| `POST /swaps` `{ "chainId": 5042, "hash": "0x.." }` | Report a confirmed market swap |

**Schema.** The tables are built by numbered steps (`MIGRATIONS` in `server/indexer/db.ts`, version kept in `meta`); see "Change the database schema" in [operations.md](operations.md). On Postgres `block_number` and `block_time` are `bigint` since step 8, which the driver returns as text, so every reader converts them with `Number()`; a new query that reads them must do the same.

**Platform statistics.** The admin Statistics page reads events by `(block_time, block_number, log_index)` and swaps by `(block_time, tx_hash)`, 5,000 rows at a time, through the indexes `events_stream` and `swaps_time` (schema version 7). It reads the whole history once and afterwards only the last two hours (`server/platform-feed.ts`, see [admin-panel.md](admin-panel.md)). The first start on a large database creates the two indexes, which took about a second for 1.2 million rows on SQLite (not timed on Postgres, where building an index holds a lock on the table meanwhile).

**Paging.** `page` starts at 1, `limit` defaults to 20 and is at most 50; a page past the end returns the last page. Reads use the indexes on `(owner, block_time desc)` and `(name, block_time desc)` for events and `(owner, block_time desc)` for swaps (schema version 4). Fees come from the `PlatformFeePaid` and `KeeperFlatFeePaid` events of the filling transaction. A transaction that filled several orders cannot be split between them, so those rows report `feeNote: "batched"` with no fee, and a market swap reports `feeNote: "in-price"`. Gas is read from the receipt for the rows on the page and cached; a missing receipt gives `null`.

`GET /health` includes an `indexer` block (cursor, head, `lagBlocks`, last error; the raw error is shown only to operators).

## Why a swap report cannot be forged

Market swaps never touch the order contract, so nothing onchain marks them as this app's. The browser reports a transaction hash after it confirms, and the backend ignores everything else the caller says. It fetches the receipt itself and accepts the swap only if:

1. the transaction succeeded and was sent to a known swap contract for that chain (0x AllowanceHolder or the KyberSwap, OpenOcean, LI.FI or SushiSwap router; see `server/gateway/targets.ts`);
2. exactly one token left the sender and exactly one other token arrived, derived from the ERC-20 `Transfer` logs (a refund of part of the input is netted out).

Arc emits a `Transfer`-shaped log for the native gas fee from the pseudo-address `0xfffffffffffffffffffffffffffffffffffffffe`; it is ignored. This was found by running the verifier against a real swap: without the exception the swap was rejected as ambiguous.

**Passkey wallets.** A Circle smart account does not send its own transaction: a bundler calls `handleOps` on the ERC-4337 EntryPoint (v0.7), so the receipt names the bundler and the EntryPoint. For such a receipt the backend reads the transaction input, and accepts a wallet's operation only if it succeeded and every call in it goes to a known swap contract or is a token approval for one. The amounts come from the `Transfer` logs of that operation alone, and each wallet in a bundle gets its own row (the `swaps` key is chain, transaction and wallet, schema version 9). Before this, passkey market swaps were refused and missing from the history and the admin counts.

A wrong or forged hash can therefore only fail verification. `POST /swaps` has its own per-client rate limit (30 per minute).

## Operating it

| Signal | Meaning | Action |
| --- | --- | --- |
| `indexer.lagBlocks` rising | Scanning slower than the chain | Check RPC limits and latency; shrink `INDEXER_INTERVAL_MS` |
| `indexer.lastError` set | The last pass failed | An alert is sent once per 15 minutes when `ALERT_WEBHOOK_URL` is set; most RPC failures clear on the next pass |
| Cursor stuck | A single block range keeps failing | Check the RPC; the indexer halves the range down to one block before giving up |

Configuration: `INDEXER_ENABLED`, `INDEXER_INTERVAL_MS`, `INDEXER_START_BLOCK`, `DATABASE_URL`. See [operations.md](operations.md#configuration-reference).

## Limits

- One chain per backend process. Run another process (and database) for the second network.
- No per-position PnL view yet; the data is there for it.
- The frontend merges server swaps into Trade history, but order history and positions still read the chain directly.
