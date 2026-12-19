/**
 * Indexer storage. Uses Bun's SQL client, so the same code runs on SQLite (default, a local file, good
 * for development and single-node deployments) and Postgres (set DATABASE_URL=postgres://...).
 * Amounts are stored as decimal strings so values above 2^63 survive both engines.
 * On a container or VM, put the SQLite file (or the Postgres data) on a durable volume.
 *
 * Postgres is what to run in production and the only choice when the API, the indexer and the keeper are separate
 * containers (SQLite is one local file). Settings: DATABASE_POOL_MAX (default 10 connections per process),
 * DATABASE_IDLE_TIMEOUT_S (30), DATABASE_CONNECT_TIMEOUT_S (10). Migrations run at start, take an advisory lock so
 * several processes starting together cannot collide, and record the schema version in `meta`.
 */
import { SQL } from 'bun'
import fs from 'node:fs'
import path from 'node:path'

export type Db = SQL

export function defaultDatabaseUrl(): string {
  return process.env.DATABASE_URL ?? 'sqlite://./data/indexer.db'
}

export const isPostgresUrl = (url: string) => /^postgres(ql)?:\/\//.test(url)

export async function openDb(url: string = defaultDatabaseUrl()): Promise<Db> {
  if (url.startsWith('sqlite://') && !url.includes(':memory:')) {
    const file = url.slice('sqlite://'.length)
    fs.mkdirSync(path.dirname(file), { recursive: true })
  }
  const postgres = isPostgresUrl(url)
  const db = postgres
    ? new SQL({
        url,
        max: Math.max(1, Number(process.env.DATABASE_POOL_MAX ?? 10) || 10),
        idleTimeout: Math.max(1, Number(process.env.DATABASE_IDLE_TIMEOUT_S ?? 30) || 30),
        connectionTimeout: Math.max(1, Number(process.env.DATABASE_CONNECT_TIMEOUT_S ?? 10) || 10),
      })
    : new SQL(url)
  await migrate(db, postgres)
  return db
}

/** Bump when a migration step is added below. */
export const SCHEMA_VERSION = 7

export async function migrate(db: Db, postgres = false): Promise<void> {
  if (postgres) {
    // One process at a time: a transaction-scoped advisory lock is released when the transaction ends.
    await db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727001)`
      await applyMigrations(tx as unknown as Db)
    })
    return
  }
  await applyMigrations(db)
}

async function applyMigrations(db: Db): Promise<void> {
  await db`create table if not exists meta (key text primary key, value text not null)`
  await db`create table if not exists events (
    id text primary key,
    chain_id integer not null,
    contract text not null,
    block_number integer not null,
    block_time integer not null,
    tx_hash text not null,
    log_index integer not null,
    name text not null,
    owner text,
    item_id text,
    args text not null
  )`
  await db`create index if not exists events_owner on events (chain_id, owner, block_number)`
  await db`create index if not exists events_item on events (chain_id, name, item_id)`
  await db`create table if not exists swaps (
    chain_id integer not null,
    tx_hash text not null,
    owner text not null,
    target text not null,
    sell_token text not null,
    sell_amount text not null,
    buy_token text not null,
    buy_amount text not null,
    block_number integer not null,
    block_time integer not null,
    primary key (chain_id, tx_hash)
  )`
  await db`create index if not exists swaps_owner on swaps (chain_id, owner, block_number)`
  // v2: the admin and platform queries filter by event name and time.
  await db`create index if not exists events_name_block on events (chain_id, name, block_number)`
  await db`create index if not exists events_time on events (chain_id, block_time)`
  // v3: the Agent conversation, one continuous thread per wallet. Rows are never deleted. created_at is milliseconds, so bigint.
  await db`create table if not exists chat_messages (
    id text primary key,
    wallet_address text not null,
    role text not null,
    content text not null,
    metadata_json text not null default '{}',
    created_at bigint not null
  )`
  await db`create index if not exists chat_wallet_time on chat_messages (wallet_address, created_at desc)`
  // v4: history pages read a wallet's rows newest first and filter by event name, so both orders are indexed.
  await db`create index if not exists events_owner_time on events (owner, block_time desc)`
  await db`create index if not exists events_name_time on events (name, block_time desc)`
  await db`create index if not exists swaps_owner_time on swaps (owner, block_time desc)`
  // v5: what the Agent backend did (model calls, voice clips, admin actions), for the admin panel. No message text, ever. See agent-events.ts.
  await db`create table if not exists agent_events (
    id text primary key,
    at bigint not null,
    kind text not null,
    wallet text,
    ok integer not null,
    ms integer,
    provider text,
    model text,
    stream integer not null default 0,
    lang text,
    tokens_in integer,
    tokens_out integer,
    detail text
  )`
  await db`create index if not exists agent_events_at on agent_events (at desc)`
  await db`create index if not exists agent_events_kind_at on agent_events (kind, at desc)`
  await db`create index if not exists agent_events_wallet_at on agent_events (wallet, at desc)`
  // v6: Strategy Studio. Strategies and their execution log, per wallet and network. A strategy is hidden (removed = 1), never dropped, so its log stays.
  await db`create table if not exists agent_strategies (
    id text primary key,
    wallet_address text not null,
    chain_id integer not null,
    status text not null,
    name text not null,
    data_json text not null,
    created_at bigint not null,
    updated_at bigint not null,
    removed integer not null default 0
  )`
  await db`create index if not exists agent_strategies_wallet on agent_strategies (wallet_address, chain_id, removed, updated_at desc)`
  await db`create index if not exists agent_strategies_status on agent_strategies (wallet_address, chain_id, status, updated_at desc)`
  await db`create table if not exists agent_strategy_logs (
    id text primary key,
    strategy_id text not null,
    wallet_address text not null,
    chain_id integer not null,
    kind text not null,
    message text not null,
    meta_json text not null default '{}',
    created_at bigint not null
  )`
  await db`create index if not exists agent_strategy_logs_strategy on agent_strategy_logs (strategy_id, created_at desc)`
  await db`create index if not exists agent_strategy_logs_wallet on agent_strategy_logs (wallet_address, chain_id, created_at desc)`
  // v7: the platform dashboard reads events and swaps in pages ordered by time (platform-feed.ts), so both orders are indexed.
  await db`create index if not exists events_stream on events (chain_id, block_time, block_number, log_index)`
  await db`create index if not exists swaps_time on swaps (chain_id, block_time, tx_hash)`
  await db`insert into meta (key, value) values ('schema_version', ${String(SCHEMA_VERSION)}) on conflict (key) do update set value = excluded.value`
}

export async function getMeta(db: Db, key: string): Promise<string | null> {
  const rows = (await db`select value from meta where key = ${key}`) as { value: string }[]
  return rows[0]?.value ?? null
}

export async function setMeta(db: Db, key: string, value: string): Promise<void> {
  await db`insert into meta (key, value) values (${key}, ${value}) on conflict (key) do update set value = excluded.value`
}
