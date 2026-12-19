import { describe, expect, test } from 'bun:test'
import { dcaNotDue, farFromTrigger, skippableType, type OrderMeta } from '../server/keeper-prefilter'

// Which open orders and plans the keeper may leave unread in a tick (M2-3). The rules mirror ArcTradeOrders._triggered; the
// contract's own checkOrder still decides every execution.

const WAD = 10n ** 18n
const NOW = 1_800_000_000
const LIMIT = 0
const STOP_LOSS = 1
const TAKE_PROFIT = 2
const STOP_LIMIT = 3
const TRAILING = 4
const OCO = 5
const BUY = 0
const SELL = 1
const meta = (over: Partial<OrderMeta>): OrderMeta => ({ orderType: LIMIT, side: SELL, expiry: NOW + 86_400, triggerPrice: 100n * WAD, limitPrice: 0n, base: '0xb', ...over })
const far = (m: OrderMeta, price: bigint, band = 50, now = NOW) => farFromTrigger(m, price, band, now)

describe('farFromTrigger', () => {
  test('a sell limit and a take profit fire at or over their price: far only when the price is under it by more than the margin', () => {
    for (const orderType of [LIMIT, TAKE_PROFIT]) {
      const m = meta({ orderType, side: SELL, triggerPrice: 100n * WAD })
      expect(far(m, 90n * WAD)).toBe(true)
      expect(far(m, 99n * WAD)).toBe(true)
      // 0.5% under is the edge: 99.5 is not far, anything lower is.
      expect(far(m, 995n * 10n ** 17n)).toBe(false)
      expect(far(m, 994n * 10n ** 17n)).toBe(true)
      expect(far(m, 100n * WAD)).toBe(false)
      expect(far(m, 120n * WAD)).toBe(false)
    }
  })

  test('a buy limit fires at or under its price: far only when the price is over it by more than the margin', () => {
    const m = meta({ orderType: LIMIT, side: BUY, triggerPrice: 100n * WAD })
    expect(far(m, 110n * WAD)).toBe(true)
    expect(far(m, 1006n * 10n ** 17n)).toBe(true)
    expect(far(m, 1005n * 10n ** 17n)).toBe(false)
    expect(far(m, 100n * WAD)).toBe(false)
    expect(far(m, 80n * WAD)).toBe(false)
  })

  test('a stop loss fires at or under its price: far only when the price is over it by more than the margin', () => {
    const m = meta({ orderType: STOP_LOSS, triggerPrice: 100n * WAD })
    expect(far(m, 130n * WAD)).toBe(true)
    expect(far(m, 1005n * 10n ** 17n)).toBe(false)
    expect(far(m, 100n * WAD)).toBe(false)
    expect(far(m, 70n * WAD)).toBe(false)
  })

  test('one-cancels-other is far only between its stop and its target, each with the margin', () => {
    const m = meta({ orderType: OCO, triggerPrice: 100n * WAD, limitPrice: 200n * WAD })
    expect(far(m, 150n * WAD)).toBe(true)
    expect(far(m, 101n * WAD)).toBe(true)
    expect(far(m, 198n * WAD)).toBe(true)
    expect(far(m, 199n * WAD)).toBe(false)
    expect(far(m, 100n * WAD)).toBe(false)
    expect(far(m, 90n * WAD)).toBe(false)
    expect(far(m, 200n * WAD)).toBe(false)
    expect(far(m, 250n * WAD)).toBe(false)
    // An OCO whose target is 0 is "over the target" at any price.
    expect(far(meta({ orderType: OCO, triggerPrice: 100n * WAD, limitPrice: 0n }), 150n * WAD)).toBe(false)
  })

  test('a stop-limit, a trailing stop and a type this build does not know are never far', () => {
    for (const orderType of [STOP_LIMIT, TRAILING, 6, 99]) {
      expect(far(meta({ orderType, triggerPrice: 1n }), 1_000_000n * WAD)).toBe(false)
      expect(far(meta({ orderType, triggerPrice: 10n ** 30n }), 1n)).toBe(false)
    }
  })

  test('an order at or past its expiry is never far, so expireOrder is sent', () => {
    const m = meta({ orderType: TAKE_PROFIT, triggerPrice: 100n * WAD, expiry: NOW + 100 })
    expect(far(m, 10n * WAD, 50, NOW + 99)).toBe(true)
    expect(far(m, 10n * WAD, 50, NOW + 100)).toBe(false)
    expect(far(m, 10n * WAD, 50, NOW + 5000)).toBe(false)
  })

  test('a price of zero, or a missing one, rules nothing out', () => {
    expect(far(meta({ orderType: TAKE_PROFIT }), 0n)).toBe(false)
    expect(far(meta({ orderType: TAKE_PROFIT }), -1n)).toBe(false)
  })

  test('the margin is the setting: wider keeps more orders in, and 0 rules out everything not yet at its trigger', () => {
    const m = meta({ orderType: TAKE_PROFIT, triggerPrice: 100n * WAD })
    expect(far(m, 95n * WAD, 0)).toBe(true)
    expect(far(m, 95n * WAD, 100)).toBe(true)
    expect(far(m, 95n * WAD, 600)).toBe(false)
    expect(far(m, 100n * WAD, 0)).toBe(false)
  })

  test('which types the price is read for', () => {
    expect([LIMIT, STOP_LOSS, TAKE_PROFIT, OCO].every(skippableType)).toBe(true)
    expect([STOP_LIMIT, TRAILING, 6].some(skippableType)).toBe(false)
  })
})

describe('dcaNotDue', () => {
  test('a plan whose next run is further off than the clock margin is not due', () => {
    expect(dcaNotDue(NOW + 3600, NOW)).toBe(true)
    expect(dcaNotDue(NOW + 11, NOW)).toBe(true)
    // Within 10 s of the run it is read, in case this machine's clock is behind the chain's.
    expect(dcaNotDue(NOW + 10, NOW)).toBe(false)
    expect(dcaNotDue(NOW, NOW)).toBe(false)
    expect(dcaNotDue(NOW - 100, NOW)).toBe(false)
    expect(dcaNotDue(NOW + 30, NOW, 60)).toBe(false)
  })
})
