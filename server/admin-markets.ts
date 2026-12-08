/**
 * The admin panel's view of coin data: which tokens the app lists, which of them have a real pool, what the pools say (price, 24h change,
 * volume, liquidity), how the two free market services are doing, and a live probe that asks every data source one question and times it.
 *
 * Everything is read from the same objects the Markets and Trade pages use, so the panel shows what visitors get. Nothing is estimated: a
 * part that cannot be read is reported as an error next to the parts that could, never filled in.
 */
import { activityFor, buildBoard, type Board, type BoardMarket, type ChainActivity, type ListedToken } from './market/board'
import { CHAIN_SLUGS, type DexData, type SourceHealth } from './market/dex'

export interface TokenSource {
  supports: (chainId: number) => boolean
  get: (chainId: number) => Promise<ListedToken[]>
}

export interface MarketsView {
  chainId: number
  generatedAt: number
  /** Tokens the app lists for swaps and the picker on this chain. */
  listed: number
  /** Listed tokens with a pool of at least $1,000 liquidity (the Markets table), and the listed tokens without one. */
  withPool: number
  withoutPool: { symbol: string; name: string; address: string }[]
  board: { source: Board['source']; totalVolume24hUsd: number; totalLiquidityUsd: number; markets: BoardMarket[] } | null
  activity: (Pick<ChainActivity, 'source' | 'coverage' | 'totalVolume24hUsd' | 'totalLiquidityUsd' | 'trackedMarkets' | 'trackedVolume24hUsd'> & { pools: number }) | null
  health: ReturnType<DexData['health']>
  /** One entry per part that could not be read. Empty when everything answered. */
  errors: string[]
}

const msg = (e: unknown) => (e instanceof Error ? e.message.slice(0, 160) : 'failed')

/** What the Markets page would show on this chain, plus the health of the services behind it. */
export async function marketsView(dex: DexData, tokens: TokenSource, chainId: number, now = Date.now()): Promise<MarketsView> {
  const errors: string[] = []
  const empty: MarketsView = { chainId, generatedAt: now, listed: 0, withPool: 0, withoutPool: [], board: null, activity: null, health: dex.health(), errors }
  if (!dex.supports(chainId) || !tokens.supports(chainId)) return { ...empty, errors: ['This network has no market data source (pools exist on Arc Mainnet only).'] }
  let listed: ListedToken[] = []
  try {
    listed = await tokens.get(chainId)
  } catch (e) {
    errors.push(`Token registry: ${msg(e)}`)
    return { ...empty, errors }
  }
  let board: Board | null = null
  try {
    board = await buildBoard(dex, chainId, listed)
  } catch (e) {
    errors.push(`Pools: ${msg(e)}`)
  }
  let activity: MarketsView['activity'] = null
  if (board) {
    try {
      const a = await activityFor(dex, chainId, listed, board)
      activity = { source: a.source, coverage: a.coverage, totalVolume24hUsd: a.totalVolume24hUsd, totalLiquidityUsd: a.totalLiquidityUsd, trackedMarkets: a.trackedMarkets, trackedVolume24hUsd: a.trackedVolume24hUsd, pools: a.pools }
    } catch (e) {
      errors.push(`Whole-chain volume: ${msg(e)}`)
    }
  }
  const have = new Set(board?.markets.map((m) => m.token) ?? [])
  const stable = new Set(['USDC', 'USDT', 'DAI', 'EURC', 'USDE', 'USDS', 'FDUSD', 'PYUSD', 'USD1', 'TUSD'])
  return {
    chainId,
    generatedAt: now,
    listed: listed.length,
    withPool: have.size,
    // Stablecoins have pools but are the quote side of every market, so they are not "missing a market".
    withoutPool: board ? listed.filter((t) => !have.has(t.address.toLowerCase()) && !stable.has(t.symbol.toUpperCase())).map((t) => ({ symbol: t.symbol, name: t.name, address: t.address })) : [],
    board: board ? { source: board.source, totalVolume24hUsd: board.totalVolume24hUsd, totalLiquidityUsd: board.totalLiquidityUsd, markets: board.markets } : null,
    activity,
    health: dex.health(),
    errors,
  }
}

export interface ProbeResult {
  id: string
  label: string
  ok: boolean
  status: number | null
  ms: number
  detail: string
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** The address of Arc's USDC on mainnet is not needed: the probe asks each service a question that always has an answer. */
async function ping(id: string, label: string, url: string, doFetch: Fetch, check: (body: unknown, status: number) => { ok: boolean; detail: string }, acceptStatus: (s: number) => boolean = (s) => s >= 200 && s < 300): Promise<ProbeResult> {
  const t = performance.now()
  try {
    const res = await doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8_000) })
    const ms = Math.round(performance.now() - t)
    if (!acceptStatus(res.status)) return { id, label, ok: false, status: res.status, ms, detail: res.status === 429 ? 'rate limited (the free tier allows about 30 calls a minute); try again in a minute' : `answered ${res.status}` }
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    const r = check(body, res.status)
    return { id, label, ok: r.ok, status: res.status, ms, detail: r.detail }
  } catch (e) {
    return { id, label, ok: false, status: null, ms: Math.round(performance.now() - t), detail: msg(e) }
  }
}

export interface ProbeOptions {
  fetchFn?: Fetch
  /** Counts the tokens the registry returns, for the registry row. */
  tokens?: TokenSource
  chainId?: number
  /** Circle's passkey service address, to show whether it can be reached at all (it answers 401 or 404 without a key, which is still "reachable"). */
  circleUrl?: string
  /** Run only these checks (by id). Default: all of them. */
  only?: string[]
}

/** Asks each data source one small question and times it: DexScreener, GeckoTerminal, Coinbase, the token registry and Circle's passkey service. */
export async function probeSources(opts: ProbeOptions = {}): Promise<ProbeResult[]> {
  const f: Fetch = opts.fetchFn ?? ((input, init) => fetch(input, init))
  const chainId = opts.chainId ?? 5042
  const slug = CHAIN_SLUGS[chainId] ?? 'arc'
  const want = (id: string) => !opts.only || opts.only.includes(id)
  const jobs: Promise<ProbeResult>[] = [
    ...(want('dexscreener') ? [ping('dexscreener', 'DexScreener (pools, price, volume)', `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(slug)}`, f, (b) => {
      const pairs = (b as { pairs?: unknown[] } | null)?.pairs
      return Array.isArray(pairs) ? { ok: true, detail: `${pairs.length} pairs in the answer` } : { ok: false, detail: 'unexpected answer' }
    })] : []),
    ...(want('geckoterminal') ? [ping('geckoterminal', 'GeckoTerminal (candles, network pools)', `https://api.geckoterminal.com/api/v2/networks/${slug}/pools?page=1`, f, (b) => {
      const data = (b as { data?: unknown[] } | null)?.data
      return Array.isArray(data) ? { ok: true, detail: `${data.length} pools in the answer` } : { ok: false, detail: 'unexpected answer' }
    })] : []),
    ...(want('coinbase') ? [ping('coinbase', 'Coinbase (BTC, ETH, EURC reference prices)', 'https://api.exchange.coinbase.com/products/BTC-USD/ticker', f, (b) => {
      const price = Number((b as { price?: string } | null)?.price)
      return Number.isFinite(price) && price > 0 ? { ok: true, detail: `BTC-USD ${price.toLocaleString('en-US', { maximumFractionDigits: 2 })}` } : { ok: false, detail: 'no price in the answer' }
    })] : []),
  ]
  if (want('registry') && opts.tokens?.supports(chainId)) {
    jobs.push(
      (async () => {
        const t = performance.now()
        try {
          const list = await opts.tokens!.get(chainId)
          return { id: 'registry', label: 'Token registry (KyberSwap list)', ok: list.length > 0, status: 200, ms: Math.round(performance.now() - t), detail: `${list.length} tokens` }
        } catch (e) {
          return { id: 'registry', label: 'Token registry (KyberSwap list)', ok: false, status: null, ms: Math.round(performance.now() - t), detail: msg(e) }
        }
      })(),
    )
  }
  if (want('circle') && opts.circleUrl) {
    // Without a key Circle answers 401, 403 or 404: any answer at all proves the service is reachable from this server.
    jobs.push(ping('circle', 'Circle passkey service (reachability)', opts.circleUrl, f, (_b, s) => ({ ok: true, detail: `reachable (answered ${s} without a key, as expected)` }), (s) => s > 0 && s < 500))
  }
  return Promise.all(jobs)
}

/** Rolls the services' own counters into the words the overview shows when a source is failing. Empty list = nothing to report. */
export function sourceProblems(sources: SourceHealth[]): { id: string; severity: 'warn'; message: string }[] {
  const out: { id: string; severity: 'warn'; message: string }[] = []
  for (const s of sources) {
    if (s.calls >= 10 && s.failures / s.calls >= 0.5) out.push({ id: `market-${s.id}`, severity: 'warn', message: `${s.id === 'dexscreener' ? 'DexScreener' : 'GeckoTerminal'} failed ${s.failures} of ${s.calls} calls since start${s.rateLimited > 0 ? ` (${s.rateLimited} rate limited)` : ''}. Coin data is served from cache or falls back to the other source.` })
  }
  return out
}
