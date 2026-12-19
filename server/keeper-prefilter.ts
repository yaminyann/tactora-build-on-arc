/**
 * Which open orders and plans need reading this tick (M2-3).
 *
 * The keeper used to read every open order every tick (getOrder and checkOrder per id), so its RPC cost grew with the number of open
 * orders even though almost all of them were nowhere near their trigger. Most of an order never changes: its type, side, trigger
 * prices, expiry and token are fixed when it is created. So the keeper remembers them, reads the oracle price of each token once per
 * tick (one call per token, not per order), and reads an order only when that price is near or past its trigger. The contract's own
 * checkOrder still decides every execution; this only decides whether to ask it.
 *
 * It is exact, not a delay: checkOrder judges the trigger against the same oracle price (currentPrice), so an order the filter skips
 * would have answered "not triggered" anyway. The margin only covers the price moving between the two reads.
 *
 * Never skipped: stop-limit (the keeper activates it, and anyone else may), trailing stops (their peak needs poking whenever the
 * price rises), orders of a type this build does not know, orders past their expiry (expireOrder must be sent), and anything whose
 * price could not be read. A full pass that reads everything runs every KEEPER_FULL_SCAN_MS to drop closed orders from the set.
 */

const BUY = 0
const LIMIT = 0
const STOP_LOSS = 1
const TAKE_PROFIT = 2
const OCO = 5

/** What cannot change after an order is created. */
export interface OrderMeta {
  orderType: number
  side: number
  expiry: number
  triggerPrice: bigint
  limitPrice: bigint
  base: string
}

/**
 * True when the order certainly cannot be triggered at `price18` (quote per base, 1e18), with `bandBps` of room on top.
 * The trigger rules mirror ArcTradeOrders._triggered.
 */
export function farFromTrigger(m: OrderMeta, price18: bigint, bandBps: number, nowSec: number): boolean {
  if (price18 <= 0n) return false
  if (nowSec >= m.expiry) return false
  const band = BigInt(Math.max(0, Math.floor(bandBps)))
  const above = (v: bigint) => v + (v * band) / 10_000n
  const below = (v: bigint) => v - (v * band) / 10_000n
  switch (m.orderType) {
    // A buy limit fills at or under its price, a sell limit at or over it.
    case LIMIT:
      return m.side === BUY ? price18 > above(m.triggerPrice) : price18 < below(m.triggerPrice)
    case STOP_LOSS:
      return price18 > above(m.triggerPrice)
    case TAKE_PROFIT:
      return price18 < below(m.triggerPrice)
    // One-cancels-other fires at the stop (under) or at the target (over).
    case OCO:
      return price18 > above(m.triggerPrice) && price18 < below(m.limitPrice)
    default:
      return false
  }
}

/**
 * True when an active plan cannot be due yet. A plan's next run only moves forward (a run sets it ahead, a resume sets it to the
 * later of the old time and now), so a plan whose next run is in the future stays not due until then. The margin covers a local clock
 * that runs behind the chain's.
 */
export function dcaNotDue(nextExecution: number, nowSec: number, marginSec = 10): boolean {
  return nextExecution > nowSec + marginSec
}

/** The tokens whose price is worth reading: those of orders the filter could skip. */
export function skippableType(orderType: number): boolean {
  return orderType === LIMIT || orderType === STOP_LOSS || orderType === TAKE_PROFIT || orderType === OCO
}
