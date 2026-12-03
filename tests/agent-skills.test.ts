import { describe, expect, test } from 'bun:test'
import { didYouMean, interpretChat, startsWithCommandWord, type ChatContext } from '../src/trading/agent/chat'
import { afterFor, chipsAfter } from '../src/trading/agent/chips'
import { readLookup, tr } from '../src/trading/agent/lang'
import { isReadOnly, parseCommand, type Intent } from '../src/trading/agent/parser'

const tokens = [
  { symbol: 'tBTC', name: 'Test Bitcoin' },
  { symbol: 'tETH', name: 'Test Ether' },
]
const ctx: ChatContext = { tokens, quote: 'USDC', connected: true, holdings: [], prices: { tBTC: 90000, tETH: 3000 }, freeQuote: 100, protectedSymbols: [], activeDca: 0 }
const syms = ['tBTC', 'tETH']

const ok = (t: string): Intent => {
  const r = parseCommand(t)
  if (!r.ok) throw new Error(`"${t}" failed: ${r.error}`)
  return r.intent
}

describe('new commands in the strict grammar', () => {
  test('one order, and why it waits', () => {
    expect(ok('order 12')).toEqual({ kind: 'order_info', id: 12 })
    expect(ok('order #12')).toEqual({ kind: 'order_info', id: 12 })
    expect(ok('details order 7')).toEqual({ kind: 'order_info', id: 7 })
    expect(ok('why order 12')).toEqual({ kind: 'why', id: 12 })
    expect(ok('why')).toEqual({ kind: 'why', id: undefined })
    // "order" alone still lists the orders, as before.
    expect(ok('order')).toEqual({ kind: 'orders' })
  })
  test('tokens, status, holdings and DCA plans', () => {
    expect(ok('tokens')).toEqual({ kind: 'tokens' })
    expect(ok('status')).toEqual({ kind: 'status' })
    expect(ok('holding tBTC')).toEqual({ kind: 'holding', token: 'tbtc' })
    expect(ok('holdings')).toEqual({ kind: 'balance' })
    expect(ok('dcas')).toEqual({ kind: 'dcas' })
    expect(ok('dca list')).toEqual({ kind: 'dcas' })
    expect(ok('dca')).toEqual({ kind: 'dcas' })
    expect(parseCommand('holding').ok).toBe(false)
  })
  test('estimate reads like a trade but is only a look-up', () => {
    expect(ok('estimate buy 100 USDC of tBTC')).toEqual({ kind: 'estimate', side: 'buy', token: 'tbtc', amount: { kind: 'usdc', value: '100' } })
    expect(ok('estimate sell 50% of tBTC')).toEqual({ kind: 'estimate', side: 'sell', token: 'tbtc', amount: { kind: 'percent', value: 50 } })
    expect(parseCommand('estimate buy 0.1 tBTC').ok).toBe(false)
    expect(isReadOnly(ok('estimate buy 5 usdc of tbtc'))).toBe(true)
  })
  test('cancel all is an action, never a look-up', () => {
    expect(ok('cancel all orders')).toEqual({ kind: 'cancel_all', scope: 'orders' })
    expect(ok('cancel all dca')).toEqual({ kind: 'cancel_all', scope: 'dca' })
    expect(ok('cancel all')).toEqual({ kind: 'cancel_all', scope: 'all' })
    expect(isReadOnly(ok('cancel all orders'))).toBe(false)
    // A numbered cancel keeps working.
    expect(ok('cancel order 3')).toEqual({ kind: 'cancel_order', id: 3 })
    for (const kind of ['order_info', 'why', 'tokens', 'status', 'holding', 'dcas', 'estimate']) {
      expect(isReadOnly({ kind } as Intent)).toBe(true)
    }
  })
  test('existing commands are unchanged', () => {
    expect(ok('buy 10 USDC of tBTC')).toEqual({ kind: 'swap', side: 'buy', token: 'tbtc', amount: { kind: 'usdc', value: '10' } })
    expect(ok('dca 1 USDC into tBTC daily for 7 days').kind).toBe('dca')
    expect(ok('pause dca 3')).toEqual({ kind: 'manage_dca', action: 'pause', id: 3 })
  })
})

describe('look-ups in plain words and other languages', () => {
  const look = (t: string) => readLookup(t, syms)
  test('why is my order waiting, with or without a number', () => {
    expect(look('why is my order 12 not executed')).toEqual({ kind: 'why', id: 12 })
    expect(look('mera order kyun nahi bhara')).toEqual({ kind: 'why', id: undefined })
    expect(look('amar order execute hoy ni')).toEqual({ kind: 'why', id: undefined })
    expect(look('আমার অর্ডার কেন হয়নি')).toEqual({ kind: 'why', id: undefined })
  })
  test('tokens, status, DCA plans, one order and a holding', () => {
    expect(look('which tokens can i trade')).toEqual({ kind: 'tokens' })
    expect(look('koto token ache')).toEqual({ kind: 'tokens' })
    expect(look('is everything working')).toEqual({ kind: 'status' })
    expect(look('my dca plans')).toEqual({ kind: 'dcas' })
    expect(look('show order 12')).toEqual({ kind: 'order_info', id: 12 })
    expect(look('what is the status of order 12')).toEqual({ kind: 'order_info', id: 12 })
    expect(look('how much tbtc do i have')).toEqual({ kind: 'holding', token: 'tbtc' })
  })
  test('an action word is never turned into a look-up', () => {
    expect(look('cancel order 12')).toBeNull()
    expect(look('buy 10 usdc of tbtc')).toBeNull()
    expect(look('sell all tbtc')).toBeNull()
  })
})

describe('conversation', () => {
  const text = (t: string) => {
    const r = interpretChat(t, ctx)
    return r.kind === 'reply' ? r.text : `(${r.kind})`
  }
  test('greetings and thanks come back in the same language', () => {
    expect(text('hello')).toContain('Tactora agent')
    expect(text('হ্যালো')).toContain('Tactora')
    expect(text('thanks!')).toContain('welcome')
    expect(text('ধন্যবাদ')).toBe(tr('bn', 'thanks'))
  })
  test('small talk gets a short, friendly, in-scope answer', () => {
    expect(text('tell me a joke')).toContain('numbers')
    expect(text('bye')).toContain('keeper')
    expect(text('ok cool')).toContain('help')
  })
  test('comparing two order types gives both explanations from fixed text', () => {
    const t = text('what is the difference between dca and limit order')
    expect(t).toContain('DCA:')
    expect(t).toContain('Limit order:')
    const u = text('stop loss vs take profit')
    expect(u).toContain('Stop-loss:')
    expect(u).toContain('Take-profit:')
    expect(text('DCA ar limit order er moddhe difference ki')).toContain('Limit order:')
  })
  test('common questions have fixed answers', () => {
    expect(text('can i lose more than i put in with a stop loss?')).toContain('never owe more')
    expect(text('is there a fee to cancel an order?')).toContain('not when you cancel')
    expect(text('what is a stop limit order?')).toContain('two prices')
    expect(text('how do i deposit money?')).toContain('no deposit')
    expect(text('which network should i use, testnet or mainnet?')).toContain('Arc Testnet')
  })
  test('a real order wording is still an order, not a question', () => {
    expect(interpretChat('can you buy 10 usdc of btc', ctx).kind).toBe('command')
    expect(interpretChat('asdf qwer zxcv', ctx).kind).toBe('none')
  })
})

describe('typos and the friendly fallback', () => {
  test('a typo one or two letters off is offered as a command that parses', () => {
    expect(didYouMean('balnce')).toBe('balance')
    expect(didYouMean('ordres')).toBe('orders')
    expect(didYouMean('prise tBTC')).toBe('price tBTC')
    expect(didYouMean('histroy page 2')).toBe('history page 2')
  })
  test('nothing is offered for a known word, a far word or a guess that would not parse', () => {
    expect(didYouMean('balance')).toBeNull()
    expect(didYouMean('hello there')).toBeNull()
    expect(didYouMean('banana split')).toBeNull()
    expect(didYouMean('pric')).toBeNull() // "price" would need a token
  })
  test('a typed command word keeps its own precise error', () => {
    expect(startsWithCommandWord('buy tBTC')).toBe(true)
    expect(startsWithCommandWord('Cancel')).toBe(true)
    expect(startsWithCommandWord('tell me a joke')).toBe(false)
  })
})

describe('buttons after the new answers', () => {
  test('every read-only answer is followed by buttons that are valid commands', () => {
    const intents = ['order 12', 'why', 'tokens', 'status', 'holding tBTC', 'dcas', 'estimate buy 5 usdc of tBTC'].map(ok)
    for (const i of intents) {
      const chips = chipsAfter(afterFor(i), 'en', { symbol: 'tBTC' })
      expect(chips.length).toBeGreaterThan(0)
      for (const c of chips) expect(parseCommand(c.command).ok).toBe(true)
    }
    for (const lang of ['en', 'bn', 'banglish', 'hi', 'hinglish'] as const) {
      for (const c of chipsAfter('error', lang)) expect(parseCommand(c.command).ok).toBe(true)
    }
  })
  test('an action has no follow-up kind', () => {
    expect(afterFor(ok('cancel all orders'))).toBe('idle')
  })
})
