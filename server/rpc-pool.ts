/**
 * A pool of JSON-RPC endpoints for one chain, used as a viem transport.
 *
 * Why: one public endpoint answers "Request exceeds defined limit" (-32005) when a keeper, an indexer, the API and a test run
 * share its address. With several endpoints (Circle's own plus the providers Arc lists) a request that is refused goes to the
 * next one, and the refused endpoint is left alone for a while instead of being hit again at once.
 *
 *  - Sticky: one endpoint serves the process until it fails, so a keeper does not read one block from one provider and the
 *    next from another that is a block behind.
 *  - Spread: each process starts at a different endpoint (a number derived from its role and network), so the keeper, the
 *    indexer and the API do not all queue on the first URL.
 *  - Cooldown: a refused endpoint rests (5 s, doubling up to 2 min) and is tried again after that.
 *  - Identical reads that are in flight at the same moment share one upstream request, and a few answers that are the same for
 *    everyone for a moment (block number, gas price, chain id) are reused for a fraction of a second.
 *  - A signed transaction sent twice (once to an endpoint that timed out, once to the next) is not an error: "already known"
 *    or "nonce too low" after a failover means the first send landed, and the transaction hash is returned.
 *  - A provider's plan limit ("ranges over 100 blocks are not supported on free plan", code 35) is that provider's answer, not the
 *    caller's: the request goes to the next endpoint and this one is skipped for that method for ten minutes, but still serves
 *    everything else. Arc's public dRPC endpoint answers log queries over 100 blocks this way; the others accept 9,999.
 *  - Only endpoint problems move on: rate limits, a node a block behind (-32014), HTTP 429 and 5xx, a refused or used-up API key
 *    (HTTP 401, 402, 403), timeouts, network errors. A reverted call or a bad request is the caller's answer and is thrown as it is.
 *  - A primary endpoint (RPC_PRIMARY_URL_Arc, a paid provider) is tried first by every process and returned to as soon as it has
 *    rested; the others are its fallback.
 */
import { custom, keccak256, type Hex, type Transport } from 'viem'

export interface PoolOptions {
  /** Shown in the pool's stats and in alerts, for example "proxy:Arc". */
  name?: string
  /** Always try the first URL first (a primary with fallbacks) instead of staying with whichever answered last. */
  pinFirst?: boolean
  /** Where in the list this process starts (reduced modulo the list length). */
  start?: number
  /** Each request starts at the next endpoint instead of staying with one: spreads heavy reads that need no single node's view. */
  rotate?: boolean
  timeoutMs?: number
  cooldownMs?: number
  maxCooldownMs?: number
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>
  now?: () => number
}

interface Endpoint {
  url: string
  restUntil: number
  failures: number
  /** Methods this endpoint's plan refuses, and until when (ms). */
  skip: Map<string, number>
  /** The oldest block it still has for log queries, learned from its refusals (a node that prunes history). */
  earliest: number
  requests: number
  limited: number
  /** When this endpoint last failed and when it last answered (ms since the epoch, 0 = never). */
  lastFailAt: number
  lastOkAt: number
}

export interface EndpointStats {
  url: string
  requests: number
  limited: number
  resting: boolean
  /** Failures in a row since the last answer. */
  failures: number
  lastFailAt: number
  lastOkAt: number
}

export interface RpcPool {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>
  stats: () => { name: string; failovers: number; endpoints: EndpointStats[] }
}

// The last two are Alchemy's free tier: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range.
// ... Upgrade to PAYG for expanded block range."
const PLAN_LIMIT_TEXT = /free (tier )?plan|upgrade (your )?plan|upgrade to payg|plan limit|not supported on (the )?(free|current|your) (plan|tier)|with up to a \d+ block range/i
// A node that keeps only recent blocks answers an old log or state read with an error of its own ("pruned history unavailable:
// requested 72070054, earliest available 78500000"). Another endpoint has the history, so this one is skipped for that method too.
const PRUNED_TEXT = /pruned history|history (has been |was )?pruned|missing trie node/i
const EARLIEST_TEXT = /earliest available:? (\d+)/i
const SKIP_METHOD_MS = 10 * 60_000
const RATE_LIMIT_TEXT = /rate limit|exceeds defined limit|too many requests|limit exceeded|compute units/i

interface RpcErr {
  code?: number
  message?: string
  data?: unknown
}

/** True when what this endpoint offers (its plan, or how much history it keeps), not the request, is the reason for the refusal. */
export function isPlanLimit(err: RpcErr | null): boolean {
  if (!err) return false
  return err.code === 35 || PLAN_LIMIT_TEXT.test(err.message ?? '') || PRUNED_TEXT.test(err.message ?? '')
}

/** The first block a log query asks for, or null. */
function logsFrom(method: string, params: unknown): number | null {
  if (method !== 'eth_getLogs') return null
  const from = Number((params as [{ fromBlock?: string }] | undefined)?.[0]?.fromBlock)
  return Number.isSafeInteger(from) ? from : null
}

/** True for a refusal that another endpoint, or the same one a little later, may answer. */
export function isTransient(err: RpcErr | null, status: number | null): boolean {
  // A key that is refused or used up is this endpoint's problem, not the request's.
  if (status !== null && (status === 429 || status >= 500 || status === 401 || status === 402 || status === 403)) return true
  if (!err) return false
  if (err.code === -32005 || err.code === -32014 || err.code === 429) return true
  return RATE_LIMIT_TEXT.test(err.message ?? '')
}

let sequence = 0

/** Reads that may share one in-flight request. Never writes, never anything that depends on the pending pool. */
const COALESCE = new Set(['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_blockNumber', 'eth_gasPrice', 'eth_chainId', 'eth_getBlockByNumber', 'eth_getLogs', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'eth_getStorageAt', 'eth_getTransactionReceipt', 'net_version'])
/** How long an answer is reused, in ms. Short enough that nothing a keeper acts on is stale for a block. */
const REUSE_MS: Record<string, number> = { eth_chainId: 3_600_000, net_version: 3_600_000, eth_blockNumber: 400, eth_gasPrice: 2_000, eth_maxPriorityFeePerGas: 2_000, eth_feeHistory: 2_000 }
const ALREADY_SENT = /already known|known transaction|already imported|nonce too low/i

export function createRpcPool(urls: readonly string[], opts: PoolOptions = {}): RpcPool {
  const now = opts.now ?? Date.now
  const doFetch = opts.fetchFn ?? ((url, init) => fetch(url, init))
  const base = opts.cooldownMs ?? 5_000
  const max = opts.maxCooldownMs ?? 120_000
  const timeoutMs = opts.timeoutMs ?? 10_000
  const endpoints: Endpoint[] = urls.map((url) => ({ url, restUntil: 0, failures: 0, skip: new Map<string, number>(), earliest: 0, requests: 0, limited: 0, lastFailAt: 0, lastOkAt: 0 }))
  if (endpoints.length === 0) throw new Error('an RPC pool needs at least one URL')
  let current = (opts.start ?? 0) % endpoints.length
  let failovers = 0
  let turn = current
  const inflight = new Map<string, Promise<unknown>>()
  const recent = new Map<string, { at: number; value: unknown }>()

  const rest = (e: Endpoint) => {
    e.failures += 1
    e.limited += 1
    e.lastFailAt = now()
    e.restUntil = now() + Math.min(max, base * 2 ** (e.failures - 1))
  }

  async function once(e: Endpoint, method: string, params: unknown): Promise<{ result?: unknown; error?: RpcErr; status: number }> {
    e.requests += 1
    const res = await doFetch(e.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params: params ?? [] }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    let body: { result?: unknown; error?: RpcErr } = {}
    try {
      body = (await res.json()) as typeof body
    } catch {
      /* not JSON: judged by the status below */
    }
    return { ...body, status: res.status }
  }

  async function request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    if (!COALESCE.has(method)) return send(method, params)
    const key = method + JSON.stringify(params ?? [])
    const ttl = REUSE_MS[method]
    if (ttl) {
      const hit = recent.get(key)
      if (hit && now() - hit.at < ttl) return hit.value
    }
    const pending = inflight.get(key)
    if (pending) return pending
    const p = send(method, params)
      .then((value) => {
        if (ttl) {
          recent.set(key, { at: now(), value })
          if (recent.size > 200) recent.delete(recent.keys().next().value as string)
        }
        return value
      })
      .finally(() => inflight.delete(key))
    inflight.set(key, p)
    return p
  }

  async function send(method: string, params: unknown): Promise<unknown> {
    let attempts = 0
    // Endpoints in the order to try: the current one first (a pinned primary is always the first), then the others that are not
    // resting, then resting ones soonest first.
    const from = opts.pinFirst ? 0 : opts.rotate ? turn++ % endpoints.length : current
    const order = endpoints.map((_, i) => (from + i) % endpoints.length).map((i) => endpoints[i])
    const oldest = logsFrom(method, params)
    const usable = (e: Endpoint) => (e.skip.get(method) ?? 0) <= now() && (oldest === null || oldest >= e.earliest)
    const ready = order.filter((e) => e.restUntil <= now() && usable(e))
    const resting = order.filter((e) => e.restUntil > now() && usable(e)).sort((a, b) => a.restUntil - b.restUntil)
    // Endpoints whose plan refuses this method come last, as a last resort when nothing else answers.
    const tries = [...ready, ...resting, ...order.filter((e) => !usable(e))]
    let last: unknown = new Error('no RPC endpoint answered')
    for (const e of tries) {
      try {
        attempts += 1
        const out = await once(e, method, params)
        if (out.error) {
          if (isPlanLimit(out.error) && method !== 'eth_sendRawTransaction') {
            // A node that prunes history still serves recent blocks: only log queries that old are kept from it.
            const text = out.error.message ?? ''
            if (oldest !== null && PRUNED_TEXT.test(text)) e.earliest = Math.max(oldest + 1, Number(EARLIEST_TEXT.exec(text)?.[1]) || 0)
            else e.skip.set(method, now() + SKIP_METHOD_MS)
            failovers += 1
            last = Object.assign(new Error(out.error.message ?? 'RPC error'), { code: out.error.code, data: out.error.data })
            continue
          }
          // The HTTP status counts too (a provider's own wording for "too many requests" varies), except for a revert, which
          // some nodes send with a 500 and which every endpoint would answer the same way.
          const revert = out.error.code === 3 || /revert/i.test(out.error.message ?? '')
          if (isTransient(out.error, revert ? null : out.status)) {
            rest(e)
            failovers += 1
            last = Object.assign(new Error(out.error.message ?? 'RPC error'), { code: out.error.code, data: out.error.data })
            continue
          }
          // The same signed transaction reached a second endpoint after the first one timed out: it landed.
          if (method === 'eth_sendRawTransaction' && attempts > 1 && ALREADY_SENT.test(out.error.message ?? '') && typeof (params as unknown[])?.[0] === 'string') {
            return keccak256((params as Hex[])[0])
          }
          // The caller's answer (a revert, a bad request): not a reason to ask another endpoint.
          e.failures = 0
          e.lastOkAt = now()
          throw Object.assign(new Error(out.error.message ?? 'RPC error'), { code: out.error.code, data: out.error.data, rpcAnswer: true })
        }
        if (isTransient(null, out.status)) {
          rest(e)
          failovers += 1
          last = Object.assign(new Error(`RPC endpoint answered HTTP ${out.status}`), { code: -32005 })
          continue
        }
        e.failures = 0
        e.lastOkAt = now()
        if (e !== endpoints[current]) current = endpoints.indexOf(e)
        return out.result
      } catch (err) {
        if ((err as { rpcAnswer?: boolean }).rpcAnswer) throw err
        // Timeout or network error: the endpoint rests and the next one is tried.
        rest(e)
        failovers += 1
        last = err
      }
    }
    throw last
  }

  return {
    request,
    stats: () => ({
      name: opts.name ?? '',
      failovers,
      endpoints: endpoints.map((e) => ({ url: e.url.replace(/\/\/([^/@]+@)?([^/]+).*/, '//$2'), requests: e.requests, limited: e.limited, resting: e.restUntil > now(), failures: e.failures, lastFailAt: e.lastFailAt, lastOkAt: e.lastOkAt })),
    }),
  }
}

/** A stable small number from a name, so "keeper@arc" and "indexer@arc" start at different endpoints. */
export function spreadStart(name: string): number {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h
}

const pools: RpcPool[] = []

/** All pools made by this process, for the metrics page. */
export function rpcPoolStats() {
  return pools.map((p) => p.stats())
}

/** True when the URL is one the operator named as primary, so every process tries it first. */
const isPrimary = (url: string | undefined, env: Record<string, string | undefined> = process.env): boolean =>
  Boolean(url) && env.RPC_PRIMARY_URL_Arc?.trim() === url

/** A viem transport over a pool. One URL still works (it just has nothing to fail over to). */
export function makePool(urls: readonly string[], name: string, opts: PoolOptions = {}): RpcPool {
  const pool = createRpcPool(urls, { start: spreadStart(name), name, pinFirst: isPrimary(urls[0]), ...opts })
  pools.push(pool)
  return pool
}

export function poolTransport(urls: readonly string[], name: string, opts: PoolOptions = {}): Transport {
  const pool = makePool(urls, name, opts)
  // retryCount 0: the pool already moves a refused request to the next endpoint, so viem must not repeat it on the same one.
  return custom({ request: pool.request as never }, { retryCount: 0 })
}
