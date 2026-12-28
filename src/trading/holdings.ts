/**
 * What a wallet holds, priced: every token with a balance or escrow, with the price it is valued at and where that price came
 * from. The contract's oracle is used where it has a feed (the price orders trigger on), otherwise the busiest pool's market
 * price. A token neither can price has no value: it is shown and counted, never guessed. The Dashboard and the account box on
 * the Trade page both read this, so they show the same figures.
 */
import { useMemo } from 'react'
import { formatUnits } from 'viem'
import { useAccountSummary, type BalanceRow } from './account'
import { useMarketRows } from './markets'
import { useTokenList } from './tokens'
import type { NetworkConfig, TokenInfo } from './networks'
import { useOraclePrices, type OracleState } from './hooks'
import type { PnlDto } from './report'

export type PriceSource = 'usdc' | 'oracle' | 'market'

export interface Holding {
  token: TokenInfo
  /** In the wallet. */
  available: bigint
  /** Held by open orders and DCA plans. */
  locked: bigint
  /** USDC per whole coin, or null. */
  price: number | null
  source: PriceSource | null
  change24hPct: number | null
  /** USDC value of the wallet and escrow together, or null without a price. */
  value: number | null
  availableValue: number | null
  lockedValue: number | null
}

export const amountNumber = (raw: bigint, decimals: number): number => Number(formatUnits(raw, decimals))

/** USDC units (6 decimals) as a number. */
export const usdc = (raw: string): number => {
  try {
    return Number(BigInt(raw)) / 1e6
  } catch {
    return 0
  }
}

interface Market {
  price: number | null
  change24hPct: number | null
}

/** Only what is held (and USDC, so a new wallet still sees its balance), most valuable first; unpriced holdings last. */
export function priceHoldings(rows: BalanceRow[], quote: TokenInfo, oracle: Record<string, OracleState | undefined>, market: Map<string, Market>): Holding[] {
  const q = quote.address.toLowerCase()
  return rows
    .filter((r) => r.token.address.toLowerCase() === q || r.available + r.locked > 0n)
    .map((r): Holding => {
      const key = r.token.address.toLowerCase()
      const o = oracle[key]
      const m = market.get(key)
      let price: number | null = null
      let source: PriceSource | null = null
      if (key === q) {
        price = 1
        source = 'usdc'
      } else if (o?.status === 'ok') {
        price = Number(formatUnits(o.price18, 18))
        source = 'oracle'
      } else if (m?.price !== null && m?.price !== undefined && m.price > 0) {
        price = m.price
        source = 'market'
      }
      const worth = (raw: bigint) => (price === null ? null : amountNumber(raw, r.token.decimals) * price)
      return {
        token: r.token,
        available: r.available,
        locked: r.locked,
        price,
        source,
        change24hPct: key === q ? null : (m?.change24hPct ?? null),
        value: worth(r.available + r.locked),
        availableValue: worth(r.available),
        lockedValue: worth(r.locked),
      }
    })
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.token.symbol.localeCompare(b.token.symbol))
}

export interface OpenPosition {
  base: string
  /** Coins of the position still held, at most what the log says was bought and not sold. */
  held: number
  cost: number
  /** Average cost per coin in USDC. */
  avgCost: number
  value: number
  unrealized: number
}

/**
 * Unrealized PnL of the coins the trade log bought and still sees held. Coins that left the wallet outside the app no longer count,
 * and coins received from elsewhere have no cost, so neither is guessed.
 */
export function openPositions(positions: PnlDto['positions'], holdings: Holding[]): { open: OpenPosition[]; unrealized: number; unpriced: number } {
  const byAddress = new Map(holdings.map((h) => [h.token.address.toLowerCase(), h]))
  const open: OpenPosition[] = []
  let unpriced = 0
  for (const p of positions) {
    const h = byAddress.get(p.base.toLowerCase())
    if (!h) continue
    let qty = 0n
    let cost = 0n
    try {
      qty = BigInt(p.qty)
      cost = BigInt(p.cost)
    } catch {
      continue
    }
    const total = h.available + h.locked
    const covered = qty < total ? qty : total
    if (covered <= 0n || qty <= 0n) continue
    if (h.price === null) {
      unpriced += 1
      continue
    }
    const held = amountNumber(covered, h.token.decimals)
    const share = Number((cost * covered) / qty) / 1e6
    const value = held * h.price
    open.push({ base: p.base.toLowerCase(), held, cost: share, avgCost: held > 0 ? share / held : 0, value, unrealized: value - share })
  }
  return { open, unrealized: open.reduce((s, o) => s + o.unrealized, 0), unpriced }
}

/**
 * How far the holdings' value moved in 24 hours because prices moved: what is held now against the same amounts at yesterday's
 * price. Trades and transfers are not part of it. Null when no coin's change is known, so a move is never invented.
 */
export function dayMove(holdings: Holding[]): { change: number; pct: number } | null {
  let today = 0
  let before = 0
  let coins = 0
  let known = 0
  for (const h of holdings) {
    if (h.value === null) continue
    const pct = h.source === 'usdc' ? null : h.change24hPct
    if (h.source !== 'usdc' && h.value > 0) {
      coins += 1
      if (pct !== null && pct > -100) known += 1
    }
    today += h.value
    before += pct === null || pct <= -100 ? h.value : h.value / (1 + pct / 100)
  }
  if (before <= 0 || (coins > 0 && known === 0)) return null
  return { change: today - before, pct: (today - before) / before }
}

export interface Holdings {
  connected: boolean
  /** True until the chain has answered; no figure means anything before that. */
  loading: boolean
  /** True while market prices are still being read, so a value may be missing for a moment. */
  pricing: boolean
  holdings: Holding[]
  total: number
  available: number
  locked: number
  /** Held tokens that nothing prices, left out of the totals. */
  unpriced: number
}

export interface AccountHoldings extends Holdings {
  account: ReturnType<typeof useAccountSummary>
  /** USDC per whole coin of any token, held or not (the oracle first, else its market), or null. */
  priceOf: (address: string) => number | null
}

export function useHoldings(network: NetworkConfig): AccountHoldings {
  const account = useAccountSummary(network)
  const tokens = useTokenList(network).tokens
  const { rows: market, board } = useMarketRows(network, tokens)
  // The contract's own price for everything held or named by an open order or plan, where it has a feed for the token.
  const wanted = useMemo(() => {
    const named = new Set<string>([...account.orders.map((o) => o.base.toLowerCase()), ...account.dcas.map((d) => d.base.toLowerCase())])
    const quote = network.quote.address.toLowerCase()
    return [network.quote, ...tokens].filter((t) => {
      const key = t.address.toLowerCase()
      return key !== quote && (named.has(key) || account.rows.some((r) => r.token.address.toLowerCase() === key && r.available + r.locked > 0n))
    })
  }, [account.rows, account.orders, account.dcas, tokens, network.quote])
  const oracle = useOraclePrices(network, wanted)
  const prices = useMemo(() => ({ ...account.prices, ...oracle }), [account.prices, oracle])
  const holdings = useMemo(() => priceHoldings(account.rows, network.quote, prices, market), [account.rows, prices, market, network.quote])
  const sum = (pick: (h: Holding) => number | null) => holdings.reduce((s, h) => s + (pick(h) ?? 0), 0)
  const priceOf = (address: string): number | null => {
    const key = address.toLowerCase()
    if (key === network.quote.address.toLowerCase()) return 1
    const o = prices[key]
    if (o?.status === 'ok') return Number(formatUnits(o.price18, 18))
    const m = market.get(key)?.price
    return m !== null && m !== undefined && m > 0 ? m : null
  }
  return {
    account,
    priceOf,
    connected: account.connected,
    loading: account.loading,
    pricing: board.isLoading,
    holdings,
    total: sum((h) => h.value),
    available: sum((h) => h.availableValue),
    locked: sum((h) => h.lockedValue),
    unpriced: holdings.filter((h) => h.value === null && h.available + h.locked > 0n).length,
  }
}
