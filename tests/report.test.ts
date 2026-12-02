import { describe, expect, test } from 'bun:test'
import { buildAllocationReport, buildFeeReport, buildPnlReport, buildVolumeReport, money, type PnlDto, type ReportContext } from '../src/trading/report'
import { cleanReport, fromStored, toStored, type Msg } from '../src/trading/agent/messages'
import { isReadOnly, parseCommand } from '../src/trading/agent/parser'
import { readLookup } from '../src/trading/agent/lang'
import { chipsAfter } from '../src/trading/agent/chips'
import { TtlCache } from '../server/scale'

const BTC = '0x00000000000000000000000000000000000b7c01'
const ETH = '0x00000000000000000000000000000000000e7401'
const usdc = { address: '0x3600000000000000000000000000000000000000', symbol: 'USDC', decimals: 6 }
const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({
  lang: 'en',
  quote: usdc,
  tokens: [
    { address: BTC, symbol: 'tBTC', decimals: 8 },
    { address: ETH, symbol: 'tETH', decimals: 18 },
  ],
  prices: { [BTC]: 60_000n * 10n ** 18n },
  ...over,
})

const dto = (over: Partial<PnlDto> = {}): PnlDto => ({
  tradeCount: 4, closedCount: 2, wins: 1, winRate: 0.5, unmatchedSells: 0, volume: '200000000', realized: '10000000',
  fees: { protocol: '100000', flat: '20000', gas: '5000', total: '125000' }, feeUnknownRows: 0, gasKnownRows: 4,
  positions: [{ base: BTC, qty: '100000', cost: '50000000', realized: '10000000', wins: 1, losses: 1 }],
  daily: [
    { day: '2026-12-01', volume: '100000000', realized: '4000000', cumulative: '4000000', trades: 2 },
    { day: '2026-12-02', volume: '100000000', realized: '6000000', cumulative: '10000000', trades: 2 },
  ],
  truncated: false,
  ...over,
})

describe('money', () => {
  test('two decimals, a sign when asked, and four decimals under a cent so a small fee never reads as zero', () => {
    expect(money(1234.5)).toBe('1,234.50 USDC')
    expect(money(19.93, 'USDC', true)).toBe('+19.93 USDC')
    expect(money(-4, 'USDC', true)).toBe('-4.00 USDC')
    expect(money(0.0042)).toBe('0.0042 USDC')
    expect(money(0, 'USDC', true)).toBe('0.00 USDC')
  })
})

describe('profit and loss report', () => {
  test('adds unrealized from the oracle price: 0.001 tBTC at 60,000 is worth 60 USDC against a 50 USDC cost', () => {
    const r = buildPnlReport(dto(), ctx())!
    const byLabel = Object.fromEntries(r.kpis.map((k) => [k.label, k]))
    expect(byLabel['Realized'].value).toBe('+10.00 USDC')
    expect(byLabel['Unrealized'].value).toBe('+10.00 USDC')
    expect(byLabel['Total PnL']).toMatchObject({ value: '+20.00 USDC', tone: 'up' })
    expect(byLabel['Win rate']).toMatchObject({ value: '50%', hint: '1 / 2' })
    expect(byLabel['Volume'].value).toBe('200.00 USDC')
    expect(byLabel['Net fees'].value).toBe('0.13 USDC')
    expect(r.charts[0]).toMatchObject({ kind: 'line', points: [{ x: '2026-12-01', y: 4 }, { x: '2026-12-02', y: 10 }] })
    expect(r.lists[0].items[0]).toMatchObject({ name: 'tBTC', display: '+10.00 USDC', tone: 'up', share: 1 })
  })
  test('a coin with no price is left out of Unrealized and said so, never valued at zero silently', () => {
    const r = buildPnlReport(dto(), ctx({ prices: {} }))!
    expect(r.kpis.find((k) => k.label === 'Unrealized')!.value).toBe('0.00 USDC')
    expect(r.notes.join(' ')).toContain('1 token(s) have no price feed')
  })
  test('losses are red and notes explain what the log could not cover', () => {
    const r = buildPnlReport(dto({ realized: '-3000000', unmatchedSells: 2, feeUnknownRows: 3, truncated: true, positions: [{ base: ETH, qty: '0', cost: '0', realized: '-3000000', wins: 0, losses: 1 }] }), ctx())!
    expect(r.kpis.find((k) => k.label === 'Realized')).toMatchObject({ value: '-3.00 USDC', tone: 'down' })
    expect(r.lists[0].items[0].tone).toBe('down')
    expect(r.notes).toHaveLength(3)
  })
  test('no trades, no report; no closed sells, win rate is n/a not 0%', () => {
    expect(buildPnlReport(dto({ tradeCount: 0 }), ctx())).toBeNull()
    expect(buildPnlReport(dto({ winRate: null, closedCount: 0, wins: 0 }), ctx())!.kpis.find((k) => k.label === 'Win rate')!.value).toBe('n/a')
  })
  test('the report speaks in the language asked', () => {
    expect(buildPnlReport(dto(), ctx({ lang: 'bn' }))!.kpis[0].label).toBe('মোট লাভ-ক্ষতি')
    expect(buildPnlReport(dto(), ctx({ lang: 'banglish' }))!.spoken).toContain('jetar har')
  })
})

describe('volume, fee and allocation reports', () => {
  test('volume has a bar per day and the totals', () => {
    const r = buildVolumeReport(dto(), ctx())!
    expect(r.charts[0]).toMatchObject({ kind: 'bars' })
    expect(r.charts[0].points.map((p) => p.y)).toEqual([100, 100])
    expect(r.kpis.find((k) => k.label === 'Trades')!.value).toBe('4')
  })
  test('the fee bar splits protocol, flat and gas', () => {
    const r = buildFeeReport(dto(), ctx())!
    expect(r.stacks[0].parts.map((p) => [p.name, p.display])).toEqual([['Protocol fee', '0.10 USDC'], ['Flat keeper fee', '0.02 USDC'], ['Gas', '0.0050 USDC']])
  })
  test('allocation sorts by value, shares add up to 100%, unpriced tokens are named in a note', () => {
    const r = buildAllocationReport([{ name: 'tETH', value: 25 }, { name: 'tBTC', value: 75 }, { name: 'tDOGE', value: null }], ctx())!
    expect(r.lists[0].items.map((i) => [i.name, Math.round(i.share * 100)])).toEqual([['tBTC', 75], ['tETH', 25]])
    expect(r.kpis.find((k) => k.label === 'Largest')!.value).toBe('tBTC 75%')
    expect(r.notes).toHaveLength(1)
    expect(buildAllocationReport([{ name: 'x', value: null }], ctx())).toBeNull()
  })
})

describe('saved reports', () => {
  test('a report survives being saved and read back', () => {
    const report = buildPnlReport(dto(), ctx())!
    const m: Msg = { id: 'r'.repeat(16), role: 'agent', kind: 'text', text: report.title, report }
    const row = toStored(m)!
    expect(JSON.stringify(row.metadata).length).toBeLessThan(20_000)
    const back = fromStored({ ...row, createdAt: 1 }) as Extract<Msg, { kind: 'text' }>
    expect(back.report).toEqual(report)
  })
  test('damaged or hostile report data is dropped, never drawn', () => {
    expect(cleanReport(null)).toBeUndefined()
    expect(cleanReport({ kind: 'pnl', title: 'x' })).toBeUndefined()
    expect(cleanReport({ kind: 'nope', title: 'x', kpis: [{ label: 'a', value: 'b' }] })).toBeUndefined()
    const r = cleanReport({ kind: 'pnl', title: 'x', kpis: [{ label: 'a', value: 'b' }, { label: 5 }, null], charts: [{ kind: 'line', title: 't', unit: 'u', points: [{ x: 'a', y: Number.NaN }, { x: 'b', y: 2 }] }, { kind: 'pie', title: 't', unit: 'u', points: [] }], lists: [{ title: 'l', items: [{ name: 'n', display: 'd', value: 1, share: 9 }] }] })!
    expect(r.kpis).toHaveLength(1)
    expect(r.charts).toHaveLength(1)
    expect(r.charts[0].points).toEqual([{ x: 'b', y: 2 }])
    expect(r.lists[0].items[0].share).toBe(1)
  })
})

describe('analytics commands', () => {
  test('pnl, volume and allocation are read-only commands', () => {
    for (const c of ['pnl', 'profit', 'volume', 'allocation']) {
      const p = parseCommand(c)
      expect(p.ok).toBe(true)
      if (p.ok) expect(isReadOnly(p.intent)).toBe(true)
    }
    const buy = parseCommand('buy 10 USDC of tBTC')
    expect(buy.ok && isReadOnly(buy.intent)).toBe(false)
  })
  test('they are understood in every supported language', () => {
    const tokens = ['tBTC']
    for (const text of ['what is my profit and loss', 'amar labh khoti dekhao', 'আমার লাভ ক্ষতি দেখাও', 'मेरा मुनाफा दिखाओ', 'mera munafa dikhao']) expect(readLookup(text, tokens)?.kind, text).toBe('pnl')
    expect(readLookup('trading volume', tokens)?.kind).toBe('volume')
    expect(readLookup('show my allocation', tokens)?.kind).toBe('allocation')
  })
  test('an action that mentions profit is still an action, not a look-up', () => {
    expect(readLookup('take profit 0.001 tBTC at 100000', ['tBTC'])).toBeNull()
  })
  test('chips after a report offer the next useful report, in the same language', () => {
    expect(chipsAfter('pnl', 'en').map((c) => c.command)).toEqual(['volume', 'fees', 'history'])
    expect(chipsAfter('volume', 'hi')[0].command).toBe('pnl')
    for (const c of chipsAfter('allocation', 'bn')) expect(parseCommand(c.command).ok).toBe(true)
  })
})

describe('shared cache', () => {
  test('a hundred simultaneous requests for the same key cost one load', async () => {
    const cache = new TtlCache<{ n: number }>(5_000)
    let loads = 0
    const loader = async () => {
      loads += 1
      await new Promise((r) => setTimeout(r, 30))
      return { n: loads }
    }
    const all = await Promise.all(Array.from({ length: 100 }, () => cache.get('pnl:1:0xabc', loader)))
    expect(loads).toBe(1)
    expect(new Set(all.map((a) => a.n)).size).toBe(1)
    // Still cached a moment later, and a different wallet is its own entry.
    await cache.get('pnl:1:0xabc', loader)
    await cache.get('pnl:1:0xdef', loader)
    expect(loads).toBe(2)
  })
  test('after the lifetime ends it loads again', async () => {
    const cache = new TtlCache<number>(10)
    let loads = 0
    await cache.get('k', async () => ++loads)
    await new Promise((r) => setTimeout(r, 25))
    await cache.get('k', async () => ++loads)
    expect(loads).toBe(2)
  })
})
