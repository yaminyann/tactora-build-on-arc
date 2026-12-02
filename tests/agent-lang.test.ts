import { describe, expect, test } from 'bun:test'
import { detectLanguage, normalizeForRules, readLookup, tr, type Lang } from '../src/trading/agent/lang'
import { parseCommand, type Intent } from '../src/trading/agent/parser'
import { interpretChat, type ChatContext } from '../src/trading/agent/chat'
import { feeBreakdown } from '../src/trading/agent/fees'
import { activityTable, toMarkdownTable, type ActivityRowDto } from '../src/trading/activity'

const TOKENS = ['tBTC', 'tETH', 'tSOL']

describe('language detection', () => {
  test('script decides Bangla and Hindi', () => {
    expect(detectLanguage('আমার ব্যালেন্স দেখাও')).toBe('bn')
    expect(detectLanguage('मेरा बैलेंस दिखाओ')).toBe('hi')
  })
  test('Latin text is scored against the Bangla and Hindi word lists', () => {
    expect(detectLanguage('amar balance koto ache')).toBe('banglish')
    expect(detectLanguage('mera balance kitna hai')).toBe('hinglish')
    expect(detectLanguage('show my balance')).toBe('en')
    expect(detectLanguage('buy 10 usdc of tBTC')).toBe('en')
    expect(detectLanguage('')).toBe('en')
  })
})

describe('understanding other languages', () => {
  test('digits and buy, sell, dollar words become the words the rules know', () => {
    expect(normalizeForRules('১০ ডলার দিয়ে tBTC কিনব')).toBe('10 usdc দিয়ে tBTC buy')
    expect(normalizeForRules('tBTC becho')).toBe('tBTC becho')
    expect(normalizeForRules('tBTC bechna hai')).toContain('sell')
  })

  test('look-ups work in every supported language and only ever read', () => {
    const asks: [string, Intent['kind']][] = [
      ['show my balance', 'balance'],
      ['amar balance dekhao', 'balance'],
      ['আমার ব্যালেন্স দেখাও', 'balance'],
      ['मेरा बैलेंस दिखाओ', 'balance'],
      ['mera balance kitna hai', 'balance'],
      ['my orders', 'orders'],
      ['amar order gulo dekhao', 'orders'],
      ['trade history', 'history'],
      ['আমার লেনদেনের ইতিহাস', 'history'],
      ['इतिहास दिखाओ', 'history'],
      ['what did I pay in fees', 'fees'],
      ['fee koto lagche', 'fees'],
      ['ফি কত', 'fees'],
      ['कितनी फीस लगी', 'fees'],
    ]
    for (const [text, kind] of asks) expect(readLookup(text, TOKENS)?.kind, text).toBe(kind)
    expect(readLookup('history page 3', TOKENS)).toEqual({ kind: 'history', page: 3 })
    expect(readLookup('tBTC er dam koto', TOKENS)).toEqual({ kind: 'price', token: 'tBTC' })
    expect(readLookup('price of tSOL', TOKENS)).toEqual({ kind: 'price', token: 'tSOL' })
  })

  test('anything that is an action is never read as a look-up', () => {
    for (const text of ['buy 10 usdc of tBTC', 'cancel order 3', 'sell all tBTC and show balance', 'limit buy tBTC 5 usdc at 70000', '১০ ডলার দিয়ে tBTC কিনব']) {
      expect(readLookup(text, TOKENS), text).toBeNull()
    }
    expect(readLookup('what is the weather', TOKENS)).toBeNull()
    expect(readLookup('tell me a joke about bitcoin price', ['tBTC'])).toBeNull()
  })

  test('the plain-wording rules read a Bangla buy request into one strict command', () => {
    const ctx: ChatContext = { tokens: [{ symbol: 'tBTC', name: 'Test Bitcoin' }], quote: 'USDC', connected: true, holdings: [], prices: { tBTC: 70000 }, freeQuote: 100, protectedSymbols: [], activeDca: 0 }
    const r = interpretChat('১০ ডলার দিয়ে tBTC কিনব', ctx)
    expect(r.kind).toBe('command')
    if (r.kind === 'command') {
      expect(r.command).toBe('buy 10 USDC of tBTC')
      expect(parseCommand(r.command).ok).toBe(true)
    }
  })
})

describe('new read-only commands', () => {
  test('history and fees parse with an optional page', () => {
    expect(parseCommand('history')).toEqual({ ok: true, intent: { kind: 'history', page: 1 } })
    expect(parseCommand('history page 2')).toEqual({ ok: true, intent: { kind: 'history', page: 2 } })
    expect(parseCommand('fees 4')).toEqual({ ok: true, intent: { kind: 'fees', page: 4 } })
    expect(parseCommand('fees page 0')).toEqual({ ok: true, intent: { kind: 'fees', page: 1 } })
  })
})

describe('reply templates', () => {
  const langs: Lang[] = ['en', 'bn', 'banglish', 'hi', 'hinglish']
  test('every language answers, and slots are filled from the values given', () => {
    for (const l of langs) {
      expect(tr(l, 'pageOf', { page: 2, pages: 5, total: 93 })).toMatch(/2/)
      expect(tr(l, 'pageOf', { page: 2, pages: 5, total: 93 })).toContain('93')
      expect(tr(l, 'smallOrder', { pct: '1.10%', slip: '0.50%' })).toContain('1.10%')
      expect(tr(l, 'noPrice', { symbol: 'tBTC' })).toContain('tBTC')
    }
    expect(tr('hi', 'connectBalance')).not.toBe(tr('en', 'connectBalance'))
  })
  test('a slot that was not given stays visible instead of vanishing', () => {
    expect(tr('en', 'noPrice')).toContain('{symbol}')
  })
})

describe('fee breakdown for the confirmation card', () => {
  test('protocol fee is a percent of the order and the flat fee is capped at a tenth', () => {
    // 10 USDC order, 0.10% protocol fee, 0.01 USDC flat fee.
    const f = feeBreakdown({ value: 10_000_000n, platformBps: 10, keeperBps: 0, flat: 10_000n, slippageBps: 100, decimals: 6, symbol: 'USDC' })
    expect(f.protocol).toBe('0.01 USDC')
    expect(f.flat).toBe('0.01 USDC')
    expect(f.total).toBe('0.02 USDC')
    expect(f.totalBps).toBe(20)
    expect(f.small).toBe(false)
    // A 0.05 USDC order: the flat fee would be 20% of it, so it is capped at a tenth (0.005).
    const tiny = feeBreakdown({ value: 50_000n, platformBps: 10, keeperBps: 0, flat: 10_000n, slippageBps: 100, decimals: 6, symbol: 'USDC' })
    expect(tiny.flat).toBe('0.005 USDC')
  })
  test('small orders are flagged when the fees are about as big as the slippage limit', () => {
    // 1 USDC order: flat 0.01 = 1.00% plus 0.10% protocol = 1.10%, against a 1.00% slippage limit.
    const f = feeBreakdown({ value: 1_000_000n, platformBps: 10, keeperBps: 0, flat: 10_000n, slippageBps: 100, decimals: 6, symbol: 'USDC' })
    expect(f.totalBps).toBe(110)
    expect(f.small).toBe(true)
    expect(feeBreakdown({ value: 1_000_000n, platformBps: 10, keeperBps: 0, flat: 10_000n, slippageBps: 200, decimals: 6, symbol: 'USDC' }).small).toBe(false)
  })
  test('a zero-size order does not divide by zero', () => {
    expect(feeBreakdown({ value: 0n, platformBps: 10, keeperBps: 0, flat: 10_000n, slippageBps: 100, decimals: 6, symbol: 'USDC' }).totalBps).toBe(0)
  })
})

describe('activity table', () => {
  const usdc = { address: '0x3600000000000000000000000000000000000000', symbol: 'USDC', decimals: 6 }
  const tbtc = { address: '0x00000000000000000000000000000000000b7c01', symbol: 'tBTC', decimals: 8 }
  const row = (p: Partial<ActivityRowDto>): ActivityRowDto => ({ kind: 'order', type: 'Stop-loss', side: 'sell', time: 1_700_000_000, txHash: '0xabc', itemId: '1', base: tbtc.address, sellToken: null, buyToken: null, amountIn: '100000', net: '80000000', price18: '80000000000000000000000', protocolFee: '80000', flatFee: '10000', feeNote: null, gas: '120', ...p })

  test('trades table shows type, pair, amounts, price and total fees', () => {
    const t = activityTable([row({})], [tbtc], usdc, 'trades')
    expect(t.head).toEqual(['Date', 'Type', 'Pair', 'Amount', 'Received', 'Price', 'Fees'])
    expect(t.rows[0].slice(1)).toEqual(['Stop-loss sell', 'tBTC/USDC', '0.001 tBTC', '80 USDC', '80,000', '0.09 USDC'])
  })
  test('fees table splits protocol, flat and gas, and says so when the logs cannot', () => {
    const t = activityTable([row({}), row({ protocolFee: null, flatFee: null, feeNote: 'batched', gas: null }), row({ kind: 'swap', type: 'Market swap', side: 'buy', price18: null, protocolFee: null, flatFee: null, feeNote: 'in-price', amountIn: '5000000', net: '6000' })], [tbtc], usdc, 'fees')
    expect(t.rows[0].slice(3)).toEqual(['0.08 USDC', '0.01 USDC', '0.09 USDC', '0.00012 USDC'])
    expect(t.rows[1].slice(3)).toEqual(['-', '-', 'batched', '-'])
    expect(t.rows[2].slice(3)).toEqual(['-', '-', 'in price', '0.00012 USDC'])
  })
  test('a swap price is worked out from the two amounts', () => {
    // 5 USDC bought 0.00006 tBTC: 5 / 0.00006 = 83333.33
    const t = activityTable([row({ kind: 'swap', type: 'Market swap', side: 'buy', price18: null, amountIn: '5000000', net: '6000', protocolFee: null, flatFee: null, feeNote: 'in-price' })], [tbtc], usdc, 'trades')
    expect(t.rows[0][5]).toMatch(/^83,?333/)
  })
  test('markdown cells cannot break the table', () => {
    const md = toMarkdownTable({ head: ['A', 'B'], rows: [['x | y', 'line\nbreak']] })
    expect(md.split('\n')).toHaveLength(3)
    expect(md.split('\n')[2]).toBe('| x y | line break |')
  })
})
