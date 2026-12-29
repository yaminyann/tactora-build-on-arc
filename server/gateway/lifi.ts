/**
 * LI.FI provider. Checked against Arc on 2026-12-29:
 *   GET https://li.quest/v1/quote?fromChain=5042&toChain=5042&fromToken&toToken&fromAmount&fromAddress&slippage
 * Keyless it allows about 75 quotes in two hours, so without LIFI_API_KEY it is asked only for the firm quote of a swap being
 * made, never for the previews. Its quotes include LI.FI's own 0.25% fee. A platform fee needs LI.FI's own integrator setup
 * with its own wallet, so swaps that carry one are not sent to it.
 */
import { LIFI_DIAMOND } from '../../src/trading/routers'
import { feeSide } from './fee'
import { err, httpError, routerQuote, type RouterDeps } from './routerQuote'
import type { GatewayRequest, ProviderResult, QuoteKind, QuoteProvider, RouteFill } from './types'

const BASE = 'https://li.quest/v1/quote'

export interface LifiOptions extends RouterDeps {
  apiKey?: string
  /** Optional integrator name registered with LI.FI. */
  integrator?: string
}

interface QuoteBody {
  code?: number
  message?: string
  estimate?: { toAmount?: string; gasCosts?: { estimate?: string }[] }
  includedSteps?: { type?: string; toolDetails?: { name?: string } }[]
  transactionRequest?: { to?: string; data?: string; value?: string }
}

/** LI.FI's codes for "no route" and "token not supported". */
const NO_ROUTE_CODES = new Set([1002, 1011])

export function createLifiProvider(opts: LifiOptions = {}): QuoteProvider {
  const doFetch = opts.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init))
  const apiKey = opts.apiKey?.trim() || undefined
  return {
    id: 'lifi',
    configured: () => true,
    supports: (chainId) => chainId === 5042,
    eligible(kind: QuoteKind, req: GatewayRequest) {
      if (req.fee && feeSide(req.sellToken, req.buyToken)) return false
      return kind === 'quote' || Boolean(apiKey)
    },
    budget: apiKey ? { max: 90, windowMs: 60_000 } : { max: 60, windowMs: 2 * 60 * 60_000 },
    routers: () => [LIFI_DIAMOND],
    async fetch(kind: QuoteKind, req: GatewayRequest, signal: AbortSignal): Promise<ProviderResult> {
      const qs = new URLSearchParams({
        fromChain: String(req.chainId),
        toChain: String(req.chainId),
        fromToken: req.sellToken,
        toToken: req.buyToken,
        fromAmount: req.sellAmount,
        fromAddress: req.taker,
        toAddress: req.taker,
        slippage: String(Math.max(req.slippageBps, 1) / 10_000),
      })
      if (opts.integrator) qs.set('integrator', opts.integrator)
      const headers: Record<string, string> = { accept: 'application/json' }
      if (apiKey) headers['x-lifi-api-key'] = apiKey
      const res = await doFetch(`${BASE}?${qs}`, { signal, headers })
      const body = (await res.json().catch(() => ({}))) as QuoteBody
      if (res.status !== 200) {
        if (body.code !== undefined && NO_ROUTE_CODES.has(body.code)) return { kind: 'no_liquidity' }
        return httpError('lifi', res.status, body.message ?? 'LI.FI request failed.')
      }
      const tx = body.transactionRequest
      if (!tx?.to || !tx.data || !body.estimate?.toAmount) return err(502, 'MALFORMED_RESPONSE', 'LI.FI returned an incomplete quote.', true)
      const gas = body.estimate.gasCosts?.[0]?.estimate
      const names = (body.includedSteps ?? []).filter((s) => s.type === 'swap' || s.type === 'cross').map((s) => s.toolDetails?.name).filter((n): n is string => Boolean(n))
      const route: RouteFill[] = (names.length ? names : ['LI.FI']).map((source) => ({ from: req.sellToken, to: req.buyToken, source, proportionBps: '10000' }))
      return routerQuote(
        'lifi',
        LIFI_DIAMOND,
        kind,
        req,
        { to: tx.to, data: tx.data, value: tx.value, expected: BigInt(body.estimate.toAmount), gas: gas ? BigInt(gas) : null, route },
        opts,
      )
    },
  }
}
