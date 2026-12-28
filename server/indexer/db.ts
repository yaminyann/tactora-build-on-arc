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
import { BUILTIN_NEWS } from '../../src/content/news'
import { insertNews } from '../news-store'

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

/**
 * One schema step. A step runs once, in order, and the highest version that ran is kept in `meta` (key schema_version). To change
 * the schema, add a step at the end with the next version and never edit a step that has shipped. A step should be safe to run
 * again (create ... if not exists), because a crash between the step and the version being recorded runs it a second time; on
 * Postgres all steps of one start share a transaction, so a failing step undoes the ones before it.
 */
export interface Migration {
  version: number
  name: string
  up: (db: Db, postgres: boolean) => Promise<void>
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'events and swaps',
    up: async (db) => {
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
    },
  },
  {
    version: 2,
    name: 'admin and platform queries filter by event name and time',
    up: async (db) => {
      await db`create index if not exists events_name_block on events (chain_id, name, block_number)`
      await db`create index if not exists events_time on events (chain_id, block_time)`
    },
  },
  {
    version: 3,
    name: 'the Agent conversation, one continuous thread per wallet',
    up: async (db) => {
      // Rows are never deleted. created_at is milliseconds, so bigint.
      await db`create table if not exists chat_messages (
        id text primary key,
        wallet_address text not null,
        role text not null,
        content text not null,
        metadata_json text not null default '{}',
        created_at bigint not null
      )`
      await db`create index if not exists chat_wallet_time on chat_messages (wallet_address, created_at desc)`
    },
  },
  {
    version: 4,
    name: 'history pages read a wallet newest first and filter by event name',
    up: async (db) => {
      await db`create index if not exists events_owner_time on events (owner, block_time desc)`
      await db`create index if not exists events_name_time on events (name, block_time desc)`
      await db`create index if not exists swaps_owner_time on swaps (owner, block_time desc)`
    },
  },
  {
    version: 5,
    name: 'what the Agent backend did, for the admin panel',
    up: async (db) => {
      // Model calls, voice clips, admin actions. No message text, ever. See agent-events.ts.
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
    },
  },
  {
    version: 6,
    name: 'Strategy Studio: strategies and their execution log',
    up: async (db) => {
      // A strategy is hidden (removed = 1), never dropped, so its log stays.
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
    },
  },
  {
    version: 7,
    name: 'the platform dashboard reads events and swaps in pages ordered by time',
    up: async (db) => {
      await db`create index if not exists events_stream on events (chain_id, block_time, block_number, log_index)`
      await db`create index if not exists swaps_time on swaps (chain_id, block_time, tx_hash)`
    },
  },
  {
    version: 8,
    name: 'block numbers and times are 64-bit on Postgres',
    up: async (db, postgres) => {
      // A 32-bit block_time runs out in 2038. SQLite integers are already 64-bit. Postgres rewrites each table once, under a lock
      // that holds writes (the indexer) for the duration: about as long as it took to load the rows. Bun returns bigint as a
      // string, so every reader of these columns converts with Number() (see queries.ts and paged.ts).
      if (!postgres) return
      await db`alter table events alter column block_number type bigint, alter column block_time type bigint`
      await db`alter table swaps alter column block_number type bigint, alter column block_time type bigint`
    },
  },
  {
    version: 9,
    name: 'one transaction can hold swaps of several wallets (passkey bundles)',
    // The one step that changes a key instead of adding: a build from before it can still read, but its swap reports fail on a
    // database that has run this.
    up: async (db, postgres) => {
      if (postgres) {
        await db`alter table swaps drop constraint if exists swaps_pkey`
        await db`alter table swaps add primary key (chain_id, tx_hash, owner)`
        return
      }
      // SQLite cannot change a primary key, so the table is copied. In one transaction, so a crash leaves the old table.
      await db.begin(async (tx) => {
        await tx`create table swaps_v9 (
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
          primary key (chain_id, tx_hash, owner)
        )`
        await tx`insert into swaps_v9 (chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time)
          select chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time from swaps`
        await tx`drop table swaps`
        await tx`alter table swaps_v9 rename to swaps`
        await tx`create index if not exists swaps_owner on swaps (chain_id, owner, block_number)`
        await tx`create index if not exists swaps_owner_time on swaps (owner, block_time desc)`
        await tx`create index if not exists swaps_time on swaps (chain_id, block_time, tx_hash)`
      })
    },
  },
  {
    version: 10,
    name: 'which kind of wallet an address is, for the admin user counts',
    up: async (db) => {
      // Filled from what the app reports when a wallet connects (server/wallet-events.ts), starting with the connections still on
      // record. Milliseconds, so bigint.
      await db`create table if not exists wallet_profiles (
        address text primary key,
        kind text not null,
        first_seen bigint not null,
        last_seen bigint not null
      )`
      await db`insert into wallet_profiles (address, kind, first_seen, last_seen)
        select wallet, coalesce(max(case when provider = 'passkey' then 'passkey' end), max(provider), 'other'), min(at), max(at)
        from agent_events where kind = 'wallet' and model = 'connected' and ok = 1 and wallet is not null group by wallet
        on conflict (address) do nothing`
    },
  },
  {
    version: 11,
    name: 'announcements and the changelog, written from the admin panel',
    up: async (db) => {
      await db`create table if not exists news_posts (
        id text primary key,
        kind text not null,
        date text not null,
        title text not null,
        summary text not null,
        category text not null,
        points_json text not null default '[]',
        link_label text,
        link_href text,
        soon integer not null default 0,
        pinned integer not null default 0,
        published integer not null default 1,
        updated_at bigint not null
      )`
      await db`create index if not exists news_posts_kind_date on news_posts (kind, date desc)`
      // What the pages showed before there was a table. Runs once; an entry the admin removes stays removed.
      for (const post of BUILTIN_NEWS) await insertNews(db, post)
    },
  },
]

/** The version this build brings a database to. */
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version

/** `steps` is only for tests, which run the schema as an older build left it. */
export async function migrate(db: Db, postgres = false, steps: readonly Migration[] = MIGRATIONS): Promise<void> {
  if (postgres) {
    // One process at a time: a transaction-scoped advisory lock is released when the transaction ends.
    await db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727001)`
      await applyMigrations(tx as unknown as Db, true, steps)
    })
    return
  }
  await applyMigrations(db, false, steps)
}

/** The version recorded in `meta`, 0 for a database that has none yet. */
export async function schemaVersion(db: Db): Promise<number> {
  const n = Number((await getMeta(db, 'schema_version')) ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

async function applyMigrations(db: Db, postgres: boolean, steps: readonly Migration[]): Promise<void> {
  await db`create table if not exists meta (key text primary key, value text not null)`
  const had = await schemaVersion(db)
  const latest = steps[steps.length - 1]?.version ?? 0
  if (had > latest) {
    // A newer build already changed this database (a rolling deploy, or a rollback). Steps only add, so this build still works; the
    // recorded version stays where it is so the newer build does not run its steps again.
    console.warn(`[db] schema version ${had} is newer than this build's ${latest}; leaving it as it is`)
    return
  }
  for (const m of steps) {
    if (m.version <= had) continue
    await m.up(db, postgres)
    await db`insert into meta (key, value) values ('schema_version', ${String(m.version)}) on conflict (key) do update set value = excluded.value`
  }
}

export async function getMeta(db: Db, key: string): Promise<string | null> {
  const rows = (await db`select value from meta where key = ${key}`) as { value: string }[]
  return rows[0]?.value ?? null
}

export async function setMeta(db: Db, key: string, value: string): Promise<void> {
  await db`insert into meta (key, value) values (${key}, ${value}) on conflict (key) do update set value = excluded.value`
}
