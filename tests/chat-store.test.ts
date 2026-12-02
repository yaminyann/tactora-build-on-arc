import { describe, expect, test } from 'bun:test'
import { SQL } from 'bun'
import { migrate } from '../server/indexer/db'
import { appendMessages, cursorOf, latestMessages, normalizeWallet, parseCursor, parseNewMessages, recentContext } from '../server/chat-store'

const A = '0x00000000000000000000000000000000000a11ce'
const B = '0x0000000000000000000000000000000000000b0b'

/** Set PG_TEST_URL=postgres://... to run these same tests on Postgres instead of in-memory SQLite. */
const PG = process.env.PG_TEST_URL

let shared: InstanceType<typeof SQL> | null = null

async function fresh() {
  const db = PG ? (shared ??= new SQL(PG)) : new SQL('sqlite://:memory:')
  await migrate(db, Boolean(PG))
  if (PG) await db`delete from chat_messages`
  return db
}

const msg = (i: number, role: 'user' | 'agent' = i % 2 ? 'agent' : 'user') => ({ id: `m-${String(i).padStart(6, '0')}`, role, content: `message ${i}`, metadata: { i } })

async function fill(db: Awaited<ReturnType<typeof fresh>>, wallet: string, n: number, from = 0) {
  let t = 1_700_000_000_000 + from * 1000
  const clock = () => t
  for (let i = from; i < from + n; i++) {
    await appendMessages(db, wallet, [msg(i)], clock)
    t += 1000
  }
}

describe('chat store', () => {
  test('the newest page comes first and is returned oldest first, with a cursor to the older ones', async () => {
    const db = await fresh()
    await fill(db, A, 75)
    const p1 = await latestMessages(db, A, 30)
    expect(p1.messages.map((m) => m.content)).toEqual(Array.from({ length: 30 }, (_, i) => `message ${45 + i}`))
    expect(p1.next).toBe(cursorOf(p1.messages[0]))
    const p2 = await latestMessages(db, A, 30, p1.next)
    expect(p2.messages[0].content).toBe('message 15')
    expect(p2.messages[29].content).toBe('message 44')
    const p3 = await latestMessages(db, A, 30, p2.next)
    expect(p3.messages.length).toBe(15)
    expect(p3.next).toBeNull()
  })

  test('messages in one request keep their order and every field survives', async () => {
    const db = await fresh()
    await appendMessages(db, A, [msg(1, 'user'), { ...msg(2, 'agent'), metadata: { kind: 'confirm', plan: { amount: '5' } } }], () => 1_700_000_000_000)
    const { messages } = await latestMessages(db, A)
    expect(messages.map((m) => m.role)).toEqual(['user', 'agent'])
    expect(messages[1].metadata).toEqual({ kind: 'confirm', plan: { amount: '5' } })
    expect(messages[1].createdAt).toBeGreaterThan(messages[0].createdAt)
  })

  test('the same id twice is stored once, so a retry cannot duplicate a message', async () => {
    const db = await fresh()
    await appendMessages(db, A, [msg(1)])
    await appendMessages(db, A, [msg(1)])
    expect((await latestMessages(db, A)).messages.length).toBe(1)
  })

  test('each wallet has its own thread and nobody can read another by id', async () => {
    const db = await fresh()
    await fill(db, A, 3)
    await fill(db, B, 2, 100)
    expect((await latestMessages(db, A)).messages.length).toBe(3)
    expect((await latestMessages(db, B)).messages.map((m) => m.content)).toEqual(['message 100', 'message 101'])
  })

  test('the address is matched case-insensitively and a bad address is refused', async () => {
    const db = await fresh()
    await appendMessages(db, A.toUpperCase().replace('0X', '0x'), [msg(1)])
    expect((await latestMessages(db, A)).messages.length).toBe(1)
    expect(normalizeWallet('nope')).toBeNull()
    await expect(latestMessages(db, 'nope')).rejects.toThrow()
  })

  test('the limit is clamped to the range 1 to 50 and the context helper returns the last few, oldest first', async () => {
    const db = await fresh()
    await fill(db, A, 60)
    expect((await latestMessages(db, A, 500)).messages.length).toBe(50)
    expect((await latestMessages(db, A, 0)).messages.length).toBe(30)
    const ctx = await recentContext(db, A, 12)
    expect(ctx.length).toBe(12)
    expect(ctx[0].content).toBe('message 48')
    expect(ctx[11].content).toBe('message 59')
  })

  test('messages with the same timestamp are paged without loss or repeat', async () => {
    const db = await fresh()
    for (let i = 0; i < 5; i++) await appendMessages(db, A, [msg(i)], () => 1_700_000_000_000)
    const seen: string[] = []
    let cur: string | null | undefined
    for (let i = 0; i < 4; i++) {
      const p = await latestMessages(db, A, 2, cur)
      seen.unshift(...p.messages.map((m) => m.id))
      cur = p.next
      if (!cur) break
    }
    expect(seen.sort()).toEqual(['m-000000', 'm-000001', 'm-000002', 'm-000003', 'm-000004'])
  })

  test('the query uses the (wallet, time) index', async () => {
    const db = await fresh()
    if (PG) {
      const rows = (await db`select indexdef from pg_indexes where indexname = 'chat_wallet_time'`) as { indexdef: string }[]
      expect(rows[0]?.indexdef).toMatch(/\(wallet_address, created_at DESC\)/)
      return
    }
    const plan = (await db`explain query plan select id from chat_messages where wallet_address = ${A} order by created_at desc, id desc limit 31`) as { detail: string }[]
    expect(plan.map((p) => p.detail).join(' ')).toContain('chat_wallet_time')
  })

  test('input checks', () => {
    expect(parseNewMessages({}).ok).toBe(false)
    expect(parseNewMessages({ messages: [] }).ok).toBe(false)
    expect(parseNewMessages({ messages: [{ role: 'admin', content: 'x' }] }).ok).toBe(false)
    expect(parseNewMessages({ messages: [{ role: 'user', content: '' }] }).ok).toBe(false)
    expect(parseNewMessages({ messages: [{ role: 'user', content: 'x'.repeat(8001) }] }).ok).toBe(false)
    expect(parseNewMessages({ messages: Array.from({ length: 21 }, () => ({ role: 'user', content: 'x' })) }).ok).toBe(false)
    expect(parseNewMessages({ messages: [{ role: 'user', content: 'x', metadata: [] }] }).ok).toBe(false)
    expect(parseNewMessages({ messages: [{ role: 'user', content: 'x', metadata: { big: 'y'.repeat(21_000) } }] }).ok).toBe(false)
    const ok = parseNewMessages({ messages: [{ role: 'agent', content: 'hello', id: 'abc-12345678' }] })
    expect(ok.ok && ok.messages[0].id).toBe('abc-12345678')
    const gen = parseNewMessages({ messages: [{ role: 'user', content: 'hi', id: 'bad id!' }] })
    expect(gen.ok && /^[0-9a-f-]{36}$/.test(gen.messages[0].id)).toBe(true)
    expect(parseCursor('nonsense')).toBeNull()
    expect(parseCursor('1700000000000:m-000001')).toEqual({ at: 1_700_000_000_000, id: 'm-000001' })
  })
})
