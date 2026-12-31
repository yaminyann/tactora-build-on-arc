/**
 * Quote gateway: asks every configured aggregator in parallel, ranks the answers by guaranteed
 * output net of gas, and degrades gracefully. A provider that keeps failing is skipped for a
 * cooldown (circuit breaker); a slow one is cut off by a timeout; each provider has its own
 * request budget so one noisy caller cannot burn a paid API key or a free tier.
 */
import { RateLimiter } from '../scale'
import type { GatewayQuote, GatewayRequest, Outcome, ProviderOutcome, QuoteKind, QuoteProvider } from './types'

export interface GatewayOptions {
  timeoutMs?: number
  /** Consecutive failures that open a provider's breaker. */
  breakerThreshold?: number
  breakerCooldownMs?: number
  /** Upstream requests per provider per minute. */
  budgetPerMin?: number
  /** USDC on the chain, used to subtract gas when the buy token is USDC. */
  usdc?: Readonly<Record<number, string>>
  /** Optional eth_call check of firm quotes. Failing quotes are demoted, never trusted. */
  simulate?: (req: GatewayRequest, quote: GatewayQuote) => Promise<'ok' | 'failed' | 'skipped'>
  now?: () => number
}

interface Breaker {
  fails: number
  openUntil: number
}

export interface GatewayResult {
  ranked: GatewayQuote[]
  outcomes: ProviderOutcome[]
  /** First provider error, kept so callers can surface a real reason when nothing answered. */
  firstError?: { status: number; code: string; message: string }
  /** Providers left out because none of their routers passed `allowTarget`. */
  unlisted: string[]
}

export interface RankOptions {
  simulate?: boolean
  /** Ask only this provider (the route a user already approved). */
  provider?: string
  /** Ask only providers with a router this accepts (the keeper: routers the orders contract allows). */
  allowTarget?: (to: string) => Promise<boolean>
}

export interface WireResponse {
  status: number
  body: unknown
}

const NATIVE_PER_USDC_UNIT = 10n ** 12n

export class Gateway {
  private breakers = new Map<string, Breaker>()
  private budgets = new Map<string, RateLimiter>()
  private opts: Required<Pick<GatewayOptions, 'timeoutMs' | 'breakerThreshold' | 'breakerCooldownMs' | 'budgetPerMin'>> & GatewayOptions

  constructor(
    readonly providers: readonly QuoteProvider[],
    opts: GatewayOptions = {},
  ) {
    this.opts = { timeoutMs: 4000, breakerThreshold: 3, breakerCooldownMs: 30_000, budgetPerMin: 600, ...opts }
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now()
  }

  /** Operator view of each provider for /health and metrics. */
  status() {
    const now = this.now()
    return this.providers.map((p) => {
      const b = this.breakers.get(p.id)
      return { id: p.id, configured: p.configured(), breaker: b && b.openUntil > now ? 'open' : 'closed', consecutiveFailures: b?.fails ?? 0 }
    })
  }

  /** True when at least one configured provider can quote on this chain. */
  supportsChain(chainId: number): boolean {
    return this.providers.some((p) => p.configured() && p.supports(chainId))
  }

  get configured(): boolean {
    return this.providers.some((p) => p.configured())
  }

  private breakerOpen(id: string): boolean {
    const b = this.breakers.get(id)
    return Boolean(b && b.openUntil > this.now())
  }

  private recordSuccess(id: string) {
    this.breakers.delete(id)
  }

  private recordFailure(id: string) {
    const b = this.breakers.get(id) ?? { fails: 0, openUntil: 0 }
    b.fails += 1
    // After the cooldown the next request is a half-open probe: one more failure re-opens immediately.
    if (b.fails >= this.opts.breakerThreshold) b.openUntil = this.now() + this.opts.breakerCooldownMs
    this.breakers.set(id, b)
  }

  private budget(p: QuoteProvider): RateLimiter {
    let r = this.budgets.get(p.id)
    if (!r) {
      r = new RateLimiter(p.budget?.max ?? this.opts.budgetPerMin, p.budget?.windowMs ?? 60_000)
      this.budgets.set(p.id, r)
    }
    return r
  }

  /**
   * Score used for ranking: guaranteed output, minus gas. Gas is paid in USDC, so it is counted when USDC is one side of the
   * swap (converted at the quote's own rate when USDC is sold); between two other tokens there is no rate to use.
   */
  score(req: GatewayRequest, q: GatewayQuote): bigint {
    const usdc = this.opts.usdc?.[req.chainId]?.toLowerCase()
    let s = q.minBuyAmount
    if (!usdc || q.networkFeeNative === null) return s
    const gas = q.networkFeeNative / NATIVE_PER_USDC_UNIT
    if (req.buyToken.toLowerCase() === usdc) s -= gas
    else if (req.sellToken.toLowerCase() === usdc && q.sellAmount > 0n) s -= (gas * q.buyAmount) / q.sellAmount
    return s
  }

  /** The providers to ask: all of them, or only the one named, or only those whose router `allowTarget` accepts. */
  private async candidates(chainId: number, opts: RankOptions): Promise<{ list: readonly QuoteProvider[]; unlisted: string[] }> {
    let list: readonly QuoteProvider[] = opts.provider ? this.providers.filter((p) => p.id === opts.provider) : this.providers
    const allow = opts.allowTarget
    if (!allow) return { list, unlisted: [] }
    const listed = await Promise.all(
      list.map(async (p) => {
        const routers = p.routers?.(chainId)
        if (!routers) return true
        for (const r of routers) if (await allow(r)) return true
        return false
      }),
    )
    const unlisted = list.filter((_, i) => !listed[i]).map((p) => p.id)
    return { list: list.filter((_, i) => listed[i]), unlisted }
  }

  /**
   * `simulate: false` skips the eth_call check. Keepers use it because their taker is the orders contract,
   * which only holds an approval inside `execute`, so a standalone call would always look like a failure.
   */
  async rank(kind: QuoteKind, req: GatewayRequest, opts: RankOptions = {}): Promise<GatewayResult> {
    const outcomes: ProviderOutcome[] = []
    const quotes: GatewayQuote[] = []
    let firstError: GatewayResult['firstError']
    const { list, unlisted } = await this.candidates(req.chainId, opts)

    await Promise.all(
      list.map(async (p) => {
        const started = this.now()
        const done = (outcome: Outcome, code?: string) => outcomes.push({ provider: p.id, outcome, ms: this.now() - started, code })
        if (!p.configured()) return done('unconfigured')
        if (!p.supports(req.chainId)) return done('unsupported')
        if (p.eligible && !p.eligible(kind, req)) return done('ineligible')
        if (this.breakerOpen(p.id)) return done('breaker_open')
        if (!this.budget(p).allow('all')) return done('budget')

        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs)
        try {
          // The signal cancels the provider's HTTP calls; the race also bounds work that ignores it
          // (for example an RPC read), so no provider can hold the response past the timeout.
          const res = await Promise.race([
            p.fetch(kind, req, ctrl.signal),
            new Promise<never>((_resolve, reject) => ctrl.signal.addEventListener('abort', () => reject(new Error('timeout')))),
          ])
          if (res.kind === 'quote') {
            this.recordSuccess(p.id)
            quotes.push(res.quote)
            done('quote')
          } else if (res.kind === 'no_liquidity') {
            // The provider answered correctly; this is not a health problem.
            this.recordSuccess(p.id)
            done('no_liquidity')
          } else {
            if (res.retryable) this.recordFailure(p.id)
            firstError ??= { status: res.status, code: res.code, message: res.message }
            done('error', res.code)
          }
        } catch {
          this.recordFailure(p.id)
          const timedOut = ctrl.signal.aborted
          firstError ??= { status: 504, code: timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE', message: `${p.id} did not answer.` }
          done(timedOut ? 'timeout' : 'error', timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE')
        } finally {
          clearTimeout(timer)
        }
      }),
    )

    // Only firm quotes carry calldata worth checking.
    if (kind === 'quote' && this.opts.simulate && opts.simulate !== false) {
      await Promise.all(
        quotes.map(async (q) => {
          if (!q.transaction || q.allowance) return void (q.simulation = 'skipped')
          q.simulation = await this.opts.simulate!(req, q).catch(() => 'skipped' as const)
        }),
      )
    }

    const failedSim = (q: GatewayQuote) => (q.simulation === 'failed' ? 1 : 0)
    const ranked = quotes.sort((a, b) => {
      if (failedSim(a) !== failedSim(b)) return failedSim(a) - failedSim(b)
      const sa = this.score(req, a)
      const sb = this.score(req, b)
      if (sa !== sb) return sa > sb ? -1 : 1
      return a.provider < b.provider ? -1 : 1
    })
    return { ranked, outcomes: outcomes.sort((a, b) => (a.provider < b.provider ? -1 : 1)), firstError, unlisted }
  }

  /** The ids a request may name with `provider`. */
  ids(): string[] {
    return this.providers.map((p) => p.id)
  }

  /** Best answer in the wire format the frontend already understands, plus the alternatives considered. */
  async best(kind: QuoteKind, req: GatewayRequest, opts: Pick<RankOptions, 'provider'> = {}): Promise<WireResponse> {
    if (!this.configured) {
      return { status: 503, body: { error: { code: 'NO_PROVIDER_CONFIGURED', message: 'No quote provider is configured on the server.' } } }
    }
    const { ranked, outcomes, firstError } = await this.rank(kind, req, opts)
    const best = ranked[0]
    if (!best) {
      const answered = outcomes.some((o) => o.outcome === 'no_liquidity')
      if (answered || !firstError) return { status: 200, body: { liquidityAvailable: false, providers: outcomes } }
      return { status: firstError.status >= 400 ? firstError.status : 502, body: { error: { code: firstError.code, message: firstError.message } } }
    }
    return { status: 200, body: toWire(kind, req, best, ranked, outcomes) }
  }
}

/**
 * Neutral address used for cacheable /price lookups. The real taker only matters for the allowance, which is added afterwards.
 * It must be above 0x...ffff: 0x refuses lower addresses (so the plain 0x...dEaD burn address drops it from every preview).
 */
export const NEUTRAL_TAKER = '0x000000000000000000000000000000000001DEAd'

export type AllowanceRead = (chainId: number, token: string, owner: string, spender: string) => Promise<bigint | null>

/**
 * Re-targets a cached, taker-less price response at one wallet: sets `issues.allowance` from the
 * wallet's real allowance for the quoted spender. An unreadable allowance counts as zero, so the UI
 * asks for an exact approval rather than sending a swap that would revert.
 */
export async function withTakerAllowance(res: WireResponse, req: GatewayRequest, read: AllowanceRead): Promise<WireResponse> {
  const body = res.body as { liquidityAvailable?: boolean; spender?: string | null; sellAmount?: string; issues?: unknown } | undefined
  if (res.status !== 200 || !body?.liquidityAvailable || !body.spender || !body.sellAmount) return res
  const actual = (await read(req.chainId, req.sellToken, req.taker, body.spender).catch(() => null)) ?? 0n
  const insufficient = actual < BigInt(body.sellAmount)
  return { status: res.status, body: { ...body, issues: { allowance: insufficient ? { spender: body.spender, actual: actual.toString() } : null } } }
}

export function toWire(kind: QuoteKind, req: GatewayRequest, best: GatewayQuote, ranked: readonly GatewayQuote[], outcomes: readonly ProviderOutcome[]) {
  return {
    liquidityAvailable: true,
    provider: best.provider,
    sellToken: req.sellToken,
    buyToken: req.buyToken,
    sellAmount: best.sellAmount.toString(),
    buyAmount: best.buyAmount.toString(),
    minBuyAmount: best.minBuyAmount.toString(),
    route: best.route,
    issues: { allowance: best.allowance ? { spender: best.allowance.spender, actual: best.allowance.actual.toString() } : null },
    totalNetworkFee: best.networkFeeNative === null ? null : best.networkFeeNative.toString(),
    spender: best.spender ?? best.allowance?.spender ?? null,
    simulation: best.simulation,
    platformFee: best.platformFee ? { bps: best.platformFee.bps, amount: best.platformFee.amount.toString() } : null,
    transaction:
      kind === 'quote' && best.transaction
        ? { to: best.transaction.to, data: best.transaction.data, value: best.transaction.value.toString(), gas: best.transaction.gas === null ? null : best.transaction.gas.toString() }
        : undefined,
    alternatives: ranked.map((q) => ({ provider: q.provider, buyAmount: q.buyAmount.toString(), minBuyAmount: q.minBuyAmount.toString(), simulation: q.simulation })),
    providers: outcomes,
  }
}
