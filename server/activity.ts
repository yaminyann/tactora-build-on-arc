/**
 * The trade and fee log of one wallet: order fills, DCA buys and market swaps, each with the order type, the amounts and what
 * it cost. The Agent reads this same list to answer "what did I pay in fees", so the chat and the Fees page can never disagree.
 *
 * Fees are taken from the contract's own events in the filling transaction:
 *   - PlatformFeePaid  the protocol fee, always in USDC
 *   - KeeperFlatFeePaid the flat keeper fee, always in USDC
 * Those events name no owner, so they are matched by transaction. A transaction that filled several orders at once
 * (executeMany) cannot be split between them from the logs, so those rows say so instead of guessing.
 * Market swaps carry their platform fee inside the swap price, which the chain logs do not separate: also reported as unknown.
 *
 * Gas is looked up from the transaction receipt, for the rows on the page only, and is the gas of the filling transaction:
 * the keeper sends it and the flat fee pays for it. A missing receipt gives null, never a made-up figure.
 */
import { ORDER_TYPE_LABEL } from '../src/trading/types'
import type { ActivityRaw } from './indexer/paged'

export interface ActivityRow {
  kind: 'order' | 'dca' | 'swap'
  /** Limit, Stop-loss, Take-profit, Stop-limit, Trailing stop, OCO, DCA buy or Market swap. */
  type: string
  side: 'buy' | 'sell' | null
  time: number
  txHash: string
  itemId: string | null
  /** The traded coin (orders and DCA). */
  base: string | null
  /** Swaps only. */
  sellToken: string | null
  buyToken: string | null
  /** Raw units as the contract or swap recorded them. */
  amountIn: string | null
  net: string | null
  /** Execution price with 18 decimals (orders). */
  price18: string | null
  /** USDC units (6 decimals); null when the logs cannot say. */
  protocolFee: string | null
  flatFee: string | null
  feeNote: 'batched' | 'in-price' | null
  /** USDC units (6 decimals) of the filling transaction's gas; null until looked up or when unavailable. */
  gas: string | null
}

type FeeEvent = { tx: string; name: string; args: Record<string, unknown> }

const str = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' ? String(v) : null)

function sumUnits(list: (string | null)[]): string | null {
  let any = false
  let sum = 0n
  for (const v of list) {
    if (v === null) continue
    try {
      sum += BigInt(v)
      any = true
    } catch {
      /* not a whole number: ignored */
    }
  }
  return any ? sum.toString() : null
}

/** Turns the raw rows into the rows the app shows. `usdc` is the quote token address; fees in any other token are not counted. */
export function decodeActivity(raw: ActivityRaw[], creations: Map<string, Record<string, unknown>>, fees: FeeEvent[], usdc: string): ActivityRow[] {
  const u = usdc.toLowerCase()
  const fills = new Map<string, number>()
  for (const f of fees) if (f.name === 'OrderExecuted' || f.name === 'DcaExecuted') fills.set(f.tx, (fills.get(f.tx) ?? 0) + 1)
  const protocolOf = (tx: string) =>
    sumUnits(fees.filter((f) => f.tx === tx && f.name === 'PlatformFeePaid' && String(f.args.token ?? '').toLowerCase() === u).map((f) => str(f.args.amount)))
  const flatOf = (tx: string) => sumUnits(fees.filter((f) => f.tx === tx && f.name === 'KeeperFlatFeePaid').map((f) => str(f.args.amount)))

  return raw.map((r): ActivityRow => {
    const base = { time: r.blockTime, txHash: r.txHash, itemId: r.itemId, gas: null as string | null }
    if (r.src === 's') {
      const [sellToken, sellAmount, buyToken, buyAmount] = r.data.split('|')
      const buy = (sellToken ?? '').toLowerCase() === u
      return { ...base, kind: 'swap', type: 'Market swap', side: buy ? 'buy' : 'sell', base: buy ? buyToken : sellToken, sellToken, buyToken, amountIn: sellAmount ?? null, net: buyAmount ?? null, price18: null, protocolFee: null, flatFee: null, feeNote: 'in-price' }
    }
    let args: Record<string, unknown> = {}
    try {
      args = JSON.parse(r.data) as Record<string, unknown>
    } catch {
      /* a damaged row still shows what it can */
    }
    const single = (fills.get(r.txHash) ?? 0) <= 1
    const feeFields = single ? { protocolFee: protocolOf(r.txHash), flatFee: flatOf(r.txHash), feeNote: null } : { protocolFee: null, flatFee: null, feeNote: 'batched' as const }
    if (r.name === 'DcaExecuted') {
      const plan = (r.itemId ? creations.get(`dca:${r.itemId}`)?.plan : undefined) as Record<string, unknown> | undefined
      return { ...base, kind: 'dca', type: 'DCA buy', side: 'buy', base: str(plan?.base), sellToken: null, buyToken: null, amountIn: str(args.amountIn), net: str(args.net), price18: null, ...feeFields }
    }
    const created = r.itemId ? creations.get(`order:${r.itemId}`) : undefined
    const params = (created?.params ?? {}) as Record<string, unknown>
    const type = ORDER_TYPE_LABEL[Number(params.orderType)] ?? 'Order'
    const side = params.side === undefined ? null : Number(params.side) === 0 ? 'buy' : 'sell'
    return { ...base, kind: 'order', type, side, base: str(created?.base), sellToken: null, buyToken: null, amountIn: str(args.amountIn), net: str(args.net), price18: str(args.executionPrice), ...feeFields }
  })
}

/** Gas of a transaction in USDC units (6 decimals): gas used times the price paid, from the 18-decimal native amount. */
export function gasUnits(receipt: { gasUsed: bigint; effectiveGasPrice?: bigint | null } | null | undefined): string | null {
  if (!receipt || receipt.effectiveGasPrice === undefined || receipt.effectiveGasPrice === null) return null
  // Native USDC has 18 decimals, the ERC-20 view has 6: one unit is 10^12 of the native amount. Rounded up so a real cost never shows as 0.
  const wei = receipt.gasUsed * receipt.effectiveGasPrice
  return ((wei + 10n ** 12n - 1n) / 10n ** 12n).toString()
}

/** Remembers receipts for the process lifetime (a mined receipt never changes), bounded so it cannot grow without end. */
export class GasLookup {
  private readonly cache = new Map<string, string | null>()
  constructor(
    private readonly getReceipt: (hash: string) => Promise<{ gasUsed: bigint; effectiveGasPrice?: bigint | null } | null>,
    private readonly max = 5_000,
  ) {}

  async fill(rows: ActivityRow[]): Promise<void> {
    await Promise.all(
      rows.map(async (row) => {
        const key = row.txHash.toLowerCase()
        if (this.cache.has(key)) {
          row.gas = this.cache.get(key) ?? null
          return
        }
        let g: string | null = null
        try {
          g = gasUnits(await this.getReceipt(row.txHash))
        } catch {
          g = null
        }
        // A failed lookup is not cached, so the next request tries again.
        if (g !== null) {
          if (this.cache.size >= this.max) this.cache.delete(this.cache.keys().next().value as string)
          this.cache.set(key, g)
        }
        row.gas = g
      }),
    )
  }
}
