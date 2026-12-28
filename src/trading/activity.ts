import { useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import { averagePrice18, formatPrice18, formatToken } from './math'
import { fmtDateTime } from './format'

/**
 * The trade and fee log from the backend indexer (GET /api/activity), cut into pages on the server. The Agent chat and the
 * Fees tab both read it, so they always show the same rows. Fees and gas come from chain data; a figure the logs cannot give
 * is null and shown as a dash, never estimated.
 */
export interface ActivityRowDto {
  kind: 'order' | 'dca' | 'swap'
  type: string
  side: 'buy' | 'sell' | null
  time: number
  txHash: string
  itemId: string | null
  base: string | null
  sellToken: string | null
  buyToken: string | null
  amountIn: string | null
  net: string | null
  price18: string | null
  protocolFee: string | null
  flatFee: string | null
  feeNote: 'batched' | 'in-price' | null
  gas: string | null
}

export interface ActivityPage {
  rows: ActivityRowDto[]
  page: number
  limit: number
  total: number
  pages: number
}

export const ACTIVITY_PAGE_SIZE = 20

export async function fetchActivity(chainId: number, owner: string, page: number, limit = ACTIVITY_PAGE_SIZE, signal?: AbortSignal): Promise<ActivityPage> {
  const res = await fetch(`/api/activity?owner=${owner}&chainId=${chainId}&page=${page}&limit=${limit}&gas=1`, { signal: signal ?? AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`The history service answered ${res.status}.`)
  const body = (await res.json()) as Partial<ActivityPage>
  if (!Array.isArray(body.rows)) throw new Error('The history service sent something unexpected.')
  return { rows: body.rows, page: Number(body.page) || 1, limit: Number(body.limit) || limit, total: Number(body.total) || 0, pages: Math.max(1, Number(body.pages) || 1) }
}

export function useActivity(chainId: number, owner: Address | undefined, page: number) {
  return useQuery<ActivityPage>({
    queryKey: ['activity', chainId, owner, page],
    enabled: Boolean(owner),
    retry: false,
    // The last page stays on screen while another is read, but never another wallet's.
    placeholderData: (previous, last) => (last?.queryKey[1] === chainId && last.queryKey[2] === owner ? previous : undefined),
    refetchInterval: 30_000,
    queryFn: () => fetchActivity(chainId, owner as Address, page),
  })
}

interface TokenLike {
  address: string
  symbol: string
  decimals: number
}

export interface ActivityTable {
  head: string[]
  rows: string[][]
}

const big = (v: string | null): bigint | null => {
  if (v === null) return null
  try {
    return BigInt(v)
  } catch {
    return null
  }
}

/**
 * The log as plain strings, one row per fill or swap. `mode` picks the columns: the trade table (what happened) or the fee
 * table (what it cost). USDC amounts use the quote token's decimals; everything else uses the listed token's.
 */
export function activityTable(rows: ActivityRowDto[], tokens: TokenLike[], quote: TokenLike, mode: 'trades' | 'fees'): ActivityTable {
  const find = (addr: string | null) => (addr ? [quote, ...tokens].find((t) => t.address.toLowerCase() === addr.toLowerCase()) : undefined)
  const usdc = (v: string | null) => {
    const n = big(v)
    return n === null ? '-' : `${formatToken(n, quote.decimals, 4)} ${quote.symbol}`
  }
  const body: string[][] = rows.map((r) => {
    const base = find(r.base)
    const buy = r.side === 'buy'
    const spendTok = buy ? quote : base
    const getTok = buy ? base : quote
    const spent = big(r.amountIn)
    const got = big(r.net)
    const amount = spent !== null && spendTok ? `${formatToken(spent, spendTok.decimals, 6)} ${spendTok.symbol}` : '-'
    const received = got !== null && getTok ? `${formatToken(got, getTok.decimals, 6)} ${getTok.symbol}` : '-'
    let price = '-'
    if (r.price18 && big(r.price18)) price = formatPrice18(big(r.price18) as bigint)
    else if (spent !== null && got !== null && base && r.side) {
      const p = r.side === 'buy' ? averagePrice18(spent, got, base.decimals, quote.decimals) : averagePrice18(got, spent, base.decimals, quote.decimals)
      if (p > 0n) price = formatPrice18(p)
    }
    const when = fmtDateTime(r.time)
    // "Limit sell", "Market buy", "DCA buy": the side is part of the name for DCA and says nothing more.
    const kind = r.kind === 'order' && r.side ? `${r.type} ${r.side}` : r.kind === 'swap' && r.side ? `Market ${r.side}` : r.type
    const pair = base ? `${base.symbol}/${quote.symbol}` : '-'
    const p = big(r.protocolFee)
    const f = big(r.flatFee)
    const known = p !== null || f !== null
    const total = known ? usdc(((p ?? 0n) + (f ?? 0n)).toString()) : r.feeNote === 'batched' ? 'batched' : r.feeNote === 'in-price' ? 'in price' : '-'
    if (mode === 'trades') return [when, kind, pair, amount, received, price, total]
    return [when, kind, pair, usdc(r.protocolFee), usdc(r.flatFee), total, usdc(r.gas)]
  })
  return mode === 'trades'
    ? { head: ['Date', 'Type', 'Pair', 'Amount', 'Received', 'Price', 'Fees'], rows: body }
    : { head: ['Date', 'Type', 'Pair', 'Protocol fee', 'Flat fee', 'Total fees', 'Gas'], rows: body }
}

/** The same table as GitHub-style markdown. Cell text never contains a pipe or a line break, so a row cannot break the table. */
export function toMarkdownTable(t: ActivityTable): string {
  const cell = (s: string) => s.replace(/[|\r\n]+/g, ' ').replace(/ {2,}/g, ' ').trim() || '-'
  return [`| ${t.head.map(cell).join(' | ')} |`, `| ${t.head.map(() => '---').join(' | ')} |`, ...t.rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n')
}
