import { describe, expect, test } from 'bun:test'
import { SQL } from 'bun'
import { MIGRATIONS, SCHEMA_VERSION, getMeta, migrate, openDb, schemaVersion, type Db, type Migration } from '../server/indexer/db'
import { historyFor, swapsFor } from '../server/indexer/queries'
import { historyPage, swapsPage } from '../server/indexer/paged'

// Versioned schema steps (M2-6). Steps run once, in order, the highest one is recorded in meta, and a database that is newer than
// the build is left alone.

const memory = () => new SQL('sqlite://:memory:')

async function names(db: Db, kind: 'table' | 'index'): Promise<string[]> {
  const rows = (await db`select name from sqlite_master where type = ${kind} order by name`) as { name: string }[]
  return rows.map((r) => r.name)
}

describe('schema steps', () => {
  test('are numbered 1 to N with no gap or repeat, each with a name, and the build version is the last', () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1))
    expect(new Set(MIGRATIONS.map((m) => m.name)).size).toBe(MIGRATIONS.length)
    expect(SCHEMA_VERSION).toBe(MIGRATIONS.length)
    expect(MIGRATIONS.every((m) => m.name.length > 10)).toBe(true)
  })

  test('a new database gets every table and index and records the build version', async () => {
    const db = memory()
    await migrate(db)
    expect(await schemaVersion(db)).toBe(SCHEMA_VERSION)
    const tables = await names(db, 'table')
    for (const t of ['events', 'swaps', 'meta', 'chat_messages', 'agent_events', 'agent_strategies', 'agent_strategy_logs', 'wallet_profiles']) expect(tables).toContain(t)
    const indexes = await names(db, 'index')
    for (const i of ['events_owner', 'events_name_block', 'events_owner_time', 'agent_events_at', 'agent_strategies_wallet', 'events_stream', 'swaps_time']) expect(indexes).toContain(i)
  })

  test('running again changes nothing and runs no step', async () => {
    const db = memory()
    const ran: number[] = []
    const steps: Migration[] = MIGRATIONS.map((m) => ({ ...m, up: async (d, p) => { ran.push(m.version); await m.up(d, p) } }))
    await migrate(db, false, steps)
    expect(ran).toEqual(MIGRATIONS.map((m) => m.version))
    ran.length = 0
    await migrate(db, false, steps)
    expect(ran).toEqual([])
  })

  test('a database an earlier build left at version 6 gets only the steps after it, and keeps its rows', async () => {
    const db = memory()
    await migrate(db, false, MIGRATIONS.filter((m) => m.version <= 6))
    expect(await schemaVersion(db)).toBe(6)
    await db`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args) values ('a', 1, '0xc', 10, 20, '0xh', 0, 'OrderCreated', '0xo', '1', '{}')`
    expect(await names(db, 'index')).not.toContain('events_stream')
    const ran: number[] = []
    await migrate(db, false, MIGRATIONS.map((m) => ({ ...m, up: async (d, p) => { ran.push(m.version); await m.up(d, p) } })))
    expect(ran).toEqual(MIGRATIONS.filter((m) => m.version > 6).map((m) => m.version))
    expect(await schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(await names(db, 'index')).toContain('events_stream')
    const rows = (await db`select count(*) as n from events`) as { n: number }[]
    expect(Number(rows[0]?.n)).toBe(1)
  })

  test('step 9 keeps every swap and lets one transaction hold a swap for each wallet in it', async () => {
    const db = memory()
    await migrate(db, false, MIGRATIONS.filter((m) => m.version <= 8))
    const put = (owner: string) =>
      db`insert into swaps (chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time) values (1, '0xs', ${owner}, '0xt', '0xa', '1', '0xb', '2', 10, 20)`
    await put('0xone')
    await expect(put('0xtwo').execute()).rejects.toThrow()
    await migrate(db)
    await put('0xtwo')
    const rows = (await db`select owner from swaps order by owner`) as { owner: string }[]
    expect(rows.map((r) => r.owner)).toEqual(['0xone', '0xtwo'])
    await expect(put('0xtwo').execute()).rejects.toThrow()
    expect(await names(db, 'index')).toEqual(expect.arrayContaining(['swaps_owner', 'swaps_owner_time', 'swaps_time']))
    expect(await names(db, 'table')).not.toContain('swaps_v9')
  })

  test('step 10 starts the wallet kinds from the connections still on record, and a passkey address stays a passkey', async () => {
    const db = memory()
    await migrate(db, false, MIGRATIONS.filter((m) => m.version <= 9))
    const connect = (id: string, at: number, wallet: string | null, provider: string, ok = 1, model = 'connected') =>
      db`insert into agent_events (id, at, kind, wallet, ok, provider, model, stream) values (${id}, ${at}, 'wallet', ${wallet}, ${ok}, ${provider}, ${model}, 0)`
    await connect('1', 100, '0xpk', 'passkey')
    await connect('2', 200, '0xpk', 'passkey')
    await connect('3', 150, '0xeoa', 'injected')
    await connect('4', 160, null, 'passkey', 1, 'register')
    await connect('5', 170, '0xfailed', 'injected', 0)
    await migrate(db)
    const rows = (await db`select address, kind, first_seen, last_seen from wallet_profiles order by address`) as { address: string; kind: string; first_seen: number; last_seen: number }[]
    expect(rows.map((r) => [r.address, r.kind, Number(r.first_seen), Number(r.last_seen)])).toEqual([['0xeoa', 'injected', 150, 150], ['0xpk', 'passkey', 100, 200]])
  })

  test('a database with no version recorded runs every step again, which is safe because they only create what is missing', async () => {
    const db = memory()
    await migrate(db)
    await db`delete from meta where key = 'schema_version'`
    expect(await schemaVersion(db)).toBe(0)
    await migrate(db)
    expect(await schemaVersion(db)).toBe(SCHEMA_VERSION)
  })

  test('a step that fails leaves the version at the last good step, and the next start continues from the failed one', async () => {
    const db = memory()
    let broken = true
    const steps: Migration[] = [
      { version: 1, name: 'first step makes a table', up: async (d) => { await d`create table if not exists t1 (a integer)` } },
      { version: 2, name: 'second step fails once', up: async (d) => { if (broken) throw new Error('disk full'); await d`create table if not exists t2 (a integer)` } },
      { version: 3, name: 'third step makes another table', up: async (d) => { await d`create table if not exists t3 (a integer)` } },
    ]
    await expect(migrate(db, false, steps)).rejects.toThrow('disk full')
    expect(await schemaVersion(db)).toBe(1)
    expect(await names(db, 'table')).not.toContain('t3')
    broken = false
    await migrate(db, false, steps)
    expect(await schemaVersion(db)).toBe(3)
    expect(await names(db, 'table')).toEqual(expect.arrayContaining(['t1', 't2', 't3']))
  })

  test('a database that a newer build already changed is left alone, and its version is not lowered', async () => {
    const db = memory()
    await migrate(db)
    await db`update meta set value = ${String(SCHEMA_VERSION + 3)} where key = 'schema_version'`
    const warn = console.warn
    const said: string[] = []
    console.warn = (m: unknown) => void said.push(String(m))
    const ran: number[] = []
    try {
      await migrate(db, false, MIGRATIONS.map((m) => ({ ...m, up: async (d, p) => { ran.push(m.version); await m.up(d, p) } })))
    } finally {
      console.warn = warn
    }
    expect(ran).toEqual([])
    expect(await getMeta(db, 'schema_version')).toBe(String(SCHEMA_VERSION + 3))
    expect(said.join(' ')).toContain('newer than this build')
  })

  test('a recorded version that is not a number counts as none', async () => {
    const db = memory()
    await migrate(db)
    await db`update meta set value = 'garbage' where key = 'schema_version'`
    expect(await schemaVersion(db)).toBe(0)
    await db`update meta set value = '-4' where key = 'schema_version'`
    expect(await schemaVersion(db)).toBe(0)
  })
})

// Needs a Postgres the tests may create databases on: PG_TEST_URL=postgres://user:pass@host:port/db
const PG = process.env.PG_TEST_URL

describe.skipIf(!PG)('on Postgres: block numbers and times become 64-bit (step 8)', () => {
  test('rows survive the change, new values past 2038 fit, and every reader still returns numbers', async () => {
    const base = new URL(PG as string)
    const name = `m26_${Date.now().toString(36)}`
    const admin = new SQL(PG as string)
    await admin.unsafe(`create database ${name}`)
    const url = new URL(base.toString())
    url.pathname = `/${name}`
    let db: Db | null = null
    try {
      const old = new SQL(url.toString())
      await migrate(old, true, MIGRATIONS.filter((m) => m.version <= 7))
      await old`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args) values ('a', 1, '0xc', 10, 2000000000, '0xh', 0, 'OrderCreated', '0xo', '1', '{}')`
      // The old width really cannot hold a time after 2038.
      let tooWide = false
      try {
        await old`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args) values ('b', 1, '0xc', 11, 4000000000, '0xh2', 0, 'OrderCreated', '0xo', '2', '{}')`
      } catch {
        tooWide = true
      }
      expect(tooWide).toBe(true)
      await old.close()

      db = await openDb(url.toString())
      expect(await schemaVersion(db)).toBe(SCHEMA_VERSION)
      const cols = (await db`select table_name, column_name, data_type from information_schema.columns where table_name in ('events', 'swaps') and column_name in ('block_number', 'block_time') order by table_name, column_name`) as { table_name: string; column_name: string; data_type: string }[]
      expect(cols).toHaveLength(4)
      expect(cols.every((c) => c.data_type === 'bigint')).toBe(true)
      await db`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args) values ('b', 1, '0xc', 5000000000, 4000000000, '0xh2', 0, 'OrderCreated', '0xo', '2', '{}')`
      await db`insert into swaps (chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time) values (1, '0xs', '0xo', '0xt', '0xa', '1', '0xb', '2', 5000000001, 4000000001)`

      const hist = await historyFor(db, { chainId: 1, owner: '0xo', limit: 10 })
      expect(hist.map((r) => [r.blockNumber, r.blockTime])).toEqual([[5000000000, 4000000000], [10, 2000000000]])
      const paged = await historyPage(db, { chainId: 1, owner: '0xo', page: 1, limit: 10 })
      expect(paged.rows.map((r) => [typeof r.blockNumber, typeof r.blockTime])).toEqual([['number', 'number'], ['number', 'number']])
      const sw = await swapsFor(db, { chainId: 1, owner: '0xo', limit: 5 })
      expect([sw[0]?.blockNumber, sw[0]?.blockTime]).toEqual([5000000001, 4000000001])
      const swp = await swapsPage(db, { chainId: 1, owner: '0xo', page: 1, limit: 5 })
      expect([typeof swp.rows[0]?.blockNumber, typeof swp.rows[0]?.blockTime]).toEqual(['number', 'number'])
      // Running the steps again on the changed database does nothing.
      await migrate(db, true)
      expect(await schemaVersion(db)).toBe(SCHEMA_VERSION)
    } finally {
      await db?.close()
      await admin.unsafe(`drop database if exists ${name} with (force)`)
      await admin.close()
    }
  })
})
