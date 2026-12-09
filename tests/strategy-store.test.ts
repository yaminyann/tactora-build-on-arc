import { describe, expect, test } from 'bun:test'
import { SQL } from 'bun'
import { migrate } from '../server/indexer/db'
import { appendLogs, filterStatuses, listLogs, listStrategies, parseLogs, parseStrategyBatch, removeStrategy, saveStrategy, type StoredStrategy } from '../server/strategy-store'

const A = '0x00000000000000000000000000000000000a11ce'
const B = '0x0000000000000000000000000000000000000b0b'
const CHAIN = 5042002

/** Set PG_TEST_URL=postgres://... to run these same tests on Postgres instead of in-memory SQLite. */
const PG = process.env.PG_TEST_URL
let shared: InstanceType<typeof SQL> | null = null
async function fresh() {
  const db = PG ? (shared ??= new SQL(PG)) : new SQL('sqlite://:memory:')
  await migrate(db, Boolean(PG))
  if (PG) {
    await db`delete from agent_strategies`
    await db`delete from agent_strategy_logs`
  }
  return db
}

const strat = (i: number, status: StoredStrategy['status'] = 'draft', updatedAt = 1_700_000_000_000 + i * 1000): StoredStrategy => ({
  id: `strategy-${String(i).padStart(4, '0')}`,
  chainId: CHAIN,
  status,
  name: `Strategy ${i}`,
  strategy: { id: `strategy-${String(i).padStart(4, '0')}`, name: `Strategy ${i}`, status, owner: null, createdAt: 1_700_000_000_000, updatedAt, n: i },
  createdAt: 1_700_000_000_000,
  updatedAt,
})

describe('strategy store: saving', () => {
  test('a save is kept and read back whole', async () => {
    const db = await fresh()
    expect(await saveStrategy(db, A, strat(1))).toBe('saved')
    const page = await listStrategies(db, A, CHAIN)
    expect(page.total).toBe(1)
    expect(page.items[0].strategy.n).toBe(1)
    expect(page.counts.draft).toBe(1)
  })

  test('the same save twice changes nothing (idempotent)', async () => {
    const db = await fresh()
    expect(await saveStrategy(db, A, strat(1))).toBe('saved')
    expect(await saveStrategy(db, A, strat(1))).toBe('unchanged')
    expect((await listStrategies(db, A, CHAIN)).total).toBe(1)
  })

  test('a newer copy replaces an older one and an older copy never replaces a newer one', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1, 'draft', 1000))
    expect(await saveStrategy(db, A, strat(1, 'active', 2000))).toBe('saved')
    expect(await saveStrategy(db, A, strat(1, 'draft', 1500))).toBe('stale')
    const page = await listStrategies(db, A, CHAIN)
    expect(page.items[0].status).toBe('active')
    expect(page.items[0].updatedAt).toBe(2000)
  })

  test('another wallet cannot take over or read a strategy id', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1))
    expect(await saveStrategy(db, B, strat(1, 'active', 9_999_999_999_999))).toBe('foreign')
    expect((await listStrategies(db, B, CHAIN)).total).toBe(0)
    expect((await listStrategies(db, A, CHAIN)).items[0].status).toBe('draft')
  })

  test('each network has its own list', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1))
    await saveStrategy(db, A, { ...strat(2), chainId: 5042 })
    expect((await listStrategies(db, A, CHAIN)).total).toBe(1)
    expect((await listStrategies(db, A, 5042)).total).toBe(1)
  })
})

describe('strategy store: pages and the status filter', () => {
  test('pages, totals and per-status counts', async () => {
    const db = await fresh()
    for (let i = 0; i < 23; i++) await saveStrategy(db, A, strat(i, i % 3 === 0 ? 'active' : i % 3 === 1 ? 'paused' : 'cancelled'))
    const p1 = await listStrategies(db, A, CHAIN, { limit: 10 })
    expect(p1.total).toBe(23)
    expect(p1.pages).toBe(3)
    expect(p1.items.length).toBe(10)
    expect(p1.items[0].updatedAt).toBeGreaterThan(p1.items[9].updatedAt)
    const p3 = await listStrategies(db, A, CHAIN, { limit: 10, page: 3 })
    expect(p3.items.length).toBe(3)
    expect(p1.counts).toMatchObject({ all: 23, active: 8, paused: 8, cancelled: 7 })
  })

  test('a status filter narrows the total and the pages, and a page past the end is clamped', async () => {
    const db = await fresh()
    for (let i = 0; i < 23; i++) await saveStrategy(db, A, strat(i, i % 3 === 0 ? 'active' : 'cancelled'))
    const active = await listStrategies(db, A, CHAIN, { status: 'active', limit: 5 })
    expect(active.total).toBe(8)
    expect(active.pages).toBe(2)
    expect(active.items.every((s) => s.status === 'active')).toBe(true)
    const done = await listStrategies(db, A, CHAIN, { status: 'completed,cancelled', limit: 50 })
    expect(done.total).toBe(15)
    const past = await listStrategies(db, A, CHAIN, { status: 'active', limit: 5, page: 99 })
    expect(past.page).toBe(2)
    expect(filterStatuses('nonsense')).toBeNull()
    expect(filterStatuses('all')).toBeNull()
  })
})

describe('strategy store: removing', () => {
  test('only a draft, finished or cancelled strategy can be removed, and its log stays', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1, 'active'))
    await saveStrategy(db, A, strat(2, 'cancelled'))
    await appendLogs(db, A, CHAIN, [{ id: 'log-0000001', strategyId: 'strategy-0002', chainId: CHAIN, kind: 'cancelled', message: 'Cancelled', meta: {} }])
    expect(await removeStrategy(db, A, 'strategy-0001')).toBe('active')
    expect(await removeStrategy(db, B, 'strategy-0002')).toBe('missing')
    expect(await removeStrategy(db, A, 'strategy-0002')).toBe('removed')
    expect((await listStrategies(db, A, CHAIN)).total).toBe(1)
    expect((await listLogs(db, A, CHAIN, { strategyId: 'strategy-0002' })).total).toBe(1)
  })

  test('saving a removed strategy again brings it back', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1, 'cancelled', 1000))
    await removeStrategy(db, A, 'strategy-0001')
    expect((await listStrategies(db, A, CHAIN)).removed.map((r) => r.id)).toEqual(['strategy-0001'])
    expect(await saveStrategy(db, A, strat(1, 'draft', 2000))).toBe('stale')
    expect(await saveStrategy(db, A, strat(1, 'draft', Date.now() + 60_000))).toBe('saved')
    const page = await listStrategies(db, A, CHAIN)
    expect(page.total).toBe(1)
    expect(page.removed).toEqual([])
  })
})

describe('strategy log', () => {
  const line = (i: number, strategyId = 'strategy-0001') => ({ id: `log-${String(i).padStart(7, '0')}`, strategyId, chainId: CHAIN, kind: 'execution' as const, message: `Line ${i}`, meta: { i } })

  test('lines are stored once however often they are sent, newest first, in pages', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1, 'active'))
    expect(await appendLogs(db, A, CHAIN, [line(1), line(2), line(3)], () => 1_000)).toEqual({ saved: 3, refused: 0 })
    expect(await appendLogs(db, A, CHAIN, [line(2), line(3), line(4)], () => 9_000)).toEqual({ saved: 1, refused: 0 })
    const page = await listLogs(db, A, CHAIN, { strategyId: 'strategy-0001', limit: 3 })
    expect(page.total).toBe(4)
    expect(page.pages).toBe(2)
    expect(page.logs[0].message).toBe('Line 4')
    expect((await listLogs(db, A, CHAIN, { strategyId: 'strategy-0001', limit: 3, page: 2 })).logs.length).toBe(1)
  })

  test('a line for a strategy the wallet does not own is refused', async () => {
    const db = await fresh()
    await saveStrategy(db, A, strat(1, 'active'))
    expect(await appendLogs(db, B, CHAIN, [line(1)])).toEqual({ saved: 0, refused: 1 })
    expect((await listLogs(db, A, CHAIN)).total).toBe(0)
  })
})

describe('what a client may send', () => {
  const body = (s: unknown) => ({ chainId: CHAIN, strategies: [s] })
  const good = { id: 'abcdef123456', name: 'Buy the dip', status: 'draft', owner: null, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 }

  test('a well-formed strategy passes', () => {
    expect(parseStrategyBatch(body(good), A).ok).toBe(true)
  })
  test('bad id, status, name, times, owner, size and chain are refused', () => {
    for (const bad of [{ ...good, id: 'x' }, { ...good, id: 'has space here' }, { ...good, status: 'hacked' }, { ...good, name: '' }, { ...good, createdAt: 'soon' }, { ...good, owner: B }, { ...good, blob: 'x'.repeat(30_000) }]) {
      expect(parseStrategyBatch(body(bad), A).ok).toBe(false)
    }
    expect(parseStrategyBatch({ chainId: 0, strategies: [good] }, A).ok).toBe(false)
    expect(parseStrategyBatch({ chainId: CHAIN, strategies: [] }, A).ok).toBe(false)
    expect(parseStrategyBatch({ chainId: CHAIN, strategies: Array.from({ length: 101 }, () => good) }, A).ok).toBe(false)
  })
  test('the owner may be the signed-in wallet, in any case', () => {
    expect(parseStrategyBatch(body({ ...good, owner: A.toUpperCase().replace('0X', '0x') }), A).ok).toBe(true)
  })
  test('log lines are checked too', () => {
    const l = { strategyId: 'abcdef123456', kind: 'activated', message: 'ok' }
    expect(parseLogs({ chainId: CHAIN, logs: [l] }).ok).toBe(true)
    expect(parseLogs({ chainId: CHAIN, logs: [{ ...l, kind: 'weird' }] }).ok).toBe(false)
    expect(parseLogs({ chainId: CHAIN, logs: [{ ...l, message: '' }] }).ok).toBe(false)
    expect(parseLogs({ chainId: CHAIN, logs: [{ ...l, meta: { x: 'y'.repeat(5000) } }] }).ok).toBe(false)
    expect(parseLogs({ chainId: CHAIN, logs: Array.from({ length: 61 }, () => l) }).ok).toBe(false)
  })
})
