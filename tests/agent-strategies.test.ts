import { describe, expect, test } from 'bun:test'
import { WAD } from '../src/trading/math'
import { bracketLevels, breakevenPrice18, dipPrice, fmtSpan, ladderPrices, resolveLevel, splitEqual, twapFromEvery, twapFromSpan } from '../src/trading/agent/strategies'

const P = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n // a price of n, 1e18-scaled

describe('ladder', () => {
  test('evenly spaced from the first price to the last, both included', () => {
    const r = ladderPrices(P(88_000), P(91_000), 5)
    expect(r).toEqual([P(88_000), P(88_750), P(89_500), P(90_250), P(91_000)])
  })
  test('a descending ladder works too, and the last rung is exactly the end price', () => {
    const r = ladderPrices(P(100), P(90), 3)
    expect(r).toEqual([P(100), P(95), P(90)])
    const odd = ladderPrices(1n, 10n, 4) // 1, 4, 7, 10
    expect(odd).toEqual([1n, 4n, 7n, 10n])
    expect(ladderPrices(P(3), P(4), 7)[6]).toBe(P(4))
  })
  test('refuses a single rung or a price of zero', () => {
    expect(() => ladderPrices(P(1), P(2), 1)).toThrow()
    expect(() => ladderPrices(0n, P(2), 3)).toThrow()
    expect(() => ladderPrices(P(1), P(2), 2.5)).toThrow()
  })
})

describe('splitting an amount', () => {
  test('the parts add up to exactly the total', () => {
    for (const [total, n] of [[3_000_000_000n, 5], [10_000_001n, 3], [7n, 4], [1n, 1]] as [bigint, number][]) {
      const parts = splitEqual(total, n)
      expect(parts).toHaveLength(n)
      expect(parts.reduce((a, b) => a + b, 0n)).toBe(total)
      expect(Math.max(...parts.map(Number)) - Math.min(...parts.map(Number))).toBeLessThanOrEqual(1)
    }
  })
  test('the extra units go to the first parts', () => {
    expect(splitEqual(10n, 4)).toEqual([3n, 3n, 2n, 2n])
  })
})

describe('bracket', () => {
  test('percent levels are taken from the entry price', () => {
    const entry = P(3_000)
    expect(resolveLevel(entry, { pct: 12 })).toBe(P(3_360))
    expect(resolveLevel(entry, { pct: -3 })).toBe(P(2_910))
    expect(resolveLevel(entry, { abs: P(3_500) })).toBe(P(3_500))
    expect(dipPrice(P(3_000), 4)).toBe(P(2_880))
  })
  test('the entry, take-profit and stop-loss of "buy on a 4% dip, +12%, -3%"', () => {
    const b = bracketLevels(dipPrice(P(3_000), 4), { pct: 12 }, { pct: -3 })
    expect(b).toEqual({ entry: P(2_880), takeProfit: P(3_225.6), stopLoss: P(2_793.6) })
  })
  test('a take-profit below the entry, a stop-loss above it, or a stop at zero is refused', () => {
    expect('error' in bracketLevels(P(100), { pct: -1 }, { pct: -3 })).toBe(true)
    expect('error' in bracketLevels(P(100), { pct: 10 }, { pct: 3 })).toBe(true)
    expect('error' in bracketLevels(P(100), { abs: P(120) }, { abs: P(120) })).toBe(true)
    expect('error' in bracketLevels(P(100), { pct: 10 }, { pct: -100 })).toBe(true)
    expect('error' in bracketLevels(0n, { pct: 10 }, { pct: -3 })).toBe(true)
  })
})

describe('TWAP as DCA buys', () => {
  const min = 3_600
  test('over 2 hours with the 1 hour minimum: buys now, after 1 hour and after 2 hours', () => {
    expect(twapFromSpan(7_200, min, 520)).toEqual({ buys: 3, every: 3_600, span: 7_200 })
  })
  test('a wanted number of buys is spread across the span, never closer than the minimum', () => {
    expect(twapFromSpan(86_400, min, 520, 6)).toEqual({ buys: 6, every: 17_280, span: 86_400 })
    expect(twapFromSpan(7_200, min, 520, 10)).toEqual({ buys: 3, every: 3_600, span: 7_200 }) // cannot fit 10
  })
  test('a span shorter than the minimum interval is explained, not silently stretched', () => {
    const r = twapFromSpan(1_800, min, 520)
    expect('error' in r && r.error).toMatch(/at least 1 hour apart/)
    expect('error' in twapFromSpan(0, min, 520)).toBe(true)
    expect('error' in twapFromSpan(3_600, 3_600, 520, 1)).toBe(true) // that would be one buy
  })
  test('"10 buys every 4 hours"', () => {
    expect(twapFromEvery(10, 14_400, min, 520)).toEqual({ buys: 10, every: 14_400, span: 129_600 })
    expect('error' in twapFromEvery(10, 600, min, 520)).toBe(true)
    expect('error' in twapFromEvery(1, 14_400, min, 520)).toBe(true)
    expect('error' in twapFromEvery(600, 14_400, min, 520)).toBe(true)
  })
  test('time spans read naturally', () => {
    expect([fmtSpan(3_600), fmtSpan(14_400), fmtSpan(86_400), fmtSpan(172_800), fmtSpan(90), fmtSpan(1_800)]).toEqual(['1 hour', '4 hours', '1 day', '2 days', '90 seconds', '30 minutes'])
  })
})

describe('break-even', () => {
  test('the average price paid for what is still held', () => {
    // 0.5 BTC (8 decimals) that cost 30,000 USDC (6 decimals): 60,000 per coin
    expect(breakevenPrice18(50_000_000n, 30_000_000_000n, 8, 6)).toBe(60_000n * WAD)
    // 2 ETH (18 decimals) for 5,000 USDC: 2,500
    expect(breakevenPrice18(2n * 10n ** 18n, 5_000_000_000n, 18, 6)).toBe(2_500n * WAD)
  })
  test('nothing held, or no known cost, gives no figure', () => {
    expect(breakevenPrice18(0n, 100n, 8, 6)).toBeNull()
    expect(breakevenPrice18(100n, 0n, 8, 6)).toBeNull()
  })
})
