import { describe, expect, test } from 'bun:test'
import { SharedBudget, type BudgetKv } from '../server/shared-budget'

/** Redis stand-in with the rules of the real scripts: a counter stops at its limit, and a count given back never goes below zero. */
interface FakeKv extends BudgetKv {
  counts: Map<string, number>
  down: boolean
  /** Make the n-th countUp call (1-based) answer "cannot say", to test a half-finished reservation. */
  failCall: number
  calls: number
}
function fakeKv(): FakeKv {
  const counts = new Map<string, number>()
  const state: FakeKv = {
    counts,
    down: false,
    failCall: 0,
    calls: 0,
    countUp: async (key: string, limit: number, windowMs: number) => {
      state.calls += 1
      if (state.down || state.calls === state.failCall) return null
      const used = counts.get(key) ?? 0
      if (used >= limit) return { ok: false, used, ttlMs: windowMs }
      counts.set(key, used + 1)
      return { ok: true, used: used + 1, ttlMs: windowMs }
    },
    countDown: async (key: string) => {
      if (state.down) return
      counts.set(key, Math.max(0, (counts.get(key) ?? 0) - 1))
    },
    countOf: async (key: string) => (state.down ? null : (counts.get(key) ?? 0)),
  }
  return state
}

const DAY1 = Date.UTC(2026, 11, 19, 10)
const make = (kv: BudgetKv, now: () => number = () => DAY1, limit = 20) => new SharedBudget('chat', limit, { wallet: 0.1, anon: 0.25 }, kv, now)

describe('the daily budget shared by every replica (M2-5)', () => {
  test('three replicas draw on one day: the total, a wallet and the sign-in-less callers are counted together', async () => {
    const kv = fakeKv()
    const [a, b, c] = [make(kv), make(kv), make(kv)]
    // Callers with no sign-in: 5 together, however many replicas they reach.
    const anon = [await a.reserve(), await b.reserve(), await c.reserve(), await a.reserve(), await b.reserve(), await c.reserve()]
    expect(anon).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'anon'])
    // One wallet: 2 together, whichever replica it reaches. The address letter case does not matter.
    expect([await a.reserve('0xAA'), await b.reserve('0xaa'), await c.reserve('0xAa')]).toEqual(['ok', 'ok', 'wallet'])
    expect(await c.reserve('0xbb')).toBe('ok')
  })

  test('the whole day ends at the limit across replicas, and a refused call is not counted', async () => {
    const kv = fakeKv()
    const [a, b] = [make(kv, () => DAY1, 4), make(kv, () => DAY1, 4)]
    const got = [await a.reserve('0x1'), await b.reserve('0x2'), await a.reserve('0x3'), await b.reserve('0x4'), await a.reserve('0x5'), await b.reserve()]
    expect(got).toEqual(['ok', 'ok', 'ok', 'ok', 'full', 'full'])
    expect(kv.counts.get('tactora:budget:chat:2026-12-19')).toBe(4)
    expect(a.remaining).toBe(0)
  })

  test('a call turned away at its wallet or anonymous share never touches the day, and one turned away by the day gives its share back', async () => {
    const kv = fakeKv()
    const a = make(kv)
    await a.reserve('0x1')
    await a.reserve('0x1')
    expect(await a.reserve('0x1')).toBe('wallet')
    expect(kv.counts.get('tactora:budget:chat:2026-12-19')).toBe(2)
    expect(a.remaining).toBe(18)
    const small = make(kv, () => DAY1, 1)
    expect(await small.reserve('0x2')).toBe('full')
    expect(kv.counts.get('tactora:budget:chat:2026-12-19:w:0x2')).toBe(0)
  })

  test('a new UTC day starts every count again', async () => {
    const kv = fakeKv()
    let now = DAY1
    const a = make(kv, () => now)
    expect([await a.reserve('0x1'), await a.reserve('0x1'), await a.reserve('0x1')]).toEqual(['ok', 'ok', 'wallet'])
    now = Date.UTC(2026, 11, 20, 0, 1)
    expect(await a.reserve('0x1')).toBe('ok')
    expect(a.remaining).toBe(19)
  })

  test('the counters get a lifetime that covers the rest of the day', async () => {
    const seen: number[] = []
    const kv = fakeKv()
    const spy: BudgetKv = { ...kv, countUp: (k, l, w) => (seen.push(w), kv.countUp(k, l, w)) }
    await make(spy).reserve('0x1')
    // 10:00 UTC to midnight is 14 hours, plus the extra hour.
    expect(seen).toEqual([15 * 3_600_000, 15 * 3_600_000])
  })

  test('with Redis down a replica counts its own calls, and goes back to Redis when it answers', async () => {
    const kv = fakeKv()
    const a = make(kv)
    kv.down = true
    const own = [await a.reserve(), await a.reserve(), await a.reserve(), await a.reserve(), await a.reserve(), await a.reserve()]
    expect(own).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'anon'])
    kv.down = false
    expect(await a.reserve()).toBe('ok')
    expect(kv.counts.get('tactora:budget:chat:2026-12-19:anon')).toBe(1)
  })

  test('a reservation that Redis half answered leaves no count behind', async () => {
    const kv = fakeKv()
    const a = make(kv)
    kv.failCall = 2 // the wallet's share is counted, then the day's total cannot be reached
    expect(await a.reserve('0x1')).toBe('ok') // counted by this process instead
    expect(kv.counts.get('tactora:budget:chat:2026-12-19:w:0x1')).toBe(0)
  })

  test('refresh reads the day count, so a quiet replica shows the real number', async () => {
    const kv = fakeKv()
    const [a, b] = [make(kv), make(kv)]
    for (let i = 0; i < 6; i++) await a.reserve(`0x${i}`)
    expect(b.remaining).toBe(20)
    await b.refresh()
    expect(b.remaining).toBe(14)
    kv.down = true
    await b.refresh()
    expect(b.remaining).toBe(14)
  })
})
