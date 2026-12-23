import { describe, expect, test } from 'bun:test'
import { openDb, type Db } from '../server/indexer/db'
import { platformEventsPage, platformSwapsPage } from '../server/indexer/queries'
import { StatsFeed } from '../server/platform-feed'
import { PlatformAccumulator, computePlatformStats, type EventLite, type SwapLite } from '../server/platform-stats'
import { referencePlatformStats } from './fixtures/platform-stats-reference'

// The platform statistics are read in pages into a running total (M2-1). The all-in-memory implementation they replace is kept
// in tests/fixtures/platform-stats-reference.ts, and every result here is compared with it on the same rows.

const CHAIN = 1
const CONTRACT = '0x3d77826ee65c042d016a12568320e1a8ae877a52'
const OTHER_CONTRACT = '0x9999999999999999999999999999999999999999'
const USDC = '0x3600000000000000000000000000000000000000'
const TOKEN = '0x00000000000000000000000000000000000b7c01'
const TOKEN2 = '0x00000000000000000000000000000000000b7c02'
const NOW = 1_800_000_000
const OPTS = { usdc: USDC, feeBps: 30, nowSec: NOW, days: 30, topUsers: 50 }

/** Set PG_TEST_URL=postgres://... to run these same tests on Postgres instead of in-memory SQLite. */
const PG = process.env.PG_TEST_URL
let shared: Db | null = null

async function freshDb(): Promise<Db> {
  const db = PG ? (shared ??= await openDb(PG)) : await openDb('sqlite://:memory:')
  if (PG) {
    await db`delete from events`
    await db`delete from swaps`
  }
  return db
}

/** A small seeded generator, so a failing run can be repeated. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

interface Row {
  e: EventLite
  block: number
  log: number
  contract: string
}

let counter = 0
function addr(i: number): string {
  return `0x${(i + 1).toString(16).padStart(40, '0')}`
}

/**
 * A consistent history: every execution, cancellation and expiry follows its creation, times are all different, and the
 * rows are returned in time order. Returns the events and the swaps.
 */
function history(seed: number, wallets: number, orders: number, plans: number, swaps: number, start: number, step = 61): { rows: Row[]; swaps: SwapLite[] } {
  const rnd = rng(seed)
  const rows: Row[] = []
  const out: SwapLite[] = []
  let t = start
  let block = 1_000 + Math.floor(start / 10)
  const push = (name: string, owner: string | null, itemId: string | null, args: Record<string, unknown>, log = 0, time = t) => {
    rows.push({ e: { name, owner, itemId, blockTime: time, txHash: `0x${(++counter).toString(16).padStart(8, '0')}`, args }, block: block++, log, contract: CONTRACT })
  }
  const tick = () => {
    t += step + Math.floor(rnd() * 20)
  }
  for (let i = 0; i < orders; i++) {
    const owner = addr(Math.floor(rnd() * wallets))
    const id = String(seed * 100_000 + i)
    const side = rnd() < 0.5 ? 0 : 1
    tick()
    push('OrderCreated', owner, id, { params: { side, orderType: Math.floor(rnd() * 7) } })
    const fate = rnd()
    tick()
    if (fate < 0.6) {
      push('OrderExecuted', owner, id, { amountIn: String(1_000_000 + Math.floor(rnd() * 90_000_000)), net: String(1_000_000 + Math.floor(rnd() * 90_000_000)), keeperFee: rnd() < 0.5 ? '10000' : '0' })
      if (rnd() < 0.7) push('PlatformFeePaid', null, null, { token: rnd() < 0.8 ? USDC : TOKEN, amount: String(Math.floor(rnd() * 5000)) }, 1)
      if (rnd() < 0.7) push('KeeperFlatFeePaid', null, null, { amount: '10000' }, 2)
    } else if (fate < 0.8) push('OrderCancelled', owner, id, {})
    else if (fate < 0.9) push('OrderExpired', owner, id, {})
  }
  for (let i = 0; i < plans; i++) {
    const owner = addr(Math.floor(rnd() * wallets))
    const id = String(seed * 100_000 + 50_000 + i)
    tick()
    push('DcaCreated', owner, id, {})
    const runs = Math.floor(rnd() * 4)
    for (let r = 0; r < runs; r++) {
      tick()
      push('DcaExecuted', owner, id, { amountIn: String(500_000 + Math.floor(rnd() * 5_000_000)), keeperFee: rnd() < 0.3 ? '5' : '0' })
    }
    tick()
    if (rnd() < 0.3) push('DcaCancelled', owner, id, {})
    else if (rnd() < 0.3) push('DcaCompleted', owner, id, {})
  }
  for (let i = 0; i < swaps; i++) {
    tick()
    const kind = rnd()
    const owner = addr(Math.floor(rnd() * wallets))
    const sell = kind < 0.4 ? USDC : kind < 0.8 ? TOKEN : TOKEN2
    const buy = kind < 0.4 ? TOKEN : kind < 0.8 ? USDC : TOKEN
    out.push({ owner, txHash: `0xs${(++counter).toString(16).padStart(8, '0')}`, sellToken: sell, sellAmount: String(1_000_000 + Math.floor(rnd() * 50_000_000)), buyToken: buy, buyAmount: String(1_000_000 + Math.floor(rnd() * 50_000_000)), blockTime: t })
  }
  return { rows, swaps: out }
}

async function save(db: Db, rows: Row[], swaps: SwapLite[]): Promise<void> {
  for (const r of rows) {
    await db`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args)
      values (${`${CHAIN}:${r.e.txHash}:${r.log}`}, ${CHAIN}, ${r.contract}, ${r.block}, ${r.e.blockTime}, ${r.e.txHash}, ${r.log}, ${r.e.name}, ${r.e.owner}, ${r.e.itemId}, ${JSON.stringify(r.e.args)})`
  }
  for (const s of swaps) {
    await db`insert into swaps (chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time)
      values (${CHAIN}, ${s.txHash}, ${s.owner}, ${CONTRACT}, ${s.sellToken}, ${s.sellAmount}, ${s.buyToken}, ${s.buyAmount}, ${s.blockTime}, ${s.blockTime})`
  }
}

const feedFor = (db: Db, extra: Partial<ConstructorParameters<typeof StatsFeed>[0]> = {}) => new StatsFeed({ db, chainId: CHAIN, contract: CONTRACT, usdc: USDC, page: 7, minGapMs: 0, ...extra })
const only = (rows: Row[]) => rows.filter((r) => r.contract === CONTRACT).map((r) => r.e)
const expected = (rows: Row[], swaps: SwapLite[], feeBps: number | null = 30) => referencePlatformStats(only(rows), swaps, { ...OPTS, feeBps })

describe('platform statistics: the running total', () => {
  test('gives the same numbers as the all-in-memory version, whatever order the events arrive in', () => {
    const { rows, swaps } = history(1, 12, 80, 15, 40, NOW - 20 * 86_400)
    const events = only(rows)
    const want = referencePlatformStats(events, swaps, OPTS)
    expect(computePlatformStats(events, swaps, OPTS)).toEqual(want)
    const rnd = rng(9)
    const shuffled = [...events].sort(() => rnd() - 0.5)
    expect(computePlatformStats(shuffled, swaps, OPTS)).toEqual(want)
  })

  test('a chain clock ahead of this machine\'s still puts the newest trades inside the window', () => {
    const { rows, swaps } = history(3, 5, 20, 3, 8, NOW + 2 * 86_400)
    const events = only(rows)
    const ahead = Math.max(...events.map((e) => e.blockTime), ...swaps.map((s) => s.blockTime))
    expect(ahead).toBeGreaterThan(NOW + 86_400)
    const want = referencePlatformStats(events, swaps, OPTS)
    expect(computePlatformStats(events, swaps, OPTS)).toEqual(want)
    expect(want.days[want.days.length - 1]?.date).toBe(new Date((ahead - (ahead % 86_400)) * 1000).toISOString().slice(0, 10))
    expect(want.volumeUnits.total).not.toBe('0')
  })

  test('reading the result does not change it, and adding more rows afterwards does', () => {
    const { rows, swaps } = history(2, 6, 30, 5, 10, NOW - 5 * 86_400)
    const acc = new PlatformAccumulator({ usdc: USDC, feeBps: 30 })
    for (const r of rows) acc.addEvent(r.e)
    for (const s of swaps) acc.addSwap(s)
    const a = acc.result({ nowSec: NOW, days: 30, topUsers: 50 })
    expect(acc.result({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(a)
    acc.addSwap({ owner: addr(99), txHash: '0xnew', sellToken: USDC, sellAmount: '7000000', buyToken: TOKEN, buyAmount: '1', blockTime: NOW - 10 })
    const b = acc.result({ nowSec: NOW, days: 30, topUsers: 50 })
    expect(b.users.total).toBe(a.users.total + 1)
    expect(BigInt(b.volumeUnits.swaps) - BigInt(a.volumeUnits.swaps)).toBe(7_000_000n)
  })

  test('forgets an order\'s side when it ends, so memory follows open orders, not history', () => {
    const acc = new PlatformAccumulator({ usdc: USDC, feeBps: null, pruneSides: true })
    for (let i = 0; i < 500; i++) {
      acc.addEvent({ name: 'OrderCreated', owner: addr(1), itemId: String(i), blockTime: NOW - 1000 + i, txHash: `0xc${i}`, args: { params: { side: 1, orderType: 0 } } })
      if (i % 5 !== 0) acc.addEvent({ name: i % 2 ? 'OrderExecuted' : 'OrderCancelled', owner: addr(1), itemId: String(i), blockTime: NOW - 500 + i, txHash: `0xe${i}`, args: { amountIn: '1', net: '2', keeperFee: '0' } })
    }
    expect(acc.size.openOrders).toBe(100)
    expect(acc.result({ nowSec: NOW, days: 7, topUsers: 5 }).orders.open).toBe(100)
  })

  test('keeps the list of recent activity short however much history it has seen', () => {
    const acc = new PlatformAccumulator({ usdc: USDC, feeBps: null })
    for (let i = 0; i < 5_000; i++) acc.addEvent({ name: 'DcaCreated', owner: addr(i % 7), itemId: String(i), blockTime: NOW - 6_000 + i, txHash: `0x${i}`, args: {} })
    const r = acc.result({ nowSec: NOW, days: 7, topUsers: 5 })
    expect(r.recent).toHaveLength(25)
    expect(r.recent[0]?.time).toBe(NOW - 6_000 + 4_999)
    expect(r.recent[24]?.time).toBe(NOW - 6_000 + 4_975)
  })
})

describe('platform statistics: reading the history in pages', () => {
  test('a page never repeats or skips a row, even when many rows share one block time', async () => {
    const db = await freshDb()
    const rows: Row[] = []
    for (let i = 0; i < 23; i++) rows.push({ e: { name: 'DcaCreated', owner: addr(i), itemId: String(i), blockTime: 5_000 + Math.floor(i / 6), txHash: `0xh${i}`, args: { i } }, block: 100 + Math.floor(i / 3), log: i % 3, contract: CONTRACT })
    rows.push({ e: { name: 'DcaCreated', owner: addr(1), itemId: 'x', blockTime: 5_000, txHash: '0xother', args: {} }, block: 50, log: 0, contract: OTHER_CONTRACT })
    rows.push({ e: { name: 'Paused', owner: null, itemId: null, blockTime: 5_000, txHash: '0xpause', args: {} }, block: 51, log: 0, contract: CONTRACT })
    await save(db, rows, [])
    const seen: string[] = []
    let after = null as { time: number; block: number; log: number } | null
    for (let guard = 0; guard < 20; guard++) {
      const page = await platformEventsPage(db, { chainId: CHAIN, contract: CONTRACT, after, limit: 4 })
      for (const r of page) seen.push(r.txHash)
      const last = page[page.length - 1]
      if (last) after = { time: last.blockTime, block: last.blockNumber, log: last.logIndex }
      if (page.length < 4) break
    }
    expect(seen).toEqual(Array.from({ length: 23 }, (_, i) => `0xh${i}`))
    // Starting from a time skips what is earlier. A chain-wide read (no contract) includes the other contract's row.
    const since = await platformEventsPage(db, { chainId: CHAIN, contract: CONTRACT, sinceTime: 5_003, limit: 100 })
    expect(since.every((r) => r.blockTime >= 5_003)).toBe(true)
    expect(since.length).toBe(23 - 18)
    const all = await platformEventsPage(db, { chainId: CHAIN, contract: '', limit: 100 })
    expect(all.some((r) => r.txHash === '0xother')).toBe(true)
    expect(all.some((r) => r.name === 'Paused')).toBe(false)
  })

  test('swaps page the same way', async () => {
    const db = await freshDb()
    const swaps: SwapLite[] = Array.from({ length: 11 }, (_, i) => ({ owner: addr(i), txHash: `0xs${String(i).padStart(2, '0')}`, sellToken: USDC, sellAmount: '1', buyToken: TOKEN, buyAmount: '1', blockTime: 9_000 + Math.floor(i / 4) }))
    await save(db, [], swaps)
    const seen: string[] = []
    let after = null as { time: number; txHash: string; owner: string } | null
    for (let guard = 0; guard < 20; guard++) {
      const page = await platformSwapsPage(db, { chainId: CHAIN, after, limit: 3 })
      for (const r of page) seen.push(r.txHash)
      const last = page[page.length - 1]
      if (last) after = { time: last.blockTime, txHash: last.txHash, owner: last.owner }
      if (page.length < 3) break
    }
    expect(seen).toEqual(swaps.map((s) => s.txHash))
  })

  test('swaps of several wallets in one bundle transaction are all counted once, across page boundaries', async () => {
    const db = await freshDb()
    const swaps: SwapLite[] = Array.from({ length: 7 }, (_, i) => ({ owner: addr(i), txHash: '0xbundle', sellToken: USDC, sellAmount: '1000000', buyToken: TOKEN, buyAmount: '1', blockTime: 9_000 }))
    await save(db, [], swaps)
    const feed = new StatsFeed({ db, chainId: CHAIN, contract: '', usdc: USDC, page: 3, minGapMs: 0, now: () => 9_100_000 })
    await feed.refresh(null)
    await feed.refresh(null)
    const stats = feed.stats({ nowSec: 9_100, days: 7, topUsers: 100 })
    expect(stats.swaps.count).toBe(7)
    expect(stats.users.total).toBe(7)
    expect(stats.volumeUnits.swaps).toBe('7000000')
  })
})

describe('platform statistics feed', () => {
  test('reads a history longer than one page, with the numbers of the all-in-memory version', async () => {
    const db = await freshDb()
    const { rows, swaps } = history(3, 20, 150, 25, 60, NOW - 25 * 86_400)
    await save(db, rows, swaps)
    expect(rows.length).toBeGreaterThan(200)
    const feed = feedFor(db)
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected(rows, swaps))
    expect(feed.status()).toMatchObject({ lastError: null, swaps: swaps.length })
  })

  test('only counts the contract it was made for', async () => {
    const db = await freshDb()
    const mine = history(4, 8, 30, 5, 10, NOW - 6 * 86_400)
    const theirs = history(5, 8, 30, 5, 10, NOW - 6 * 86_400).rows.map((r) => ({ ...r, contract: OTHER_CONTRACT, block: r.block + 100_000 }))
    await save(db, [...mine.rows, ...theirs], mine.swaps)
    const feed = feedFor(db)
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected(mine.rows, mine.swaps))
  })

  test('later refreshes add only what is new, and count a re-read row once', async () => {
    const db = await freshDb()
    const first = history(6, 15, 80, 10, 30, NOW - 10 * 86_400)
    await save(db, first.rows, first.swaps)
    const feed = feedFor(db)
    await feed.refresh(30)
    const more = history(7, 15, 40, 8, 20, NOW - 2 * 86_400)
    await save(db, more.rows, more.swaps)
    await feed.refresh(30)
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected([...first.rows, ...more.rows], [...first.swaps, ...more.swaps]))
  })

  test('a row that shows up a little late, inside the overlap, is counted once', async () => {
    const db = await freshDb()
    const base = history(8, 10, 50, 5, 20, NOW - 3 * 86_400)
    await save(db, base.rows, base.swaps)
    const feed = feedFor(db, { overlapSec: 3_600 })
    await feed.refresh(30)
    const lastTime = Math.max(...base.rows.map((r) => r.e.blockTime), ...base.swaps.map((s) => s.blockTime))
    // The indexer found these after the rows around them: an order closing, and a swap, 5 minutes behind the newest row.
    const late: Row[] = [{ e: { name: 'DcaCreated', owner: addr(77), itemId: 'late', blockTime: lastTime - 300, txHash: '0xlate1', args: {} }, block: 900_000, log: 0, contract: CONTRACT }]
    const lateSwap: SwapLite[] = [{ owner: addr(78), txHash: '0xslate', sellToken: USDC, sellAmount: '3000000', buyToken: TOKEN, buyAmount: '2', blockTime: lastTime - 200 }]
    await save(db, late, lateSwap)
    await feed.refresh(30)
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected([...base.rows, ...late], [...base.swaps, ...lateSwap]))
  })

  test('each kind of row is read from its own newest time, so a late swap is found even when events are much newer', async () => {
    const db = await freshDb()
    const swaps = history(15, 6, 0, 0, 12, NOW - 20 * 86_400).swaps
    const events = history(16, 6, 30, 4, 0, NOW - 2 * 86_400)
    await save(db, events.rows, swaps)
    const feed = feedFor(db, { overlapSec: 600 })
    await feed.refresh(30)
    const newestSwap = Math.max(...swaps.map((s) => s.blockTime))
    const late: SwapLite = { owner: addr(41), txHash: '0xslate2', sellToken: USDC, sellAmount: '4000000', buyToken: TOKEN, buyAmount: '3', blockTime: newestSwap - 100 }
    await save(db, [], [late])
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected(events.rows, [...swaps, late]))
  })

  test('a row older than the overlap waits for the full rebuild, which runs beside the old numbers', async () => {
    const db = await freshDb()
    const base = history(9, 10, 40, 5, 10, NOW - 3 * 86_400)
    await save(db, base.rows, base.swaps)
    const clock = { t: 1_000_000 }
    const feed = feedFor(db, { overlapSec: 600, rebuildMs: 3_600_000, now: () => clock.t })
    await feed.refresh(30)
    const old: Row = { e: { name: 'DcaCreated', owner: addr(55), itemId: 'old', blockTime: NOW - 3 * 86_400 + 5, txHash: '0xold', args: {} }, block: 800_000, log: 0, contract: CONTRACT }
    await save(db, [old], [])
    const before = feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })
    clock.t += 60_000
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(before)
    // An hour later the whole history is read again; the caller is not held up and the old numbers answer until it is done.
    clock.t += 3_600_000
    await feed.refresh(30)
    await feed.settled()
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected([...base.rows, old], base.swaps))
    expect(feed.status().builtAt).toBe(clock.t)
  })

  test('a different swap fee rate reads the history again, so the estimate uses the new rate', async () => {
    const db = await freshDb()
    const h = history(10, 8, 20, 3, 25, NOW - 4 * 86_400)
    await save(db, h.rows, h.swaps)
    const feed = feedFor(db)
    await feed.refresh(30)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 }).fees.swapFeeEstimateUnits).toBe(expected(h.rows, h.swaps, 30).fees.swapFeeEstimateUnits)
    await feed.refresh(100)
    const s = feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })
    expect(s).toEqual(expected(h.rows, h.swaps, 100))
    expect(s.fees.swapFeeBps).toBe(100)
    await feed.refresh(null)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 }).fees.swapFeeBps).toBeNull()
  })

  test('readers that arrive together share one read', async () => {
    const db = await freshDb()
    const h = history(11, 6, 20, 3, 5, NOW - 2 * 86_400)
    await save(db, h.rows, h.swaps)
    let queries = 0
    const counting = ((s: TemplateStringsArray, ...v: unknown[]) => {
      queries += 1
      return (db as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown>)(s, ...v)
    }) as unknown as Db
    const feed = feedFor(counting, { page: 1000 })
    await Promise.all([feed.refresh(30), feed.refresh(30), feed.refresh(30)])
    // One page of events and one of swaps, not three of each.
    expect(queries).toBe(2)
    // Two refreshes closer together than the minimum gap read nothing at all.
    const gated = feedFor(counting, { page: 1000, minGapMs: 60_000 })
    queries = 0
    await gated.refresh(30)
    const after = queries
    await gated.refresh(30)
    expect(queries).toBe(after)
  })

  test('remembers only the rows of the overlap window, however long the history', async () => {
    const db = await freshDb()
    const h = history(12, 10, 300, 20, 100, NOW - 30 * 86_400, 3_000)
    await save(db, h.rows, h.swaps)
    const feed = feedFor(db, { page: 50, overlapSec: 7_200 })
    await feed.refresh(30)
    const s = feed.status()
    expect(s.events + s.swaps).toBeGreaterThan(500)
    expect(s.remembered).toBeLessThan(40)
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected(h.rows, h.swaps))
  })

  test('a failing read keeps the numbers it had and says why; a failing first read rejects', async () => {
    const db = await freshDb()
    const h = history(13, 6, 20, 3, 5, NOW - 2 * 86_400)
    await save(db, h.rows, h.swaps)
    let down = false
    const flaky = ((s: TemplateStringsArray, ...v: unknown[]) => (down ? Promise.reject(new Error('db down')) : (db as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown>)(s, ...v))) as unknown as Db
    const feed = feedFor(flaky)
    expect(() => feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toThrow()
    down = true
    await expect(feed.refresh(30)).rejects.toThrow('db down')
    down = false
    await feed.refresh(30)
    const good = feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })
    expect(good).toEqual(expected(h.rows, h.swaps))
    down = true
    await feed.refresh(30)
    expect(feed.status().lastError).toBe('db down')
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(good)
    down = false
    const more = history(14, 6, 10, 2, 3, NOW - 3_600)
    await save(db, more.rows, more.swaps)
    await feed.refresh(30)
    expect(feed.status().lastError).toBeNull()
    expect(feed.stats({ nowSec: NOW, days: 30, topUsers: 50 })).toEqual(expected([...h.rows, ...more.rows], [...h.swaps, ...more.swaps]))
  })

  test('an empty history gives empty numbers, and tokens come from what was traded', async () => {
    const db = await freshDb()
    const feed = feedFor(db)
    await feed.refresh(30)
    const s = feed.stats({ nowSec: NOW, days: 7, topUsers: 5 })
    expect(s.users.total).toBe(0)
    expect(s.days).toHaveLength(7)
    expect(feed.tokens()).toEqual({ swapSell: [], fee: [] })
    await save(db, [{ e: { name: 'PlatformFeePaid', owner: null, itemId: null, blockTime: NOW - 10, txHash: '0xf', args: { token: TOKEN2, amount: '5' } }, block: 5, log: 0, contract: CONTRACT }], [{ owner: addr(1), txHash: '0xs', sellToken: TOKEN, sellAmount: '1', buyToken: USDC, buyAmount: '1', blockTime: NOW - 5 }])
    await feed.refresh(30)
    expect(feed.tokens()).toEqual({ swapSell: [TOKEN], fee: [TOKEN2] })
  })
})
