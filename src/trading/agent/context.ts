/**
 * What the chat model may know about where the trader is and what they have. The browser builds it from what is already on
 * screen; the server cleans it again (server/agent-context.ts) and adds the market figures itself, from its own data.
 *
 * Never an address, a key or a transaction hash. The account part is left out when the trader switched sharing off.
 * Shared with the server, so no React here.
 */

export const PAGE_NAMES = ['markets', 'trade', 'dashboard', 'agent', 'bridge', 'settings', 'other'] as const
export type PageName = (typeof PAGE_NAMES)[number]

export const TIMEFRAME_NAMES = ['1m', '5m', '15m', '1h', '4h', '1d'] as const

export interface PageView {
  name: PageName
  /** The coin on screen (the pair on Trade). */
  symbol?: string
  timeframe?: string
  /** Coins starred on the Markets page. */
  watchlist?: string[]
  /** The trader's own settings, so a suggestion does not contradict them. */
  slippagePct?: number
  expiryDays?: number
}

export interface AccountHolding {
  symbol: string
  amount: number
  valueUsd?: number
  /** Share of the whole portfolio, percent. */
  sharePct?: number
  change24hPct?: number
}

export interface AccountOrder {
  type: string
  side: 'buy' | 'sell'
  symbol: string
  price?: number
}

export interface AccountTrade {
  side: 'buy' | 'sell' | 'swap'
  pair: string
  usd?: number
  minutesAgo: number
}

/** The trade log's last 30 days. */
export interface AccountMonth {
  trades: number
  volumeUsd: number
  realizedUsd: number
  feesUsd: number
  winRatePct?: number
}

export interface AccountSnapshot {
  holdings: AccountHolding[]
  /** Free quote currency (USDC) in the wallet. */
  freeQuote?: number
  openOrders: number
  activeDca: number
  /** The last command the trader confirmed or the Agent proposed, one line. */
  lastCommand?: string
  equityUsd?: number
  dayChangeUsd?: number
  dayChangePct?: number
  orders?: AccountOrder[]
  recent?: AccountTrade[]
  month?: AccountMonth
}

/** A suggested order. It only fills a form or a command: the trader still reviews it and signs in the wallet. */
export interface AiPrefill {
  side: 'buy' | 'sell'
  symbol: string
  /** USDC to spend, for a buy. */
  usdc?: number
  /** Share of the holding to sell, 1 to 100. */
  percent?: number
  slippagePct?: number
  note?: string
}

/** A market figure the server gave the model, shown under the answer so the trader sees the real numbers. */
export interface UsedFact {
  symbol: string
  priceUsd: number
  change24hPct: number | null
}

/** What the chat model added to an answer, saved with the message so it draws the same after a reload. */
export interface AiMeta {
  risk?: string
  prefill?: AiPrefill
  used?: UsedFact[]
}

const SYMBOL = /^[A-Za-z0-9]{1,16}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const within = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max

/** A suggested order from the server or a saved message, read back defensively. */
export function cleanPrefill(raw: unknown): AiPrefill | undefined {
  if (!isObj(raw) || (raw.side !== 'buy' && raw.side !== 'sell') || typeof raw.symbol !== 'string' || !SYMBOL.test(raw.symbol)) return undefined
  const out: AiPrefill = { side: raw.side, symbol: raw.symbol }
  if (raw.side === 'buy') {
    if (!within(raw.usdc, 0.01, 1_000_000)) return undefined
    out.usdc = raw.usdc
  } else {
    if (!within(raw.percent, 1, 100)) return undefined
    out.percent = raw.percent
  }
  if (within(raw.slippagePct, 0.1, 3)) out.slippagePct = raw.slippagePct
  if (typeof raw.note === 'string' && raw.note.trim()) out.note = raw.note.trim().slice(0, 160)
  return out
}

/** The extras of an answer from the chat model, read back defensively. Undefined when there is no object at all. */
export function cleanAiMeta(raw: unknown): AiMeta | undefined {
  if (!isObj(raw)) return undefined
  const out: AiMeta = {}
  if (typeof raw.risk === 'string' && raw.risk.trim()) out.risk = raw.risk.trim().slice(0, 240)
  const prefill = cleanPrefill(raw.prefill)
  if (prefill) out.prefill = prefill
  if (Array.isArray(raw.used)) {
    const used = raw.used
      .filter((f): f is Record<string, unknown> => isObj(f) && typeof f.symbol === 'string' && SYMBOL.test(f.symbol) && within(f.priceUsd, 0, 1e12))
      .slice(0, 4)
      .map((f) => ({ symbol: f.symbol as string, priceUsd: f.priceUsd as number, change24hPct: within(f.change24hPct, -100, 1e6) ? f.change24hPct : null }))
    if (used.length) out.used = used
  }
  return out
}

export const MAX_HOLDINGS = 12
export const MAX_ORDERS = 6
export const MAX_RECENT = 5
export const MAX_WATCHLIST = 8

/** Figures are sent rounded: enough to reason about, and less to give away. */
export const sig = (n: number, digits = 5): number => Number(n.toPrecision(digits))
export const cents = (n: number): number => Math.round(n * 100) / 100
export const tenths = (n: number): number => Math.round(n * 10) / 10

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export interface SnapshotSource {
  holdings: { symbol: string; amount: number; value?: number | null; change24hPct?: number | null }[]
  freeQuote: number
  activeDca: number
  openOrders: number
  lastCommand: string | null
  orders?: AccountOrder[]
  recent?: AccountTrade[]
  month?: AccountMonth
  dayMove?: { change: number; pct: number } | null
}

/** The account part of the context. Returns undefined when sharing is off or no wallet is connected. */
export function accountSnapshot(share: boolean, connected: boolean, s: SnapshotSource): AccountSnapshot | undefined {
  if (!share || !connected) return undefined
  const equity = s.holdings.reduce((sum, h) => sum + (finite(h.value) ? h.value : 0), 0)
  const holdings: AccountHolding[] = s.holdings
    .filter((h) => finite(h.amount) && h.amount > 0)
    .slice(0, MAX_HOLDINGS)
    .map((h) => {
      const out: AccountHolding = { symbol: h.symbol, amount: sig(h.amount) }
      if (finite(h.value)) {
        out.valueUsd = cents(h.value)
        if (equity > 0) out.sharePct = tenths((h.value / equity) * 100)
      }
      if (finite(h.change24hPct)) out.change24hPct = tenths(h.change24hPct)
      return out
    })
  const snapshot: AccountSnapshot = {
    holdings,
    freeQuote: finite(s.freeQuote) && s.freeQuote >= 0 ? sig(s.freeQuote) : undefined,
    openOrders: s.openOrders,
    activeDca: s.activeDca,
    lastCommand: s.lastCommand ?? undefined,
  }
  if (equity > 0) snapshot.equityUsd = cents(equity)
  if (s.dayMove && finite(s.dayMove.change) && finite(s.dayMove.pct)) {
    snapshot.dayChangeUsd = cents(s.dayMove.change)
    snapshot.dayChangePct = tenths(s.dayMove.pct * 100)
  }
  if (s.orders?.length) snapshot.orders = s.orders.slice(0, MAX_ORDERS)
  if (s.recent?.length) snapshot.recent = s.recent.slice(0, MAX_RECENT)
  if (s.month) snapshot.month = s.month
  return snapshot
}
