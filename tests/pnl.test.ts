import { describe, expect, test } from 'bun:test'
import { computePnl } from '../server/pnl'
import type { ActivityRow } from '../server/activity'

const USDC = '0x3600000000000000000000000000000000000000'
const BTC = '0x00000000000000000000000000000000000b7c01'
const ETH = '0x00000000000000000000000000000000000e7401'
const DAY = 86_400
const T0 = 1_764_547_200 // 2025-12-01 00:00 UTC

const row = (p: Partial<ActivityRow>): ActivityRow => ({
  kind: 'order', type: 'Limit', side: 'buy', time: T0, txHash: '0x' + Math.random().toString(16).slice(2), itemId: '1', base: BTC, sellToken: null, buyToken: null,
  amountIn: '0', net: '0', price18: null, protocolFee: null, flatFee: null, feeNote: null, gas: null, ...p,
})

// 100 USDC buys 0.001 BTC (8 decimals: 100000 units). Then half is sold for 70 USDC after 0.07 of fees.
const buy = row({ time: T0, side: 'buy', amountIn: '100000000', net: '100000' })
const sellWin = row({ time: T0 + DAY, side: 'sell', amountIn: '50000', net: '69930000', protocolFee: '60000', flatFee: '10000' })

describe('profit and loss', () => {
  test('a buy then a profitable partial sell: average cost, realized PnL, win rate, volume', () => {
    const s = computePnl([sellWin, buy], USDC)
    // Half the coins cost 50 USDC; the sell paid 69.93 after fees: realized 19.93.
    expect(s.realized).toBe('19930000')
    expect(s.closedCount).toBe(1)
    expect(s.wins).toBe(1)
    expect(s.winRate).toBe(1)
    // Volume: the buy's 100 and the sell's 69.93 + 0.07 fees = 70.
    expect(s.volume).toBe('170000000')
    expect(s.positions).toEqual([{ base: BTC, qty: '50000', cost: '50000000', realized: '19930000', wins: 1, losses: 0 }])
    expect(s.tradeCount).toBe(2)
  })

  test('fees: protocol and flat from the events, gas from receipts, and rows the logs cannot split are counted', () => {
    const batched = row({ time: T0 + 2 * DAY, side: 'buy', amountIn: '10000000', net: '10000', feeNote: 'batched', gas: '4000' })
    const withGas = { ...sellWin, gas: '6000' }
    const s = computePnl([buy, withGas, batched], USDC)
    expect(s.fees).toEqual({ protocol: '60000', flat: '10000', gas: '10000', total: '80000' })
    expect(s.feeUnknownRows).toBe(2) // the plain buy has no fee events and the batched row says so
    expect(s.gasKnownRows).toBe(2)
  })

  test('a losing sell counts as a loss and lowers the win rate', () => {
    const loss = row({ time: T0 + 2 * DAY, side: 'sell', amountIn: '50000', net: '30000000', protocolFee: '0', flatFee: '10000' })
    const s = computePnl([buy, sellWin, loss], USDC)
    expect(s.closedCount).toBe(2)
    expect(s.wins).toBe(1)
    expect(s.winRate).toBe(0.5)
    expect(s.realized).toBe(String(19_930_000 - 20_000_000))
    expect(s.positions[0]).toMatchObject({ qty: '0', cost: '0', wins: 1, losses: 1 })
  })

  test('a sell of coins the log never bought is not guessed: volume yes, PnL and win rate no', () => {
    const s = computePnl([row({ side: 'sell', amountIn: '999999', net: '5000000', protocolFee: '0', flatFee: '0' })], USDC)
    expect(s.unmatchedSells).toBe(1)
    expect(s.closedCount).toBe(0)
    expect(s.winRate).toBeNull()
    expect(s.realized).toBe('0')
    expect(s.volume).toBe('5000000')
  })

  test('swaps and DCA buys are positions too; a swap is read from its two tokens', () => {
    const swapBuy = row({ kind: 'swap', type: 'Market swap', side: 'buy', base: ETH, sellToken: USDC, buyToken: ETH, amountIn: '20000000', net: '8000000000000000', feeNote: 'in-price' })
    const swapSell = row({ kind: 'swap', type: 'Market swap', side: 'sell', time: T0 + DAY, base: ETH, sellToken: ETH, buyToken: USDC, amountIn: '8000000000000000', net: '25000000', feeNote: 'in-price' })
    const dca = row({ kind: 'dca', type: 'DCA buy', side: 'buy', time: T0 + DAY, base: BTC, amountIn: '5000000', net: '6000' })
    const s = computePnl([swapBuy, swapSell, dca], USDC)
    expect(s.realized).toBe('5000000')
    expect(s.winRate).toBe(1)
    expect(s.positions.find((p) => p.base === BTC)).toMatchObject({ qty: '6000', cost: '5000000' })
    expect(s.positions.find((p) => p.base === ETH)).toMatchObject({ qty: '0', realized: '5000000' })
  })

  test('daily series: one row per UTC day, volume and realized per day, cumulative in order', () => {
    const s = computePnl([sellWin, buy], USDC)
    expect(s.daily.map((d) => d.day)).toEqual(['2025-12-01', '2025-12-02'])
    expect(s.daily[0]).toMatchObject({ volume: '100000000', realized: '0', cumulative: '0', trades: 1 })
    expect(s.daily[1]).toMatchObject({ volume: '70000000', realized: '19930000', cumulative: '19930000', trades: 1 })
  })

  test('an empty log gives zeros, not errors', () => {
    const s = computePnl([], USDC)
    expect(s).toMatchObject({ tradeCount: 0, winRate: null, realized: '0', volume: '0', daily: [], positions: [] })
  })

  test('damaged amounts count as zero instead of throwing', () => {
    expect(() => computePnl([row({ amountIn: 'abc', net: null })], USDC)).not.toThrow()
  })

  test('the truncated flag is passed through', () => {
    expect(computePnl([], USDC, true).truncated).toBe(true)
  })
})
