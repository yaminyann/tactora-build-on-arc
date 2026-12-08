import { describe, expect, test } from 'bun:test'
import { DexData, networkPoolToPair, parseNetworkPools, pickBestPool, summarizePools } from '../server/market/dex'
import { activityFor, buildBoard } from '../server/market/board'

const CIR = '0x171a4217b86a807a64eb94757db6849fb4bdbaa0'
const WETH = '0x4200000000000000000000000000000000000006'
const USDC = '0x3600000000000000000000000000000000000000'
const POOL_A = '0x82916bee18fcef517b26c72d7cb5f13694e1db41'
const POOL_B = '0xad5eea00214715cce97cdc4d0d13e9ee2b57eace'
const POOL_C = '0xf04cf7eb237dde531e1944612dde85a120e8cf4af58ac691ef5055e15b0e4f8c'

const geckoPool = (address: string, base: string, quote: string, over: Record<string, unknown> = {}) => ({
  id: `arc_${address}`,
  attributes: {
    address,
    name: 'X / USDC 0.05%',
    base_token_price_usd: '2000',
    base_token_price_quote_token: '2000',
    price_change_percentage: { h24: '1.5' },
    volume_usd: { h24: '1000' },
    reserve_in_usd: '50000',
    ...over,
  },
  relationships: { base_token: { data: { id: `arc_${base}` } }, quote_token: { data: { id: `arc_${quote}` } }, dex: { data: { id: 'uniswap-v3-arc' } } },
})
const included = [
  { id: `arc_${CIR}`, attributes: { symbol: 'cirBTC' } },
  { id: `arc_${WETH}`, attributes: { symbol: 'WETH' } },
  { id: `arc_${USDC}`, attributes: { symbol: 'USDC' } },
]
const page = (items: unknown[]) => ({ data: items, included })

describe('network pool list', () => {
  test('is parsed with symbols from the included tokens, and bad pools are dropped', () => {
    const pools = parseNetworkPools(
      page([
        geckoPool(POOL_A, CIR, USDC, { volume_usd: { h24: '21800000' }, reserve_in_usd: '10500000', base_token_price_usd: '47000' }),
        geckoPool('0x1234', WETH, USDC),
        geckoPool(POOL_B, WETH, USDC, { base_token_price_usd: '0' }),
        geckoPool(POOL_C, WETH, USDC, { reserve_in_usd: 'abc' }),
      ]),
    )
    expect(pools).toHaveLength(1)
    expect(pools[0]).toMatchObject({ pair: POOL_A, dex: 'uniswap-v3', baseUsd: 47000, volume24hUsd: 21_800_000, liquidityUsd: 10_500_000, change24hPct: 1.5 })
    expect(pools[0].base).toEqual({ address: CIR, symbol: 'cirBTC' })
    expect(pools[0].quote.symbol).toBe('USDC')
    expect(parseNetworkPools(null)).toEqual([])
    expect(parseNetworkPools({ data: 'x' })).toEqual([])
  })

  test('a Uniswap v4 pool id (32 bytes) is accepted', () => {
    expect(parseNetworkPools(page([geckoPool(POOL_C, CIR, USDC)]))).toHaveLength(1)
  })

  test('converts to the shape the DexScreener picker reads, so one picker serves both', () => {
    const [p] = parseNetworkPools(page([geckoPool(POOL_A, CIR, USDC, { base_token_price_usd: '47000', base_token_price_quote_token: '47100' })]))
    const best = pickBestPool('arc', CIR, [networkPoolToPair('arc', p)])
    expect(best?.priceUsd).toBe(47000)
    expect(best?.volume24hUsd).toBe(1000)
    expect(best?.liquidityUsd).toBe(50000)
    expect(best?.url).toBeNull()
    // The quote side is priced from the base price and the ratio.
    expect(pickBestPool('arc', USDC, [networkPoolToPair('arc', p)])?.priceUsd).toBeCloseTo(47000 / 47100)
  })
})

describe('summarizing pools', () => {
  const row = (pair: string, volume24hUsd: number, liquidityUsd = 1000) => ({ pair, label: `${pair.slice(2, 5)}/USDC`, dex: 'uniswap', volume24hUsd, liquidityUsd })
  test('counts each pool once, skips pools without liquidity, sorts by volume', () => {
    const s = summarizePools([row(POOL_A, 100), row(POOL_A.toUpperCase().replace('0X', '0x'), 100), row(POOL_B, 300), row(POOL_C, 50, 0), row('0xdead', -5)], { source: 'geckoterminal', coverage: 'all', at: 1 })
    expect(s.totalVolume24hUsd).toBe(400)
    expect(s.totalLiquidityUsd).toBe(2000)
    expect(s.pools).toBe(2)
    expect(s.activePools).toBe(2)
    expect(s.top.map((p) => p.pair)).toEqual([POOL_B, POOL_A])
  })
  test('nothing in, nothing out: no pools gives zeros, not a guess', () => {
    const s = summarizePools([], { source: 'dexscreener', coverage: 'tracked', at: 1 })
    expect(s).toMatchObject({ totalVolume24hUsd: 0, totalLiquidityUsd: 0, activePools: 0, pools: 0, top: [] })
  })
})

function fakeFetch(opts: { dexscreener?: 'ok' | 'down'; pages?: unknown[]; geckoStatusAfter?: number }) {
  const calls: string[] = []
  const fn = (url: string) => {
    calls.push(url)
    if (url.includes('dexscreener')) {
      if (opts.dexscreener === 'down') return Promise.resolve(new Response('{}', { status: 503 }))
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { chainId: 'arc', dexId: 'uniswap', url: 'https://dexscreener.com/arc/x', pairAddress: POOL_A, baseToken: { address: CIR, symbol: 'cirBTC' }, quoteToken: { address: USDC, symbol: 'USDC' }, priceNative: '47000', priceUsd: '47000', volume: { h24: 5_000_000 }, liquidity: { usd: 9_000_000 }, priceChange: { h24: -1 } },
            { chainId: 'arc', dexId: 'aero', url: 'https://dexscreener.com/arc/y', pairAddress: POOL_B, baseToken: { address: CIR, symbol: 'cirBTC' }, quoteToken: { address: WETH, symbol: 'WETH' }, priceNative: '23', priceUsd: '47000', volume: { h24: 1_000_000 }, liquidity: { usd: 500_000 }, priceChange: { h24: -1 } },
          ]),
          { status: 200 },
        ),
      )
    }
    const m = /pools\?page=(\d+)/.exec(url)
    if (m) {
      const n = Number(m[1])
      if (opts.geckoStatusAfter !== undefined && n > opts.geckoStatusAfter) return Promise.resolve(new Response('{}', { status: 429 }))
      return Promise.resolve(new Response(JSON.stringify(opts.pages?.[n - 1] ?? page([])), { status: 200 }))
    }
    return Promise.resolve(new Response('{}', { status: 404 }))
  }
  return { fn: fn as unknown as typeof fetch, calls }
}

const listed = [{ address: CIR, symbol: 'cirBTC', name: 'Circle Wrapped Bitcoin' }]
const fullPage = (first: string, volume: number, offset = 0) => page(Array.from({ length: 20 }, (_, i) => geckoPool(`0x${(offset + i + 1).toString(16).padStart(40, '0')}`, i === 0 ? first : WETH, USDC, { volume_usd: { h24: String(volume) } })))

describe('the second source', () => {
  test('whole-chain activity counts every pool of the network, not only the listed tokens', async () => {
    const { fn } = fakeFetch({ pages: [page([geckoPool(POOL_A, CIR, USDC, { volume_usd: { h24: '700' } }), geckoPool(POOL_B, WETH, USDC, { volume_usd: { h24: '300' } })])] })
    const dex = new DexData({ fetchFn: fn })
    const a = await dex.activity(5042, listed)
    expect(a).toMatchObject({ source: 'geckoterminal', coverage: 'all', totalVolume24hUsd: 1000, pools: 2, activePools: 2 })
  })

  test('a list that ends on a full page of the cap is labelled as the busiest pools, not as all of them', async () => {
    const { fn, calls } = fakeFetch({ pages: [fullPage(CIR, 10), fullPage(CIR, 10), fullPage(CIR, 10), fullPage(CIR, 10), fullPage(CIR, 10)] })
    const a = await new DexData({ fetchFn: fn, geckoPerMinute: 100 }).activity(5042, listed)
    expect(calls.filter((c) => c.includes('geckoterminal'))).toHaveLength(5)
    expect(a.coverage).toBe('top')
  })

  test('a limit hit part way returns what was read, labelled, and asks again sooner (60 s), not after five minutes', async () => {
    let t = 1_000_000
    const { fn, calls } = fakeFetch({ pages: [fullPage(CIR, 10)], geckoStatusAfter: 1 })
    const dex = new DexData({ fetchFn: fn, now: () => t, geckoPerMinute: 100 })
    const a = await dex.activity(5042, listed)
    expect(a.coverage).toBe('top')
    expect(a.pools).toBe(20)
    const before = calls.length
    t += 30_000
    await dex.activity(5042, listed)
    expect(calls.length).toBe(before) // inside the 60 s window: cached
    t += 40_000
    await dex.activity(5042, listed)
    expect(calls.length).toBeGreaterThan(before) // after it: asked again
  })

  test('the Gecko budget is respected: calls stop at the per-minute budget minus the chart reserve', async () => {
    const { fn, calls } = fakeFetch({ pages: [fullPage(CIR, 10), fullPage(CIR, 10, 20), fullPage(CIR, 10, 40), fullPage(CIR, 10, 60), fullPage(CIR, 10, 80)] })
    const a = await new DexData({ fetchFn: fn, geckoPerMinute: 10 }).activity(5042, listed) // 10 minus the reserve of 8 leaves 2 calls
    expect(calls.filter((c) => c.includes('geckoterminal'))).toHaveLength(2)
    expect(a).toMatchObject({ source: 'geckoterminal', coverage: 'top', pools: 40 })
  })

  test('GeckoTerminal limited on the first page: the figure falls back to the listed tokens and is labelled as such', async () => {
    const { fn } = fakeFetch({ pages: [fullPage(CIR, 10)], geckoStatusAfter: 0 })
    const a = await new DexData({ fetchFn: fn }).activity(5042, listed)
    expect(a).toMatchObject({ source: 'dexscreener', coverage: 'tracked', totalVolume24hUsd: 6_000_000, pools: 2 })
  })

  test('DexScreener down: the markets list is built from the network list, and says so', async () => {
    const { fn } = fakeFetch({ dexscreener: 'down', pages: [page([geckoPool(POOL_A, CIR, USDC, { base_token_price_usd: '47000', reserve_in_usd: '9000000', volume_usd: { h24: '4000000' } })])] })
    const dex = new DexData({ fetchFn: fn })
    const board = await buildBoard(dex, 5042, listed)
    expect(board.source).toBe('geckoterminal')
    expect(board.markets).toHaveLength(1)
    expect(board.markets[0]).toMatchObject({ symbol: 'cirBTC', priceUsd: 47000, volume24hUsd: 4_000_000 })
  })

  test('DexScreener down and the token is not in the network list: an error, never "no market"', async () => {
    const { fn } = fakeFetch({ dexscreener: 'down', pages: [page([geckoPool(POOL_B, WETH, USDC)])] })
    await expect(new DexData({ fetchFn: fn }).pool(5042, CIR)).rejects.toThrow()
  })

  test('both sources down: an error, so the page shows "unavailable" instead of a number', async () => {
    const fn = (() => Promise.resolve(new Response('{}', { status: 503 }))) as unknown as typeof fetch
    const dex = new DexData({ fetchFn: fn })
    await expect(dex.activity(5042, listed)).rejects.toThrow()
    await expect(buildBoard(dex, 5042, listed)).rejects.toThrow()
  })

  test('activityFor adds the listed-markets figure and the share of each busy pool', async () => {
    const { fn } = fakeFetch({
      pages: [page([geckoPool(POOL_A, CIR, USDC, { volume_usd: { h24: '600' } }), geckoPool(POOL_B, WETH, USDC, { volume_usd: { h24: '300' } }), geckoPool(POOL_C, WETH, CIR, { volume_usd: { h24: '100' } })])],
    })
    const dex = new DexData({ fetchFn: fn })
    const board = await buildBoard(dex, 5042, listed)
    const a = await activityFor(dex, 5042, listed, board)
    expect(a.totalVolume24hUsd).toBe(1000)
    expect(a.trackedMarkets).toBe(board.markets.length)
    expect(a.shares.map((s) => Math.round(s.share * 100))).toEqual([60, 30, 10])
    expect(a.shares.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1)
  })
})
