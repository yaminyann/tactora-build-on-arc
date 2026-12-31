/**
 * Read-only JSON-RPC proxy for the browser (POST /rpc/<network>).
 *
 * Why: every visitor reading the same oracle price or order table would otherwise cost the RPC provider one request each, and
 * a provider key cannot be put in the browser. Here the visitors share answers (a value is fetched once per few hundred
 * milliseconds and reused by everyone, across API replicas when Redis is on), the provider list and keys stay on the server,
 * and a refused provider is handled by the pool (server/rpc-pool.ts) instead of by every visitor.
 *
 * What it is not: a general node. Only the read methods the app uses are allowed. Sending a transaction, subscriptions, debug
 * and trace methods, and anything that signs are refused, so it cannot be used to spend or to scan the chain. The wallet sends
 * transactions through its own connection.
 */
import { TtlCache } from './scale'
import { redactSecrets } from './security'

/** Methods the proxy forwards, and how long an answer is shared (ms). 0 = forwarded, never shared. */
export const RPC_METHODS: Readonly<Record<string, number>> = {
  eth_chainId: 3_600_000,
  net_version: 3_600_000,
  eth_blockNumber: 700,
  eth_gasPrice: 2_000,
  eth_maxPriorityFeePerGas: 2_000,
  eth_feeHistory: 2_000,
  eth_getBalance: 1_500,
  eth_getCode: 60_000,
  eth_call: 1_500,
  eth_estimateGas: 2_000,
  eth_getLogs: 3_000,
  eth_getBlockByNumber: 1_000,
  eth_getTransactionReceipt: 2_000,
  eth_getTransactionByHash: 2_000,
  eth_getStorageAt: 2_000,
  eth_getTransactionCount: 0,
}

export const MAX_BATCH = 50
export const MAX_BODY_CHARS = 200_000
/** Public endpoints refuse log ranges above 10,000 blocks; the proxy refuses them earlier and says so. */
export const MAX_LOG_RANGE = 10_000
/** A log filter may name a few contracts, not a list long enough to be a scan. */
export const MAX_LOG_ADDRESSES = 10

export interface RpcRequestLike {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

export interface RpcReply {
  jsonrpc: '2.0'
  id: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export type Forward = (method: string, params: unknown) => Promise<unknown>

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
/** A block number as a hex quantity (up to 64 bits). */
const HEXNUM = /^0x[0-9a-fA-F]{1,16}$/

/**
 * The block bounds of a log filter: a number where it is known, null for "the latest block", undefined when a bound is not
 * something the proxy accepts. Only block numbers, "earliest" and "latest" are accepted: the app sends numbers, and "safe",
 * "finalized" and "pending" cannot be turned into a range without asking the chain.
 */
function logBounds(f: { fromBlock?: unknown; toBlock?: unknown }): { from: bigint | null; to: bigint | null } | undefined {
  const one = (v: unknown): bigint | null | undefined => {
    if (v === undefined || v === 'latest') return null
    if (v === 'earliest') return 0n
    return typeof v === 'string' && HEXNUM.test(v) ? BigInt(v) : undefined
  }
  const from = one(f.fromBlock)
  const to = one(f.toBlock)
  return from === undefined || to === undefined ? undefined : { from, to }
}

const rangeRefusal = { code: -32012, message: `log range is limited to ${MAX_LOG_RANGE} blocks` }

/**
 * A log query that starts at a known block and runs to the latest one is a range only once the chain head is known. Pure: the
 * caller reads the head (through the shared cache) and asks. Null when the query is fine or needs no head.
 */
export function logRangeAgainstHead(r: RpcRequestLike, head: bigint): { code: number; message: string } | null {
  if (r.method !== 'eth_getLogs' || !Array.isArray(r.params)) return null
  const b = logBounds((r.params[0] ?? {}) as { fromBlock?: unknown; toBlock?: unknown })
  if (!b || b.from === null || b.to !== null) return null
  return head - b.from > BigInt(MAX_LOG_RANGE) ? rangeRefusal : null
}

/** True when the answer to "how wide is this log query" depends on the chain head. */
export function logRangeNeedsHead(r: RpcRequestLike): boolean {
  if (r.method !== 'eth_getLogs' || !Array.isArray(r.params)) return false
  const b = logBounds((r.params[0] ?? {}) as { fromBlock?: unknown; toBlock?: unknown })
  return Boolean(b && b.from !== null && b.to === null)
}

const fail = (id: unknown, code: number, message: string): RpcReply => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

/** Why this request may not be forwarded, or null when it is fine. */
export function refuse(r: RpcRequestLike): { code: number; message: string } | null {
  if (typeof r.method !== 'string') return { code: -32600, message: 'method must be a string' }
  if (!(r.method in RPC_METHODS)) return { code: -32601, message: `${r.method} is not available through this proxy (read methods only)` }
  const params = r.params === undefined ? [] : r.params
  if (!Array.isArray(params) || params.length > 4) return { code: -32602, message: 'params must be an array of at most 4 items' }
  if (r.method === 'eth_call' || r.method === 'eth_estimateGas') {
    const tx = params[0] as { to?: unknown; data?: unknown } | undefined
    if (typeof tx !== 'object' || tx === null) return { code: -32602, message: 'a call object is required' }
    if (typeof tx.to !== 'string' || !ADDRESS.test(tx.to)) return { code: -32602, message: 'the call needs a "to" address' }
    if (tx.data !== undefined && (typeof tx.data !== 'string' || tx.data.length > 40_000)) return { code: -32602, message: 'call data is too large' }
  }
  if (r.method === 'eth_getLogs') {
    const f = params[0] as { address?: unknown; fromBlock?: unknown; toBlock?: unknown } | undefined
    if (typeof f !== 'object' || f === null) return { code: -32602, message: 'a filter object is required' }
    // A log query across every contract is a scan of the chain, not something the app needs. null and an empty list mean "any address".
    if (f.address === undefined || f.address === null || (Array.isArray(f.address) && f.address.length === 0)) return { code: -32602, message: 'a log filter needs an address' }
    const addresses = Array.isArray(f.address) ? f.address : [f.address]
    if (addresses.length > MAX_LOG_ADDRESSES || addresses.some((a) => typeof a !== 'string' || !ADDRESS.test(a))) {
      return { code: -32602, message: `address must be a contract address or a list of at most ${MAX_LOG_ADDRESSES}` }
    }
    const b = logBounds(f)
    if (!b) return { code: -32602, message: 'fromBlock and toBlock must be hex block numbers, "earliest" or "latest"' }
    // Both ends known: the width is known. An open end ("latest") is checked in RpcProxy once the chain head is known.
    if (b.from !== null && b.to !== null && b.to - b.from > BigInt(MAX_LOG_RANGE)) return rangeRefusal
  }
  return null
}

export class RpcProxy {
  private caches = new Map<number, TtlCache<unknown>>()

  constructor(
    private forward: Forward,
    private sharedName = 'rpc',
  ) {}

  /** One cache per lifetime; the Redis tier (when on) is keyed by lifetime and request, so API replicas share answers. */
  private cacheFor(ttl: number): TtlCache<unknown> {
    let c = this.caches.get(ttl)
    if (!c) {
      c = new TtlCache<unknown>(ttl, 2_000, `${this.sharedName}:${ttl}`)
      this.caches.set(ttl, c)
    }
    return c
  }

  private async one(r: RpcRequestLike): Promise<RpcReply> {
    const bad = refuse(r)
    if (bad) return fail(r.id, bad.code, bad.message)
    const method = r.method as string
    const params = r.params === undefined ? [] : r.params
    const ttl = RPC_METHODS[method]
    try {
      // "From block N to latest" is as wide as the chain is long. The head comes through the same shared cache as eth_blockNumber,
      // so a visitor's wide query costs at most one cheap shared read, and it never reaches a provider that would answer it with a plan limit.
      if (logRangeNeedsHead(r)) {
        const raw = await this.cacheFor(RPC_METHODS.eth_blockNumber).get('eth_blockNumber[]', () => this.forward('eth_blockNumber', []))
        if (typeof raw !== 'string' || !HEXNUM.test(raw)) throw new Error('the chain head could not be read to check the log range')
        const head = BigInt(raw)
        const wide = logRangeAgainstHead(r, head)
        if (wide) return fail(r.id, wide.code, wide.message)
      }
      const result =
        ttl > 0
          ? await this.cacheFor(ttl).get(method + JSON.stringify(params), () => this.forward(method, params))
          : await this.forward(method, params)
      return { jsonrpc: '2.0', id: r.id ?? null, result }
    } catch (e) {
      const err = e as { code?: number; message?: string; data?: unknown }
      // An answer that is the caller's (a revert) keeps its code and data so the client can decode it.
      // A provider's own error text can name its URL, which carries the key of a paid endpoint.
      return { jsonrpc: '2.0', id: r.id ?? null, error: { code: typeof err.code === 'number' ? err.code : -32603, message: redactSecrets((err.message ?? 'upstream error').split('\n')[0]).slice(0, 300), ...(err.data !== undefined ? { data: err.data } : {}) } }
    }
  }

  /** A single request or a batch, in and out in the same shape. Never throws. */
  async handle(body: unknown): Promise<{ status: number; reply: RpcReply | RpcReply[] }> {
    if (Array.isArray(body)) {
      if (body.length === 0) return { status: 400, reply: fail(null, -32600, 'empty batch') }
      if (body.length > MAX_BATCH) return { status: 413, reply: fail(null, -32600, `a batch holds at most ${MAX_BATCH} requests`) }
      return { status: 200, reply: await Promise.all(body.map((r) => this.one((typeof r === 'object' && r !== null ? r : {}) as RpcRequestLike))) }
    }
    if (typeof body !== 'object' || body === null) return { status: 400, reply: fail(null, -32600, 'a JSON-RPC request object is required') }
    return { status: 200, reply: await this.one(body as RpcRequestLike) }
  }
}
