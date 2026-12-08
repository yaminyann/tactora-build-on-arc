/**
 * The Agent's answers about markets, written from real rows only (see marketData.ts). Pure functions: rows in, an answer out, so the
 * wording and the numbers are testable. Every figure comes from a row; a figure that is not known is shown as "-" and never guessed.
 *
 * A Mainnet-sourced market on Testnet is always marked, and its answer says it cannot be traded there, with the way to do it
 * (switch to Arc Mainnet, real funds). Nothing here sends anything.
 */
import type { NetworkConfig } from '../networks'
import { changeText, compactUsd, movers, nativeSource, priceText, tabRows, tradeRoute, trending, type MarketRow } from '../markets'
import type { MarketsView } from './parser'

export interface MarketAnswer {
  lines: [string, string][]
  text: string
  table?: { head: string[]; rows: string[][]; page: number; pages: number; total: number; kind: 'data' }
  note?: string
  spoken?: string
}

const dash = '-'
const usd = (n: number | null) => (n === null ? dash : `$${priceText(n)}`)
const vol = (n: number | null) => (n === null ? dash : compactUsd(n))
const sourceLabel = (r: MarketRow) => (r.source === 'arc-mainnet' ? 'Arc Mainnet pool' : 'Testnet token, Coinbase reference price')

const VIEW_TITLE: Record<MarketsView, string> = {
  top: 'Busiest markets on Arc',
  volume: 'Most traded markets on Arc (24h volume)',
  gainers: 'Top gainers on Arc (24h)',
  losers: 'Top losers on Arc (24h)',
  new: 'Smallest pools on Arc (the likeliest to be new)',
}

export function marketsAnswer(rows: MarketRow[], view: MarketsView, network: NetworkConfig, limit = 10): MarketAnswer {
  const first = nativeSource(network)
  let list: MarketRow[]
  if (view === 'gainers') list = movers(rows, 'gainers', limit)
  else if (view === 'losers') list = movers(rows, 'losers', limit)
  else if (view === 'new') list = trending(rows, 'new', limit)
  else list = tabRows(rows, 'top', new Set(), first).slice(0, limit)
  if (list.length === 0) {
    const none = view === 'gainers' ? 'No market is up in the last 24 hours.' : view === 'losers' ? 'No market is down in the last 24 hours.' : 'No Arc market data is available right now.'
    return { lines: [], text: none }
  }
  const head = ['#', 'Pair', 'Price', '24h', '24h volume', 'Liquidity', 'Data']
  const body = list.map((r, i) => [String(i + 1), r.symbol, usd(r.price), changeText(r.change24hPct), vol(r.volume24hUsd), vol(r.liquidityUsd), r.source === 'arc-mainnet' ? 'Mainnet' : 'Testnet ref'])
  const mainnetOnly = network.isTestnet && list.some((r) => r.source === 'arc-mainnet')
  const lead = list[0]
  return {
    lines: [],
    text: VIEW_TITLE[view],
    table: { head, rows: body, page: 1, pages: 1, total: body.length, kind: 'data' },
    note: mainnetOnly ? 'Rows marked Mainnet are real Arc Mainnet data. They have no token on Arc Testnet, so they cannot be traded here: switch the network to Mainnet (real funds) first.' : 'Prices are from each token\'s deepest pool on Arc, not from an exchange order book.',
    spoken: `${VIEW_TITLE[view]}. First is ${lead.symbol} at ${usd(lead.price)}, ${changeText(lead.change24hPct)} in 24 hours.`,
  }
}

/** What happens if the person tries to trade this market, in one sentence. */
export function tradeLine(row: MarketRow, network: NetworkConfig): string {
  const route = tradeRoute(row, network)
  if (route.kind === 'trade') return `Yes, on ${network.label}. Say "buy 10 USDC of ${row.symbol}" for a quote.`
  return route.twin ? `No: this is Arc Mainnet data. On Testnet use ${route.twin.symbol}, or switch to Mainnet (real funds).` : 'No: this is Arc Mainnet data and there is no such token on Testnet. Switch to Mainnet (real funds) to trade it.'
}

export function marketAnswer(row: MarketRow, hl: { high: number | null; low: number | null }, network: NetworkConfig): MarketAnswer {
  const lines: [string, string][] = [
    ['Price', usd(row.price)],
    ['24h change', changeText(row.change24hPct)],
    ['24h high', usd(hl.high)],
    ['24h low', usd(hl.low)],
    ['24h volume', vol(row.volume24hUsd)],
    ['Pool liquidity', vol(row.liquidityUsd)],
    ['Data', sourceLabel(row) + (row.dex ? ` (${row.dex})` : '')],
    ['Can I trade it here?', tradeLine(row, network)],
  ]
  return {
    lines,
    text: `${row.symbol} (${row.name})`,
    note: row.source === 'arc-mainnet' && network.isTestnet ? 'These are real Arc Mainnet numbers shown while you are on Testnet.' : undefined,
    spoken: `${row.symbol} is ${usd(row.price)}, ${changeText(row.change24hPct)} in 24 hours.`,
  }
}

const num = (n: number | null) => (n === null ? null : n)

/** Which of two numbers is larger, named; null when either is unknown or they are equal. */
function larger(a: number | null, b: number | null, an: string, bn: string): string | null {
  if (num(a) === null || num(b) === null || a === b) return null
  return (a as number) > (b as number) ? an : bn
}

export function compareAnswer(a: MarketRow, b: MarketRow, hlA: { high: number | null; low: number | null }, hlB: { high: number | null; low: number | null }, network: NetworkConfig): MarketAnswer {
  const head = ['Metric', a.symbol, b.symbol]
  const rows = [
    ['Price', usd(a.price), usd(b.price)],
    ['24h change', changeText(a.change24hPct), changeText(b.change24hPct)],
    ['24h high', usd(hlA.high), usd(hlB.high)],
    ['24h low', usd(hlA.low), usd(hlB.low)],
    ['24h volume', vol(a.volume24hUsd), vol(b.volume24hUsd)],
    ['Pool liquidity', vol(a.liquidityUsd), vol(b.liquidityUsd)],
    ['Data', a.source === 'arc-mainnet' ? 'Mainnet pool' : 'Testnet ref', b.source === 'arc-mainnet' ? 'Mainnet pool' : 'Testnet ref'],
    ['Tradable here', tradeRoute(a, network).kind === 'trade' ? 'Yes' : 'No', tradeRoute(b, network).kind === 'trade' ? 'Yes' : 'No'],
  ]
  const facts: string[] = []
  const move = larger(a.change24hPct, b.change24hPct, a.symbol, b.symbol)
  if (move) facts.push(`${move} did better over 24 hours (${changeText(move === a.symbol ? a.change24hPct : b.change24hPct)} against ${changeText(move === a.symbol ? b.change24hPct : a.change24hPct)}).`)
  const liq = larger(a.liquidityUsd, b.liquidityUsd, a.symbol, b.symbol)
  if (liq) facts.push(`${liq} has the deeper pool, so a large order moves its price less.`)
  const volume = larger(a.volume24hUsd, b.volume24hUsd, a.symbol, b.symbol)
  if (volume) facts.push(`${volume} traded more in 24 hours.`)
  return {
    lines: [],
    text: `${a.symbol} against ${b.symbol}`,
    table: { head, rows, page: 1, pages: 1, total: rows.length, kind: 'data' },
    note: [...facts, 'This compares data, it is not advice on which to buy.'].join(' '),
    spoken: facts[0] ?? `Here is ${a.symbol} against ${b.symbol}.`,
  }
}
