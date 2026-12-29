/**
 * SushiSwap provider (keyless). Checked against Arc on 2026-12-29:
 *   GET https://api.sushi.com/swap/v7/5042?tokenIn&tokenOut&amount&maxSlippage&sender[&fee&feeReceiver&feeBy]
 * Transactions go to RedSnwapper. With `feeBy=output` the response's `assumedAmountOut` is before the fee (the calldata's
 * minimum is after it), so the fee is taken off the figure shown. Sushi keeps 20% of an integrator fee.
 */
import { SUSHI_ROUTER } from '../../src/trading/routers'
import { feeSide } from './fee'
import { err, httpError, oneStep, routerQuote, type RouterDeps } from './routerQuote'
import type { GatewayRequest, ProviderResult, QuoteKind, QuoteProvider } from './types'

const BASE = 'https://api.sushi.com/swap/v7'
/** Measured on Arc: 180k to 250k gas. The API's `gasSpent` covers only its own steps. */
const TYPICAL_GAS = 250_000n

export interface SushiOptions extends RouterDeps {
  /** Only use providers that pay the whole platform fee (Sushi keeps a share of it). */
  fullShareOnly?: boolean
}

interface SwapBody {
  status?: 'Success' | 'Partial' | 'NoWay'
  assumedAmountOut?: string
  tx?: { to?: string; data?: string; value?: string }
  detail?: string
  title?: string
}

export function createSushiProvider(opts: SushiOptions = {}): QuoteProvider {
  const doFetch = opts.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init))
  return {
    id: 'sushi',
    configured: () => true,
    supports: (chainId) => chainId === 5042,
    eligible(_kind: QuoteKind, req: GatewayRequest) {
      return !(opts.fullShareOnly && req.fee && feeSide(req.sellToken, req.buyToken))
    },
    budget: { max: 100, windowMs: 60_000 },
    routers: () => [SUSHI_ROUTER],
    async fetch(kind: QuoteKind, req: GatewayRequest, signal: AbortSignal): Promise<ProviderResult> {
      const qs = new URLSearchParams({
        tokenIn: req.sellToken,
        tokenOut: req.buyToken,
        amount: req.sellAmount,
        maxSlippage: String(req.slippageBps / 10_000),
        sender: req.taker,
      })
      const side = req.fee ? feeSide(req.sellToken, req.buyToken) : null
      if (req.fee && side) {
        qs.set('fee', String(req.fee.bps / 10_000))
        qs.set('feeReceiver', req.fee.recipient)
        qs.set('feeBy', side === 'sell' ? 'input' : 'output')
      }
      const res = await doFetch(`${BASE}/${req.chainId}?${qs}`, { signal, headers: { accept: 'application/json' } })
      const body = (await res.json().catch(() => ({}))) as SwapBody
      // 422 is a token it does not know.
      if (res.status === 422) return { kind: 'no_liquidity' }
      if (res.status !== 200) return httpError('sushi', res.status, body.detail ?? body.title ?? 'SushiSwap request failed.')
      // A partial route would leave some of the money unswapped.
      if (body.status === 'NoWay' || body.status === 'Partial') return { kind: 'no_liquidity' }
      if (body.status !== 'Success' || !body.tx?.to || !body.tx.data || !body.assumedAmountOut) return err(502, 'MALFORMED_RESPONSE', 'SushiSwap returned an incomplete swap.', true)
      const assumed = BigInt(body.assumedAmountOut)
      const expected = req.fee && side === 'buy' ? (assumed * BigInt(10_000 - req.fee.bps)) / 10_000n : assumed
      return routerQuote(
        'sushi',
        SUSHI_ROUTER,
        kind,
        req,
        { to: body.tx.to, data: body.tx.data, value: body.tx.value, expected, gas: TYPICAL_GAS, route: oneStep(req, 'SushiSwap') },
        opts,
      )
    },
  }
}
