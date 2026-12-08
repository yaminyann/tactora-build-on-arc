import { describe, expect, test } from 'bun:test'
import { NETWORKS } from '../src/trading/networks'
import {
  buildRows,
  changeText,
  compactUsd,
  filterRows,
  isOnNetwork,
  marketKey,
  movers,
  nativeSource,
  priceText,
  rowsFromBoard,
  rowsFromTestnet,
  sortRows,
  tabRows,
  tradeRoute,
  trending,
  type BoardResponse,
  type MarketRow,
} from '../src/trading/markets'
import { buildBoard, sparkFor, trendFor } from '../server/market/board'
import { DexData, sparkFromCandles, sumHourlyVolume, type DexCandle } from '../server/market/dex'

const testnet = NETWORKS['arc-testnet']
const mainnet = NETWORKS.arc

const board: BoardResponse = {
  chainId: 5042,
  totalVolume24hUsd: 100,
  totalLiquidityUsd: 1000,
  markets: [
    { token: '0x' + 'a'.repeat(40), symbol: 'AAA', name: 'Alpha', logoURI: null, priceUsd: 10, change24hPct: 5, volume24hUsd: 50, liquidityUsd: 500, dex: 'uniswap', url: null },
    { token: '0x' + 'b'.repeat(40), symbol: 'BBB', name: 'Beta', logoURI: null, priceUsd: 0.0000123, change24hPct: -3, volume24hUsd: 30, liquidityUsd: 200, dex: 'aero', url: null },
    { token: '0x' + 'c'.repeat(40), symbol: 'CCC', name: 'Gamma', logoURI: null, priceUsd: 2, change24hPct: 0.2, volume24hUsd: 20, liquidityUsd: 300, dex: 'uniswap', url: null },
    { token: '0x' + 'd'.repeat(40), symbol: 'DDD', name: 'Delta', logoURI: null, priceUsd: 1, change24hPct: null, volume24hUsd: 0, liquidityUsd: 1500, dex: 'uniswap', url: null },
  ],
}
const rows = rowsFromBoard(board)

describe('Markets page rows', () => {
  test('board rows keep the pool numbers and mark their source', () => {
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({ symbol: 'AAA', price: 10, source: 'arc-mainnet', high24h: null, low24h: null, key: marketKey('arc-mainnet', '0x' + 'a'.repeat(40)) })
  })
  test('no board gives no rows (nothing is invented)', () => {
    expect(rowsFromBoard(undefined)).toEqual([])
  })
  test('Testnet rows come from reference prices, with no Arc volume claimed', () => {
    const token = testnet.bases.find((t) => t.referenceProduct)!
    const r = rowsFromTestnet([{ token, last: 100, changePct: 0.02, high: 110, low: 90 }, undefined, { token, last: 0, changePct: 0, high: 0, low: 0 }])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ source: 'arc-testnet', price: 100, change24hPct: 2, high24h: 110, low24h: 90, volume24hUsd: null, liquidityUsd: null })
  })
  test('on Mainnet only the pools show; on Testnet the test tokens lead and Mainnet-only markets follow', () => {
    const token = testnet.bases.find((t) => t.referenceProduct)!
    const t = rowsFromTestnet([{ token, last: 100, changePct: 0, high: 1, low: 1 }])
    expect(buildRows(mainnet, rows, t)).toEqual(rows)
    const both = buildRows(testnet, rows, t)
    expect(both[0].source).toBe('arc-testnet')
    expect(both.slice(1).every((r) => r.source === 'arc-mainnet')).toBe(true)
    // A Mainnet pool token with the same symbol as a test token is not listed twice.
    const clash = rowsFromBoard({ ...board, markets: [{ ...board.markets[0], symbol: token.symbol }] })
    expect(buildRows(testnet, clash, t).filter((r) => r.symbol === token.symbol)).toHaveLength(1)
  })
  test('a market is "on the network" only when its source matches', () => {
    expect(isOnNetwork(rows[0], mainnet)).toBe(true)
    expect(isOnNetwork(rows[0], testnet)).toBe(false)
    expect(nativeSource(testnet)).toBe('arc-testnet')
  })
  test('trading a Mainnet market on Testnet is a prompt, with a twin when a test token has the symbol', () => {
    expect(tradeRoute(rows[0], mainnet)).toEqual({ kind: 'trade' })
    const prompt = tradeRoute(rows[0], testnet)
    expect(prompt.kind).toBe('mainnet-prompt')
    const weth = rowsFromBoard({ ...board, markets: [{ ...board.markets[0], symbol: 'WETH' }] })[0]
    const withTwin = tradeRoute(weth, testnet)
    expect(withTwin.kind === 'mainnet-prompt' && withTwin.twin?.symbol).toBe('WETH')
  })
})

describe('sorting, filtering and tabs', () => {
  test('sort by a column both ways, missing values last', () => {
    expect(sortRows(rows, { key: 'change', dir: 'desc' }).map((r) => r.symbol)).toEqual(['AAA', 'CCC', 'BBB', 'DDD'])
    expect(sortRows(rows, { key: 'change', dir: 'asc' }).map((r) => r.symbol)).toEqual(['BBB', 'CCC', 'AAA', 'DDD'])
    expect(sortRows(rows, { key: 'symbol', dir: 'asc' }).map((r) => r.symbol)).toEqual(['AAA', 'BBB', 'CCC', 'DDD'])
    expect(sortRows(rows, { key: 'high', dir: 'desc' })).toHaveLength(4)
  })
  test('filter by symbol, name or address start', () => {
    expect(filterRows(rows, 'alp').map((r) => r.symbol)).toEqual(['AAA'])
    expect(filterRows(rows, ' bbb ').map((r) => r.symbol)).toEqual(['BBB'])
    expect(filterRows(rows, '0xc').map((r) => r.symbol)).toEqual(['CCC'])
    expect(filterRows(rows, '')).toBe(rows)
    expect(filterRows(rows, 'zzz')).toEqual([])
  })
  test('tabs', () => {
    const fav = new Set([rows[1].key])
    expect(tabRows(rows, 'top', fav).map((r) => r.symbol)).toEqual(['AAA', 'BBB', 'CCC', 'DDD'])
    expect(tabRows(rows, 'favorites', fav).map((r) => r.symbol)).toEqual(['BBB'])
    expect(tabRows(rows, 'gainers', fav).map((r) => r.symbol)).toEqual(['AAA', 'CCC'])
    expect(tabRows(rows, 'trending', fav).map((r) => r.symbol)).toEqual(['AAA', 'BBB']) // moved at least 1% either way
    expect(tabRows(rows, 'new', fav)[0].symbol).toBe('BBB') // smallest pool first
  })
  test('movers only include the right side and skip unknown changes', () => {
    expect(movers(rows, 'gainers').map((r) => r.symbol)).toEqual(['AAA', 'CCC'])
    expect(movers(rows, 'losers').map((r) => r.symbol)).toEqual(['BBB'])
    expect(trending(rows, 'volume', 2).map((r) => r.symbol)).toEqual(['AAA', 'BBB'])
  })
  test('the native source leads the busiest lists', () => {
    const mixed: MarketRow[] = [{ ...rows[0], volume24hUsd: 1e9 }, { ...rows[1], source: 'arc-testnet', volume24hUsd: null }]
    expect(tabRows(mixed, 'top', new Set(), 'arc-testnet')[0].source).toBe('arc-testnet')
  })
})

describe('number text', () => {
  test('compact dollars', () => {
    expect(compactUsd(3_450_000_000)).toBe('$3.45B')
    expect(compactUsd(28_700_000)).toBe('$28.70M')
    expect(compactUsd(2100)).toBe('$2.1K')
    expect(compactUsd(12.345)).toBe('$12.35')
  })
  test('prices keep enough digits', () => {
    expect(priceText(47623.634)).toBe('47,623.63')
    expect(priceText(59.4921)).toBe('59.4921')
    expect(priceText(0.00001686)).toBe('0.00001686')
    expect(priceText(0)).toBe('-')
  })
  test('changes carry a sign and a dash when unknown', () => {
    expect(changeText(4.394)).toBe('+4.39%')
    expect(changeText(-0.02)).toBe('-0.02%')
    expect(changeText(null)).toBe('-')
  })
})

// ---------------------------------------------------------------- the server side

const candle = (time: number, close: number, volume = 10, high = close + 1, low = close - 1): DexCandle => ({ time, open: close, high, low, close, volume })

describe('sparkline and volume trend', () => {
  test('a sparkline is the last 24 hourly closes with the real high and low', () => {
    const c = Array.from({ length: 30 }, (_, i) => candle(i * 3600, 100 + i))
    const s = sparkFromCandles(c)
    expect(s.points).toHaveLength(24)
    expect(s.points[23]).toBe(129)
    expect(s.high).toBe(130)
    expect(s.low).toBe(105) // 106 - 1: the lowest of the last 24 bars
  })
  test('no candles, no numbers', () => {
    expect(sparkFromCandles([])).toEqual({ points: [], high: null, low: null })
  })
  test('hourly volume of several pools is summed onto one axis', () => {
    const a = [candle(0, 1, 5), candle(3600, 1, 7)]
    const b = [candle(3600, 1, 3), candle(7200, 1, 4)]
    const t = sumHourlyVolume([{ symbol: 'A', candles: a }, { symbol: 'B', candles: b }, { symbol: 'C', candles: [] }])
    expect(t.times).toEqual([0, 3600, 7200])
    expect(t.volumeUsd).toEqual([5, 10, 4])
    expect(t.pools).toEqual(['A', 'B'])
  })
  test('the 12 hour change compares the latest 12 hours with the 12 before, and is null without an earlier period', () => {
    const calm = Array.from({ length: 24 }, (_, i) => candle(i * 3600, 1, i < 12 ? 10 : 20))
    expect(sumHourlyVolume([{ symbol: 'A', candles: calm }]).changePct).toBeCloseTo(1, 5)
    expect(sumHourlyVolume([{ symbol: 'A', candles: calm.slice(12) }]).changePct).toBeNull()
  })
})

function fakeFetch(handler: (url: string) => unknown | null) {
  const calls: string[] = []
  const fn = async (input: string) => {
    calls.push(input)
    const body = handler(input)
    return body === null ? new Response('no', { status: 500 }) : new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fn, calls }
}

const pair = (addr: string, symbol: string, volume: number, liquidity: number) => ({
  chainId: 'arc',
  dexId: 'uniswap',
  url: `https://dexscreener.com/arc/${addr}`,
  pairAddress: addr,
  baseToken: { address: addr, symbol },
  quoteToken: { address: '0x' + '9'.repeat(40), symbol: 'USDC' },
  priceNative: '1',
  priceUsd: '2',
  volume: { h24: volume },
  liquidity: { usd: liquidity },
  priceChange: { h24: 1.5 },
})

describe('the Markets board on the server', () => {
  const a = '0x' + 'a'.repeat(40)
  const b = '0x' + 'b'.repeat(40)
  const listed = [
    { address: a, symbol: 'AAA', name: 'Alpha', logoURI: 'https://example.com/a.png' },
    { address: b, symbol: 'BBB', name: 'Beta', logoURI: 'http://insecure.example.com/b.png' },
  ]
  test('rows are the pools with liquidity, busiest first, with totals; an insecure logo is dropped', async () => {
    const { fn } = fakeFetch(() => [pair(a, 'AAA', 100, 5000), pair(b, 'BBB', 900, 8000)])
    const dex = new DexData({ fetchFn: fn as never })
    const out = await buildBoard(dex, 5042, listed)
    expect(out.markets.map((m) => m.symbol)).toEqual(['BBB', 'AAA'])
    expect(out.markets[1].logoURI).toBe('https://example.com/a.png')
    expect(out.markets[0].logoURI).toBeNull()
    expect(out.totalVolume24hUsd).toBe(1000)
    expect(out.totalLiquidityUsd).toBe(13000)
  })
  test('a thin pool is left out', async () => {
    const { fn } = fakeFetch(() => [pair(a, 'AAA', 100, 50), pair(b, 'BBB', 900, 8000)])
    const out = await buildBoard(new DexData({ fetchFn: fn as never }), 5042, listed)
    expect(out.markets.map((m) => m.symbol)).toEqual(['BBB'])
  })
  test('a sparkline that cannot be had is empty and marked busy, never invented', async () => {
    const { fn } = fakeFetch(() => null)
    const s = await sparkFor(new DexData({ fetchFn: fn as never }), 5042, a)
    expect(s.points).toEqual([])
    expect(s.busy).toBe(true)
  })
  test('background candle calls leave part of the budget for the chart', async () => {
    const ohlcv = { data: { attributes: { ohlcv_list: Array.from({ length: 5 }, (_, i) => [1000 + i * 3600, 1, 2, 0.5, 1.5, 10]).reverse() } } }
    const { fn, calls } = fakeFetch((url) => (url.includes('geckoterminal') ? ohlcv : [pair(a, 'AAA', 100, 5000)]))
    const dex = new DexData({ fetchFn: fn as never, geckoPerMinute: 10 })
    for (let i = 0; i < 3; i++) await dex.candles(5042, a, '1m', { reserve: 8 }).catch(() => null)
    // 10 per minute with a reserve of 8 leaves 2 for background work: only the first two distinct timeframes may call out.
    await dex.candles(5042, a, '5m', { reserve: 8 }).catch(() => null)
    await dex.candles(5042, a, '15m', { reserve: 8 }).catch(() => null)
    const geckoCalls = calls.filter((c) => c.includes('geckoterminal')).length
    expect(geckoCalls).toBe(2)
    // The chart itself (no reserve) can still use the rest.
    await dex.candles(5042, a, '1h')
    expect(calls.filter((c) => c.includes('geckoterminal')).length).toBe(3)
  })
  test('the trend counts the busiest pools and says how much of the total they are', async () => {
    const ohlcv = { data: { attributes: { ohlcv_list: Array.from({ length: 24 }, (_, i) => [1000 + i * 3600, 1, 2, 0.5, 1.5, 10]).reverse() } } }
    const { fn } = fakeFetch((url) => (url.includes('geckoterminal') ? ohlcv : [pair(a, 'AAA', 100, 5000), pair(b, 'BBB', 900, 8000)]))
    const dex = new DexData({ fetchFn: fn as never })
    const bd = await buildBoard(dex, 5042, listed)
    const trend = await trendFor(dex, bd)
    expect(trend.pools.sort()).toEqual(['AAA', 'BBB'])
    expect(trend.volumeUsd).toHaveLength(24)
    expect(trend.sharePct).toBe(1)
  })
})
