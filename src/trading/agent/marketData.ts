/**
 * Real market data for the Agent's market answers: the same rows the Markets page shows, read on demand (no hook), through the
 * app's query cache so a question right after opening the page costs no new request.
 *
 * Arc Mainnet rows come from the backend's pool board. On Arc Testnet the test tokens follow a Coinbase reference price, and the
 * Mainnet markets with no Testnet token are included with their real Mainnet numbers and marked, exactly like the page. Nothing here
 * is written from memory: a number that cannot be read is null, and the answer says so.
 */
import type { QueryClient } from '@tanstack/react-query'
import type { NetworkConfig } from '../networks'
import { fetchStats } from '../market'
import { BOARD_KEY, buildRows, fetchBoard, rowsFromBoard, rowsFromTestnet, MARKET_DATA_CHAIN, type MarketRow, type SparkResponse, type TestnetStat } from '../markets'

export interface MarketBook {
  rows: MarketRow[]
  /** False when the Mainnet pool board could not be read (the rows then hold only what could be). */
  boardOk: boolean
}

export async function loadMarketBook(qc: QueryClient, network: NetworkConfig): Promise<MarketBook> {
  let boardOk = true
  const board = await qc.fetchQuery({ queryKey: BOARD_KEY, queryFn: fetchBoard, staleTime: 30_000 }).catch(() => {
    boardOk = false
    return undefined
  })
  let testnet: MarketRow[] = []
  if (network.isTestnet) {
    const tokens = network.bases.filter((t) => t.referenceProduct)
    const stats = await Promise.all(
      tokens.map(async (token): Promise<TestnetStat | undefined> => {
        try {
          const s = await qc.fetchQuery({ queryKey: ['markets-testnet-stats', token.referenceProduct], queryFn: () => fetchStats(token.referenceProduct as string), staleTime: 20_000 })
          return { token, last: s.last, changePct: s.changePct, high: s.high, low: s.low }
        } catch {
          return undefined
        }
      }),
    )
    testnet = rowsFromTestnet(stats)
  }
  return { rows: buildRows(network, rowsFromBoard(board), testnet), boardOk }
}

/** 24h high and low of a Mainnet pool token (hourly candles through the backend). Null when they cannot be read. */
export async function highLow(row: MarketRow): Promise<{ high: number | null; low: number | null }> {
  if (row.high24h !== null || row.low24h !== null) return { high: row.high24h, low: row.low24h }
  if (row.source !== 'arc-mainnet') return { high: null, low: null }
  try {
    const res = await fetch(`/api/market/spark?chainId=${MARKET_DATA_CHAIN}&token=${row.address}`)
    if (!res.ok) return { high: null, low: null }
    const b = (await res.json()) as SparkResponse
    return { high: b.high, low: b.low }
  } catch {
    return { high: null, low: null }
  }
}

/**
 * The market a word names: by symbol first (this network's own markets before Mainnet-only ones), then by a common name or a
 * unique name match ("bitcoin", "ether"). Null when nothing matches or the word fits more than one market.
 */
export function findMarket(rows: MarketRow[], word: string, network: NetworkConfig): MarketRow | null {
  const w = word.trim().toLowerCase()
  if (!w) return null
  const native = network.isTestnet ? 'arc-testnet' : 'arc-mainnet'
  const ordered = [...rows.filter((r) => r.source === native), ...rows.filter((r) => r.source !== native)]
  if (/^0x[0-9a-f]{40}$/.test(w)) return ordered.find((r) => r.address.toLowerCase() === w) ?? null
  const exact = ordered.find((r) => r.symbol.toLowerCase() === w)
  if (exact) return exact
  const alias: Record<string, string> = { bitcoin: 'btc', ether: 'eth', ethereum: 'eth', solana: 'sol', euro: 'eurc' }
  const base = alias[w] ?? w
  const bySymbol = ordered.find((r) => {
    const s = r.symbol.toLowerCase()
    return s === base || s === `t${base}` || s === `c${base}` || s.replace(/^[tc]/, '') === base || s.replace(/^(cir|w)/, '') === base
  })
  if (bySymbol) return bySymbol
  if (w.length >= 4) {
    const byName = ordered.filter((r) => r.name.toLowerCase().split(/\s+/).includes(w))
    if (byName.length === 1) return byName[0]
  }
  return null
}
