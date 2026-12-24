/** The fill rules the order forms explain. Figures follow ArcTradeOrders: fees in USDC, buys pay them from the spend. */
import { describe, expect, test } from 'bun:test'
import { afterSpendFees, contractMinimum, feeShareBps, fillGapBps, hasOwnPrice, sellPriceNeeded } from '../src/trading/fill'
import { OrderType } from '../src/trading/types'

const usdc = (n: number) => BigInt(Math.round(n * 1e6))
/** The mainnet launch settings: 0.10% protocol fee, 0.02 USDC flat keeper fee. */
const mainnet = { platformBps: 10, keeperBps: 0, flat: usdc(0.02) }

describe('fee share of an order', () => {
  test('a small order pays a much larger share', () => {
    expect(feeShareBps(usdc(1.2), mainnet)).toBe(177)
    expect(feeShareBps(usdc(5), mainnet)).toBe(50)
    expect(feeShareBps(usdc(100), mainnet)).toBe(12)
  })
  test('the flat fee is never more than a tenth of the order', () => {
    expect(feeShareBps(usdc(0.1), mainnet)).toBe(10 + 1000)
  })
  test('an empty order has no share', () => {
    expect(feeShareBps(0n, mainnet)).toBe(0)
  })
})

describe('what the market must do before a fill', () => {
  test('a sell has to make up every fee', () => {
    expect(fillGapBps(false, usdc(5), mainnet)).toBe(50)
  })
  test('a buy pays them from the spend, so only a percentage keeper fee moves the price', () => {
    expect(fillGapBps(true, usdc(5), mainnet)).toBe(0)
    expect(fillGapBps(true, usdc(5), { ...mainnet, keeperBps: 25 })).toBe(25)
  })
  test('the price a sell needs sits above its own price by the gap', () => {
    const price = 100n * 10n ** 18n
    expect(sellPriceNeeded(price, 0)).toBe(price)
    expect(sellPriceNeeded(price, 50)).toBe((price * 10_000n) / 9_950n)
    expect((sellPriceNeeded(price, 50) * 9_950n) / 10_000n).toBeLessThanOrEqual(price)
  })
})

describe('contract minimum', () => {
  const base = { buy: false, estimate: usdc(100), amountIn: 10n ** 18n, slippageBps: 50, fees: mainnet }
  test('limit, take-profit and stop-limit keep their own price, with no slippage off it', () => {
    for (const orderType of [OrderType.LIMIT, OrderType.TAKE_PROFIT, OrderType.STOP_LIMIT]) {
      expect(hasOwnPrice(orderType)).toBe(true)
      expect(contractMinimum({ ...base, orderType })).toBe(usdc(100))
    }
  })
  test('stop-loss, trailing and OCO are floored by the slippage limit', () => {
    for (const orderType of [OrderType.STOP_LOSS, OrderType.TRAILING_STOP, OrderType.OCO]) {
      expect(contractMinimum({ ...base, orderType })).toBe(usdc(99.5))
    }
  })
  test('a buy is scaled to the part that is swapped', () => {
    const amountIn = usdc(5)
    const bought = 1_000_000n
    // 0.005 USDC protocol fee and 0.02 USDC flat leave 4.975 of 5 to swap.
    expect(afterSpendFees(bought, amountIn, mainnet)).toBe((bought * usdc(4.975)) / amountIn)
    expect(contractMinimum({ ...base, buy: true, orderType: OrderType.LIMIT, estimate: bought, amountIn })).toBe(995_000n)
  })
})
