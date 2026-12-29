/**
 * OpenOcean provider (keyless, about 2 requests a second). Checked against Arc on 2026-12-29:
 *   GET https://open-api.openocean.finance/v4/5042/swap?inTokenAddress&outTokenAddress&amountDecimals&gasPriceDecimals&slippage&account
 * Its `outAmount` is about 0.1% above what arrives (the difference above `guaranteedAmount` stays with OpenOcean), so the
 * guaranteed figure from the calldata is what is quoted. Its referrer fee comes out of the input only and OpenOcean keeps 20%
 * of it, so it takes the platform fee only when USDC is sold.
 */
import { OPENOCEAN_ROUTER } from '../../src/trading/routers'
import { feeSide } from './fee'
import { DEFAULT_GAS_PRICE, err, httpError, oneStep, routerQuote, type RouterDeps } from './routerQuote'
import type { GatewayRequest, ProviderResult, QuoteKind, QuoteProvider } from './types'

const BASE = 'https://open-api.openocean.finance/v4'
/** Measured on Arc: 450k to 580k gas. The API's own estimate is often half of that. */
const MIN_GAS = 500_000n

export interface OpenOceanOptions extends RouterDeps {
  /** Only use providers that pay the whole platform fee (OpenOcean keeps a share of it). */
  fullShareOnly?: boolean
}

interface SwapBody {
  code?: number
  error?: string
  errorMsg?: string
  data?: { to?: string; data?: string; value?: string; outAmount?: string; estimatedGas?: string | number }
}

export function createOpenOceanProvider(opts: OpenOceanOptions = {}): QuoteProvider {
  const doFetch = opts.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init))
  return {
    id: 'openocean',
    configured: () => true,
    supports: (chainId) => chainId === 5042,
    eligible(_kind: QuoteKind, req: GatewayRequest) {
      const side = req.fee ? feeSide(req.sellToken, req.buyToken) : null
      return side === null || (side === 'sell' && !opts.fullShareOnly)
    },
    budget: { max: 100, windowMs: 60_000 },
    routers: () => [OPENOCEAN_ROUTER],
    async fetch(kind: QuoteKind, req: GatewayRequest, signal: AbortSignal): Promise<ProviderResult> {
      const gasPrice = (await opts.gasPrice?.().catch(() => null)) ?? DEFAULT_GAS_PRICE
      const qs = new URLSearchParams({
        inTokenAddress: req.sellToken,
        outTokenAddress: req.buyToken,
        amountDecimals: req.sellAmount,
        gasPriceDecimals: gasPrice.toString(),
        // Percent, not less than the 0.05% the API takes.
        slippage: String(Math.max(req.slippageBps, 5) / 100),
        account: req.taker,
      })
      if (req.fee && feeSide(req.sellToken, req.buyToken) === 'sell') {
        qs.set('referrer', req.fee.recipient)
        qs.set('referrerFee', String(req.fee.bps / 100))
      }
      const res = await doFetch(`${BASE}/${req.chainId}/swap?${qs}`, { signal, headers: { accept: 'application/json' } })
      const body = (await res.json().catch(() => ({}))) as SwapBody
      const why = body.errorMsg ?? body.error
      if (res.status !== 200) return httpError('openocean', res.status, why ?? 'OpenOcean request failed.')
      // Errors come back with HTTP 200 and their own code; an unknown token or no pool is simply no route.
      if (body.code !== 200) {
        if (/liquidity|no.*route|token/i.test(why ?? '')) return { kind: 'no_liquidity' }
        return err(502, 'OPENOCEAN_ERROR', why ?? 'OpenOcean request failed.', body.code === 429 || (body.code ?? 0) >= 500)
      }
      const d = body.data
      if (!d?.to || !d.data || !d.outAmount) return err(502, 'MALFORMED_RESPONSE', 'OpenOcean returned an incomplete swap.', true)
      const estimate = d.estimatedGas ? BigInt(Math.floor(Number(d.estimatedGas))) : 0n
      return routerQuote(
        'openocean',
        OPENOCEAN_ROUTER,
        kind,
        req,
        { to: d.to, data: d.data, value: d.value, expected: BigInt(d.outAmount), gas: estimate > MIN_GAS ? estimate : MIN_GAS, route: oneStep(req, 'OpenOcean') },
        opts,
      )
    },
  }
}
