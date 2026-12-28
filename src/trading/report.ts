/**
 * The data behind the Agent's report cards: KPI tiles, charts and breakdown bars. Everything is plain numbers and strings (no
 * images), so a report is drawn by the page as live SVG with hover values, and is saved in the conversation as data and drawn
 * again later. Nothing here is estimated: every figure comes from the wallet's own trade log (GET /api/pnl), the oracle prices
 * the page already holds, or the wallet's balances. What a figure cannot cover is said in `notes`.
 */
import { quoteForBase } from './math'
import { tr, type Lang } from './agent/lang'

export interface Kpi {
  label: string
  value: string
  tone?: 'up' | 'down'
  hint?: string
}
export interface Point {
  x: string
  y: number
}
export interface Chart {
  kind: 'line' | 'bars'
  title: string
  unit: string
  points: Point[]
}
export interface Bar {
  name: string
  display: string
  value: number
  /** 0 to 1, against the biggest absolute value in the list. */
  share: number
  tone?: 'up' | 'down' | 'mute'
  sub?: string
}
export interface BarList {
  title: string
  items: Bar[]
}
export interface Stack {
  title: string
  unit: string
  parts: { name: string; value: number; display: string }[]
}
export interface ReportData {
  kind: 'pnl' | 'volume' | 'fees' | 'allocation'
  title: string
  kpis: Kpi[]
  charts: Chart[]
  lists: BarList[]
  stacks: Stack[]
  notes: string[]
  /** One sentence for the voice: a report is never read out in full. */
  spoken: string
}

/** What GET /api/pnl returns. Amounts are whole units of USDC (6 decimals) or of the coin, as decimal strings. */
export interface PnlDto {
  /** Start of the window the figures cover, unix seconds (0 = the whole log). */
  since: number
  tradeCount: number
  closedCount: number
  wins: number
  winRate: number | null
  unmatchedSells: number
  volume: string
  realized: string
  fees: { protocol: string; flat: string; gas: string; total: string }
  feeUnknownRows: number
  gasKnownRows: number
  /** What is held now, over the whole log whatever the window. */
  positions: { base: string; qty: string; cost: string; realized: string; wins: number; losses: number }[]
  daily: { day: string; volume: string; realized: string; cumulative: string; trades: number; fees: string }[]
  sides: { buy: { count: number; volume: string }; sell: { count: number; volume: string } }
  types: { type: string; count: number; volume: string }[]
  coins: { base: string; count: number; buys: number; sells: number; volume: string; realized: string; wins: number; losses: number }[]
  grossProfit: string
  grossLoss: string
  largest: string
  best: { base: string; realized: string; time: number } | null
  worst: { base: string; realized: string; time: number } | null
  activeDays: number
  firstTradeAt: number | null
  lastTradeAt: number | null
  truncated: boolean
}

/** `days` keeps the figures to the last that many calendar days; 0 is the whole log. */
export async function fetchPnl(chainId: number, owner: string, signal?: AbortSignal, days = 0): Promise<PnlDto> {
  const window = days > 0 ? `&days=${days}` : ''
  const res = await fetch(`/api/pnl?owner=${owner}&chainId=${chainId}${window}`, { signal: signal ?? AbortSignal.timeout(25_000) })
  if (!res.ok) throw new Error(`The history service answered ${res.status}.`)
  const body = (await res.json()) as Partial<PnlDto>
  if (typeof body.volume !== 'string' || !Array.isArray(body.daily) || !Array.isArray(body.positions) || typeof body.fees !== 'object' || body.fees === null) throw new Error('The history service sent something unexpected.')
  // The breakdowns are filled with nothing when an older backend does not send them, so the pages can rely on them.
  const none = { count: 0, volume: '0' }
  const empty = { since: 0, sides: { buy: none, sell: none }, types: [], coins: [], grossProfit: '0', grossLoss: '0', largest: '0', best: null, worst: null, activeDays: body.daily.length, firstTradeAt: null, lastTradeAt: null }
  return { ...empty, ...body } as PnlDto
}

interface TokenLike {
  address: string
  symbol: string
  decimals: number
}

const big = (v: string): bigint => {
  try {
    return BigInt(v)
  } catch {
    return 0n
  }
}
/** USDC units (6 decimals) as a number, for charts and labels. */
const usd = (raw: bigint): number => Number(raw) / 1e6
const group = (n: number, d: number) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })

/** "1,234.50 USDC", with a plus sign when `signed`. Amounts under a cent keep their digits so a small fee never reads as zero. */
export function money(n: number, symbol = 'USDC', signed = false): string {
  const abs = Math.abs(n)
  const d = abs > 0 && abs < 0.01 ? 4 : 2
  const sign = n < 0 ? '-' : signed && n > 0 ? '+' : ''
  return `${sign}${group(abs, d)} ${symbol}`
}
const tone = (n: number): 'up' | 'down' | undefined => (n > 0 ? 'up' : n < 0 ? 'down' : undefined)
const maxAbs = (xs: number[]) => Math.max(1e-12, ...xs.map(Math.abs))

export interface ReportContext {
  lang: Lang
  tokens: TokenLike[]
  quote: TokenLike
  /** Oracle price with 18 decimals per token address (lower case), when there is a feed. */
  prices: Record<string, bigint | undefined>
}

const symbolOf = (ctx: ReportContext, addr: string) => ctx.tokens.find((t) => t.address.toLowerCase() === addr.toLowerCase())?.symbol ?? `${addr.slice(0, 6)}...${addr.slice(-4)}`

/** Realized, unrealized, win rate, volume and fees, a running PnL curve and PnL by token. */
export function buildPnlReport(p: PnlDto, ctx: ReportContext): ReportData | null {
  if (p.tradeCount === 0) return null
  const realized = usd(big(p.realized))
  let unrealized = 0
  let unpriced = 0
  const open: { name: string; value: number }[] = []
  for (const pos of p.positions) {
    const qty = big(pos.qty)
    if (qty <= 0n) continue
    const t = ctx.tokens.find((x) => x.address.toLowerCase() === pos.base.toLowerCase())
    const price = ctx.prices[pos.base.toLowerCase()]
    if (!t || !price) {
      unpriced += 1
      continue
    }
    const value = quoteForBase(qty, price, t.decimals, ctx.quote.decimals)
    const u = usd(value - big(pos.cost))
    unrealized += u
    open.push({ name: t.symbol, value: u })
  }
  const total = realized + unrealized
  const fees = usd(big(p.fees.total))
  const notes: string[] = []
  if (p.unmatchedSells > 0) notes.push(tr(ctx.lang, 'noteUnmatched', { n: p.unmatchedSells }))
  if (unpriced > 0) notes.push(tr(ctx.lang, 'noteUnpriced', { n: unpriced }))
  if (p.feeUnknownRows > 0) notes.push(tr(ctx.lang, 'noteFeesUnknown', { n: p.feeUnknownRows }))
  if (p.truncated) notes.push(tr(ctx.lang, 'noteTruncated'))

  const byToken = p.positions.map((pos) => {
    const r = usd(big(pos.realized))
    const o = open.find((x) => x.name === symbolOf(ctx, pos.base))
    return { name: symbolOf(ctx, pos.base), value: r, sub: o ? `${money(o.value, ctx.quote.symbol, true)} ${tr(ctx.lang, 'kpiUnrealized').toLowerCase()}` : undefined }
  })
  const scale = maxAbs(byToken.map((b) => b.value))
  const rate = p.winRate === null ? 'n/a' : `${Math.round(p.winRate * 100)}%`
  const q = ctx.quote.symbol
  return {
    kind: 'pnl',
    title: tr(ctx.lang, 'reportPnl'),
    kpis: [
      { label: tr(ctx.lang, 'kpiTotalPnl'), value: money(total, q, true), tone: tone(total) },
      { label: tr(ctx.lang, 'kpiRealized'), value: money(realized, q, true), tone: tone(realized) },
      { label: tr(ctx.lang, 'kpiUnrealized'), value: money(unrealized, q, true), tone: tone(unrealized) },
      { label: tr(ctx.lang, 'kpiWinRate'), value: rate, hint: p.closedCount > 0 ? `${p.wins} / ${p.closedCount}` : undefined },
      { label: tr(ctx.lang, 'kpiVolume'), value: money(usd(big(p.volume)), q), hint: `${p.tradeCount} ${tr(ctx.lang, 'kpiTrades').toLowerCase()}` },
      { label: tr(ctx.lang, 'kpiFees'), value: money(fees, q) },
    ],
    charts: p.daily.length >= 2 ? [{ kind: 'line', title: tr(ctx.lang, 'chartCurve'), unit: q, points: p.daily.map((d) => ({ x: d.day, y: usd(big(d.cumulative)) })) }] : [],
    lists: byToken.length ? [{ title: tr(ctx.lang, 'chartByToken'), items: byToken.map((b) => ({ name: b.name, display: money(b.value, q, true), value: b.value, share: Math.abs(b.value) / scale, tone: tone(b.value) ?? 'mute', sub: b.sub })) }] : [],
    stacks: [],
    notes,
    spoken: tr(ctx.lang, 'spokenPnl', { total: money(total, q, true), rate }),
  }
}

/** Total volume and trades, and a bar for each day (the newest 30). */
export function buildVolumeReport(p: PnlDto, ctx: ReportContext): ReportData | null {
  if (p.tradeCount === 0) return null
  const q = ctx.quote.symbol
  const total = usd(big(p.volume))
  const days = p.daily.slice(-30)
  const notes = p.truncated ? [tr(ctx.lang, 'noteTruncated')] : []
  return {
    kind: 'volume',
    title: tr(ctx.lang, 'reportVolume'),
    kpis: [
      { label: tr(ctx.lang, 'kpiVolume'), value: money(total, q) },
      { label: tr(ctx.lang, 'kpiTrades'), value: String(p.tradeCount) },
      { label: 'Ø / ' + tr(ctx.lang, 'kpiTrades').toLowerCase(), value: money(total / Math.max(1, p.tradeCount), q) },
      { label: 'Days', value: String(p.daily.length) },
    ],
    charts: [{ kind: 'bars', title: tr(ctx.lang, 'chartDaily'), unit: q, points: days.map((d) => ({ x: d.day, y: usd(big(d.volume)) })) }],
    lists: [],
    stacks: [],
    notes,
    spoken: tr(ctx.lang, 'spokenVolume', { total: money(total, q), trades: p.tradeCount }),
  }
}

/** Where the fees went: protocol fee, flat keeper fee and gas, as tiles and one segmented bar. */
export function buildFeeReport(p: PnlDto, ctx: ReportContext): ReportData | null {
  if (p.tradeCount === 0) return null
  const q = ctx.quote.symbol
  const protocol = usd(big(p.fees.protocol))
  const flat = usd(big(p.fees.flat))
  const gas = usd(big(p.fees.gas))
  const total = protocol + flat + gas
  const notes: string[] = []
  if (p.feeUnknownRows > 0) notes.push(tr(ctx.lang, 'noteFeesUnknown', { n: p.feeUnknownRows }))
  if (p.truncated) notes.push(tr(ctx.lang, 'noteTruncated'))
  return {
    kind: 'fees',
    title: tr(ctx.lang, 'reportFees'),
    kpis: [
      { label: tr(ctx.lang, 'kpiFees'), value: money(total, q) },
      { label: tr(ctx.lang, 'kpiProtocol'), value: money(protocol, q) },
      { label: tr(ctx.lang, 'kpiFlat'), value: money(flat, q) },
      { label: tr(ctx.lang, 'kpiGas'), value: money(gas, q), hint: `${p.gasKnownRows} / ${p.tradeCount}` },
    ],
    charts: [],
    lists: [],
    stacks: [
      {
        title: tr(ctx.lang, 'chartFeeSplit'),
        unit: q,
        parts: [
          { name: tr(ctx.lang, 'kpiProtocol'), value: protocol, display: money(protocol, q) },
          { name: tr(ctx.lang, 'kpiFlat'), value: flat, display: money(flat, q) },
          { name: tr(ctx.lang, 'kpiGas'), value: gas, display: money(gas, q) },
        ],
      },
    ],
    notes,
    spoken: tr(ctx.lang, 'spokenFeesTotal', { total: money(total, q) }),
  }
}

export interface Holding {
  name: string
  /** Value in USDC, or null when the token has no price. */
  value: number | null
}

/** Share of the portfolio by token, as progress bars. Tokens with no price are named in a note, never valued at zero silently. */
export function buildAllocationReport(holdings: Holding[], ctx: ReportContext): ReportData | null {
  const priced = holdings.filter((h): h is { name: string; value: number } => h.value !== null && h.value > 0).sort((a, b) => b.value - a.value)
  const unpriced = holdings.filter((h) => h.value === null)
  const total = priced.reduce((s, h) => s + h.value, 0)
  if (total <= 0) return null
  const q = ctx.quote.symbol
  const notes = unpriced.length ? [tr(ctx.lang, 'noteUnpriced', { n: unpriced.length })] : []
  const top = priced[0]
  return {
    kind: 'allocation',
    title: tr(ctx.lang, 'reportAllocation'),
    kpis: [
      { label: 'Total', value: money(total, q) },
      { label: 'Holdings', value: String(priced.length) },
      { label: 'Largest', value: `${top.name} ${Math.round((top.value / total) * 100)}%` },
    ],
    charts: [],
    lists: [{ title: tr(ctx.lang, 'chartHoldings'), items: priced.map((h) => ({ name: h.name, display: `${money(h.value, q)} · ${group((h.value / total) * 100, 1)}%`, value: h.value, share: h.value / total, tone: 'mute' as const })) }],
    stacks: [],
    notes,
    spoken: tr(ctx.lang, 'spokenAllocation', { name: top.name, share: `${Math.round((top.value / total) * 100)}%` }),
  }
}

