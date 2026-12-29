/**
 * What the OpenOcean, LI.FI and SushiSwap providers share: the calldata each service returns is read with the same rules the
 * browser applies (src/trading/routers.ts) before it becomes a quote, so nothing the browser would refuse is ever offered,
 * and the figures shown (expected and minimum output) are the ones the calldata itself carries.
 */
import type { Address, Hex } from 'viem'
import { minimumFloor, readRouterSwap, routerSwapProblem } from '../../src/trading/routers'
import { feeAmount, feeOnNetOutput, feeSide } from './fee'
import type { GatewayQuote, GatewayRequest, ProviderResult, QuoteKind, RouteFill } from './types'

export type AllowanceReader = (chainId: number, token: string, owner: string, spender: string) => Promise<bigint | null>
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>
/** Arc's gas price in the 18-decimal native (USDC) view. */
export type GasPrice = () => Promise<bigint>

/** Arc's gas price on 2026-12-29, used when nothing better is given. */
export const DEFAULT_GAS_PRICE = 25_000_000_000n

export interface RouterDeps {
  readAllowance?: AllowanceReader
  gasPrice?: GasPrice
  fetchFn?: Fetch
}

export interface RouterAnswer {
  to: string
  data: string
  value?: string | number | null
  /** What the service says arrives, after any fee it takes. */
  expected: bigint
  /** Gas for ranking and the network fee row. */
  gas: bigint | null
  route: RouteFill[]
}

export function err(status: number, code: string, message: string, retryable = false): ProviderResult {
  return { kind: 'error', status, code, message, retryable }
}

/** An upstream HTTP failure: rate limits and server errors count against the provider's health. */
export function httpError(provider: string, status: number, message: string): ProviderResult {
  return err(status >= 400 ? status : 502, `${provider.toUpperCase()}_ERROR`, message, status === 429 || status >= 500 || status < 400)
}

export function oneStep(req: GatewayRequest, source: string): RouteFill[] {
  return [{ from: req.sellToken, to: req.buyToken, source, proportionBps: '10000' }]
}

export async function routerQuote(provider: string, router: Address, kind: QuoteKind, req: GatewayRequest, answer: RouterAnswer, deps: RouterDeps): Promise<ProviderResult> {
  if (answer.to.toLowerCase() !== router.toLowerCase()) return err(502, 'UNTRUSTED_ROUTER', `${provider} returned an unexpected router ${answer.to}; refusing it.`)
  if (BigInt(answer.value || 0) !== 0n) return err(502, 'UNTRUSTED_VALUE', `${provider} asked for native value; refusing it.`)
  const read = readRouterSwap(answer.to, answer.data as Hex)
  if (!read?.ok) return err(502, 'UNSAFE_CALLDATA', `${provider}: ${read?.why ?? 'unreadable calldata'}.`)
  const swap = read.swap
  const sellAmount = BigInt(req.sellAmount)
  const problem = routerSwapProblem(swap, { sellToken: req.sellToken, buyToken: req.buyToken, sellAmount, taker: req.taker })
  if (problem) return err(502, 'UNSAFE_CALLDATA', `${provider}: ${problem}.`)
  const expected = swap.guaranteedAmount !== undefined && swap.guaranteedAmount < answer.expected ? swap.guaranteedAmount : answer.expected
  if (swap.minBuyAmount <= 0n || swap.minBuyAmount < minimumFloor(expected, req.slippageBps)) return err(502, 'LOOSE_MINIMUM', `${provider} would accept far less than the slippage allows; refusing it.`)

  let allowance: GatewayQuote['allowance'] = null
  if (deps.readAllowance) {
    const actual = await deps.readAllowance(req.chainId, req.sellToken, req.taker, router).catch(() => null)
    // An unreadable allowance counts as none, so the app asks for an exact approval instead of sending a swap that reverts.
    if (actual === null || actual < sellAmount) allowance = { spender: router, actual: actual ?? 0n }
  }

  const gasPrice = answer.gas === null ? 0n : ((await deps.gasPrice?.().catch(() => null)) ?? DEFAULT_GAS_PRICE)
  const side = req.fee ? feeSide(req.sellToken, req.buyToken) : null
  const value = 0n
  return {
    kind: 'quote',
    quote: {
      provider,
      sellAmount,
      buyAmount: expected,
      minBuyAmount: swap.minBuyAmount,
      route: answer.route,
      networkFeeNative: answer.gas === null ? null : answer.gas * gasPrice,
      allowance,
      spender: router,
      platformFee: req.fee && side ? { bps: req.fee.bps, recipient: req.fee.recipient, amount: side === 'sell' ? feeAmount(sellAmount, req.fee.bps) : feeOnNetOutput(expected, req.fee.bps) } : undefined,
      transaction: kind === 'quote' ? { to: router, data: answer.data, value, gas: answer.gas } : undefined,
    },
  }
}
