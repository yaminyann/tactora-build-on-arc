import { describe, expect, test } from 'bun:test'
import { contextOf, foldStatus, fromStored, newId, statusRow, toStored, type Msg, type StoredMessage } from '../src/trading/agent/messages'
import { chipsAfter } from '../src/trading/agent/chips'
import { parseCommand } from '../src/trading/agent/parser'

const confirm = (over: Partial<Extract<Msg, { kind: 'confirm' }>> = {}): Extract<Msg, { kind: 'confirm' }> => ({
  id: 'c'.repeat(32),
  role: 'agent',
  kind: 'confirm',
  intent: { kind: 'swap', side: 'buy', token: 'tBTC', amount: { kind: 'usdc', value: '10' } },
  command: 'buy 10 USDC of tBTC',
  plan: { scope: 'swap', title: 'Market buy tBTC', lines: [['Action', 'Market buy tBTC']], warnings: ['w'], valueUsdc: 10, builtAt: 5, fees: { protocol: '0.01 USDC', flat: '0 USDC', total: '0.01 USDC', keeperBps: 0, totalBps: 10, slippageBps: 100, small: false } },
  state: 'waiting',
  auto: false,
  lang: 'banglish',
  ...over,
})
const asStored = (m: Msg): StoredMessage => ({ ...toStored(m)!, createdAt: 1 })

describe('saving and reading messages', () => {
  test('ids fit the store check', () => {
    expect(newId()).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(newId()).not.toBe(newId())
  })

  test('a user message and a text message with a table round-trip', () => {
    const user: Msg = { id: 'u'.repeat(16), role: 'user', text: 'amar fee koto' }
    expect(fromStored(asStored(user))).toEqual(user)
    const t: Msg = { id: 't'.repeat(16), role: 'agent', kind: 'text', text: 'Your fees', table: { head: ['A', 'B'], rows: [['1', '2']], page: 2, pages: 3, total: 41, kind: 'fees' }, chips: [{ label: 'Balance dekhao', command: 'balance' }], note: 'n' }
    const back = fromStored(asStored(t))
    expect(back).toMatchObject({ kind: 'text', text: 'Your fees', table: { head: ['A', 'B'], rows: [['1', '2']], page: 2, pages: 3, total: 41, kind: 'fees' }, chips: [{ label: 'Balance dekhao', command: 'balance' }], note: 'n' })
  })

  test('the permission form is only for this visit and is never saved', () => {
    expect(toStored({ id: 'g'.repeat(16), role: 'agent', kind: 'grant', pending: null, open: true })).toBeNull()
  })

  test('a proposal read back is never waiting: it cannot be signed after a reload', () => {
    const live = confirm()
    const stored = toStored(live)!
    expect(stored.metadata).not.toHaveProperty('run')
    const back = fromStored({ ...stored, createdAt: 1 }) as Extract<Msg, { kind: 'confirm' }>
    expect(back.kind).toBe('confirm')
    expect(back.state).toBe('cancelled')
    expect(back.plan.fees?.total).toBe('0.01 USDC')
    expect(back.intent).toMatchObject({ kind: 'swap', side: 'buy', token: 'tbtc' })
  })

  test('the saved intent is re-read from the command, so a forged intent in the data is ignored', () => {
    const stored = toStored(confirm())!
    stored.metadata.intent = { kind: 'swap', side: 'sell', token: 'EVIL', amount: { kind: 'all' } }
    const back = fromStored({ ...stored, createdAt: 1 }) as Extract<Msg, { kind: 'confirm' }>
    expect(back.intent).toMatchObject({ kind: 'swap', side: 'buy', token: 'tbtc' })
  })

  test('a status note sets the outcome of its proposal and is not drawn on its own', () => {
    const done = confirm({ state: 'done', result: { summary: 'Bought tBTC.', hashes: [`0x${'a'.repeat(64)}`, 'javascript:alert(1)'] } })
    const rows = [asStored(confirm()), { ...statusRow(done), createdAt: 2 }] as StoredMessage[]
    const out = foldStatus(rows, () => 'old')
    expect(out).toHaveLength(1)
    const m = out[0] as Extract<Msg, { kind: 'confirm' }>
    expect(m.state).toBe('done')
    expect(m.result?.summary).toBe('Bought tBTC.')
    // Only real transaction hashes survive: they become links.
    expect(m.result?.hashes).toEqual([`0x${'a'.repeat(64)}`])
  })

  test('a proposal with no outcome shows as an earlier proposal in its own language', () => {
    const out = foldStatus([asStored(confirm())], (lang) => `old:${lang}`)
    expect((out[0] as Extract<Msg, { kind: 'confirm' }>).note).toBe('old:banglish')
  })

  test('a status note whose proposal is on an older page still shows as text', () => {
    const orphan = { ...statusRow(confirm({ state: 'failed', error: 'rejected' })), createdAt: 2 } as StoredMessage
    const out = foldStatus([orphan], () => 'old')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ kind: 'text' })
  })

  test('damaged or unexpected data becomes plain text and never throws', () => {
    for (const metadata of [{ kind: 'confirm', command: 5, plan: 'x' }, { kind: 'confirm', command: 'rm -rf', plan: { title: 'x' } }, { kind: 'text', table: { head: 5, rows: 'no' } }, { kind: 'mystery' }, {}]) {
      const m = fromStored({ id: 'd'.repeat(16), role: 'agent', content: 'hello', metadata: metadata as Record<string, unknown>, createdAt: 1 })
      expect(m.role).toBe('agent')
      expect(() => JSON.stringify(m)).not.toThrow()
    }
  })

  test('the context for the model is the last turns as plain text, proposals as one line', () => {
    const msgs: Msg[] = [
      { id: 'a'.repeat(16), role: 'user', text: 'buy tBTC' },
      confirm({ state: 'done' }),
      { id: 'b'.repeat(16), role: 'agent', kind: 'text', text: 'Anything else?', table: { head: ['x'], rows: [['secret table']], page: 1, pages: 1, total: 1, kind: 'history' } },
    ]
    const ctx = contextOf(msgs, 10)
    expect(ctx).toEqual([
      { role: 'user', content: 'buy tBTC' },
      { role: 'agent', content: 'Proposal: Market buy tBTC (done)' },
      { role: 'agent', content: 'Anything else?' },
    ])
    expect(contextOf(Array.from({ length: 30 }, (_, i) => ({ id: `${i}`.padStart(16, '0'), role: 'user' as const, text: `m${i}` })), 10)).toHaveLength(10)
  })
})

describe('suggestion chips', () => {
  test('two or three, in the language of the user, each a command the strict parser accepts', () => {
    for (const after of ['idle', 'balance', 'orders', 'history', 'fees', 'price', 'done', 'error', 'help'] as const) {
      for (const lang of ['en', 'bn', 'banglish', 'hi', 'hinglish'] as const) {
        const chips = chipsAfter(after, lang, { symbol: 'tBTC', page: 1, pages: 3 })
        expect(chips.length).toBeGreaterThanOrEqual(2)
        expect(chips.length).toBeLessThanOrEqual(3)
        for (const c of chips) expect(parseCommand(c.command).ok, `${after}/${lang}/${c.command}`).toBe(true)
      }
    }
    expect(chipsAfter('balance', 'bn')[0].label).not.toBe(chipsAfter('balance', 'en')[0].label)
  })
  test('history offers the next page only when there is one', () => {
    expect(chipsAfter('history', 'en', { page: 1, pages: 3 })[0].command).toBe('history page 2')
    expect(chipsAfter('history', 'en', { page: 3, pages: 3 }).map((c) => c.command)).not.toContain('history page 4')
  })
  test('nothing is suggested while a proposal waits for its answer', () => {
    expect(chipsAfter('proposal', 'en')).toEqual([])
  })
})
