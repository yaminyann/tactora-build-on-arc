import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chatStatsFor } from '../server/chat-store'
import { recordEvent, walletEventStats } from '../server/agent-events'
import { openDb } from '../server/indexer/db'
import { computeUserStats, pageUserList, type EventLite, type SwapLite, type UserStat } from '../server/platform-stats'
import { ADMIN_TABS, adminHash, parseAdminHash } from '../src/components/admin/route'

const USDC = '0x3600000000000000000000000000000000000000'
const A = '0x' + 'a'.repeat(40)
const B = '0x' + 'b'.repeat(40)
const C = '0x' + 'c'.repeat(40)

const user = (address: string, o: Partial<UserStat> = {}): UserStat => ({ address, orders: 0, filled: 0, dcaPlans: 0, dcaRuns: 0, swaps: 0, volumeUnits: '0', firstSeen: 1000, lastSeen: 1000, ...o })

describe('the user list', () => {
  const users = [user(A, { volumeUnits: '5000000', lastSeen: 100, firstSeen: 90, orders: 1 }), user(B, { volumeUnits: '9000000', lastSeen: 50, firstSeen: 80, swaps: 7 }), user(C, { volumeUnits: '1000000', lastSeen: 300, firstSeen: 300, dcaPlans: 4 })]
  const counts = { total: 3, active7d: 2, new7d: 1 }
  const order = (sort: string) => pageUserList(users, counts, { sort }).rows.map((u) => u.address[2])

  test('sorts by volume, recent activity, newest, orders and DCA, or swaps', () => {
    expect(order('volume')).toEqual(['b', 'a', 'c'])
    expect(order('recent')).toEqual(['c', 'a', 'b'])
    expect(order('newest')).toEqual(['c', 'a', 'b'])
    expect(order('orders')).toEqual(['c', 'a', 'b'])
    expect(order('swaps')).toEqual(['b', 'c', 'a'])
    expect(order('nonsense')).toEqual(['b', 'a', 'c'])
  })
  test('large volumes compare as numbers, not text', () => {
    const big = [user(A, { volumeUnits: '900' }), user(B, { volumeUnits: '10000000000000000000000' })]
    expect(pageUserList(big, counts, {}).rows[0].address).toBe(B)
  })
  test('search by part of an address, never "everyone" for a search with no valid characters', () => {
    expect(pageUserList(users, counts, { q: 'BBBB' }).rows.map((u) => u.address)).toEqual([B])
    expect(pageUserList(users, counts, { q: 'zzzz' }).total).toBe(0)
    expect(pageUserList(users, counts, { q: '   ' }).total).toBe(3)
  })
  test('pages are cut on the server and carry the counts', () => {
    const many = Array.from({ length: 45 }, (_, i) => user('0x' + i.toString(16).padStart(40, '0'), { volumeUnits: String(i) }))
    const p3 = pageUserList(many, { total: 45, active7d: 1, new7d: 2 }, { page: 3, limit: 20 })
    expect(p3).toMatchObject({ page: 3, pages: 3, total: 45, usersTotal: 45, active7d: 1, new7d: 2 })
    expect(p3.rows).toHaveLength(5)
    expect(pageUserList(many, counts, { page: 99, limit: 20 }).page).toBe(3)
    expect(pageUserList(many, counts, { limit: 9999 }).limit).toBe(100)
  })
})

describe('one wallet from the indexer rows', () => {
  const ev = (name: string, owner: string, t: number, args: Record<string, unknown> = {}, itemId: string | null = '1'): EventLite => ({ name, owner, itemId, blockTime: t, txHash: '0x' + t.toString(16).padStart(64, '0'), args })
  const events = [
    ev('OrderCreated', A, 1_800_000_000, { params: { side: 0, orderType: 0 } }),
    ev('OrderExecuted', A, 1_800_000_100, { amountIn: '5000000', keeperFee: '0' }),
    ev('OrderCreated', B, 1_800_000_050, { params: { side: 0, orderType: 1 } }, '2'),
    ev('DcaCreated', A, 1_800_000_200, {}, '7'),
    ev('DcaExecuted', A, 1_800_000_300, { amountIn: '2000000', keeperFee: '0' }, '7'),
  ]
  const swaps: SwapLite[] = [
    { owner: A, txHash: '0x' + '1'.repeat(64), sellToken: USDC, sellAmount: '3000000', buyToken: '0x' + 'e'.repeat(40), buyAmount: '1', blockTime: 1_800_000_400 },
    { owner: B, txHash: '0x' + '2'.repeat(64), sellToken: USDC, sellAmount: '9000000', buyToken: '0x' + 'e'.repeat(40), buyAmount: '1', blockTime: 1_800_000_410 },
  ]
  test("counts only that wallet's own events and swaps, in any letter case", () => {
    const r = computeUserStats(events, swaps, A.toUpperCase().replace('0X', '0x'), { usdc: USDC, nowSec: 1_800_000_500, days: 7 })
    expect(r.stats.orders).toMatchObject({ created: 1, filled: 1 })
    expect(r.stats.dca).toMatchObject({ plans: 1, runs: 1 })
    expect(r.stats.swaps.count).toBe(1)
    expect(r.stats.volumeUnits.total).toBe(String(5_000_000 + 2_000_000 + 3_000_000))
    expect(r.profile).toMatchObject({ address: A, orders: 1, filled: 1, dcaPlans: 1, dcaRuns: 1, swaps: 1, volumeUnits: '10000000', firstSeen: 1_800_000_000, lastSeen: 1_800_000_400 })
    expect(r.stats.recent[0].time).toBe(1_800_000_400)
  })
  test('a wallet with nothing indexed has no profile and zero totals', () => {
    const r = computeUserStats(events, swaps, C, { usdc: USDC, nowSec: 1_800_000_500, days: 7 })
    expect(r.profile).toBeNull()
    expect(r.stats.volumeUnits.total).toBe('0')
    expect(r.stats.recent).toEqual([])
  })
})

describe('agent use of one wallet: counts and times, never text', () => {
  test('chat messages, spoken messages and the model log for a wallet', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tactora-users-'))
    const db = await openDb(`sqlite://${path.join(dir, 'u.db').split(path.sep).join('/')}`)
    try {
      const now = Date.now()
      const row = async (id: string, wallet: string, at: number, meta: string) => db`insert into chat_messages (id, wallet_address, role, content, metadata_json, created_at) values (${id}, ${wallet}, 'user', 'secret words', ${meta}, ${at})`
      await row('1', A, now - 5000, '{}')
      await row('2', A, now - 4000, '{"voice":true}')
      await row('3', B, now - 3000, '{}')
      const s = await chatStatsFor(db, A)
      expect(s).toMatchObject({ messages: 2, voice: 1, firstAt: now - 5000, lastAt: now - 4000 })
      expect(JSON.stringify(s)).not.toContain('secret')
      expect(await chatStatsFor(db, C)).toMatchObject({ messages: 0, voice: 0, firstAt: null, lastAt: null })
      await expect(chatStatsFor(db, 'nope')).rejects.toThrow()

      recordEvent(db, { kind: 'chat', ok: true, wallet: A, ms: 1000, at: now - 2000 })
      recordEvent(db, { kind: 'chat', ok: false, wallet: A, ms: 3000, at: now - 1000 })
      recordEvent(db, { kind: 'voice', ok: true, wallet: A, ms: 500, at: now - 500 })
      recordEvent(db, { kind: 'chat', ok: true, wallet: B, ms: 100, at: now - 500 })
      await new Promise((r) => setTimeout(r, 300))
      const e = await walletEventStats(db, A, now - 3_600_000)
      expect(e).toMatchObject({ total: 3, failed: 1, byKind: { chat: 2, voice: 1 }, lastAt: now - 500, avgMs: 1500 })
      expect((await walletEventStats(db, C, 0)).total).toBe(0)
      await expect(walletEventStats(db, 'x', 0)).rejects.toThrow()
    } finally {
      await db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('admin addresses', () => {
  test('every screen has its own address and a bare admin address is the overview', () => {
    expect(parseAdminHash('#/admin')).toEqual({ tab: 'overview', arg: null })
    expect(parseAdminHash('#/admin/')).toEqual({ tab: 'overview', arg: null })
    for (const t of ADMIN_TABS) expect(parseAdminHash(adminHash(t)).tab).toBe(t)
    expect(adminHash('stats')).toBe('#/admin/stats')
  })
  test('a wallet address is kept only on the users screen, lower-cased', () => {
    expect(parseAdminHash(`#/admin/users/${A.toUpperCase().replace('0X', '0x')}`)).toEqual({ tab: 'users', arg: A })
    expect(adminHash('users', A)).toBe(`#/admin/users/${A}`)
    expect(parseAdminHash(`#/admin/stats/${A}`)).toEqual({ tab: 'stats', arg: null })
    expect(parseAdminHash('#/admin/users/not-a-wallet')).toEqual({ tab: 'users', arg: null })
  })
  test('the old Platform address opens Statistics, and an unknown screen opens the overview', () => {
    expect(parseAdminHash('#/admin/platform').tab).toBe('stats')
    expect(parseAdminHash('#/admin/whatever').tab).toBe('overview')
    expect(parseAdminHash('#/trade').tab).toBe('overview')
  })
})
