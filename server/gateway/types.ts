/** Shared shapes for the multi-aggregator quote gateway. */

export interface GatewayRequest {
  chainId: number
  sellToken: string
  buyToken: string
  /** Base units, decimal string. */
  sellAmount: string
  /** Address that holds the sell token and receives the output (the user, or the orders contract for keepers). */
  taker: string
  slippageBps: number
  /** Platform fee for this request. Set by the HTTP API for browser swaps; keepers never set it. */
  fee?: { bps: number; recipient: string }
}

export interface RouteFill {
  from: string
  to: string
  source: string
  proportionBps: string
}

export interface GatewayQuote {
  provider: string
  sellAmount: bigint
  buyAmount: bigint
  minBuyAmount: bigint
  route: RouteFill[]
  /** Network fee in the 18-decimal native (USDC) view, when the provider reports gas. */
  networkFeeNative: bigint | null
  /** Set only when the taker's allowance for `spender` is below the sell amount. */
  allowance: { spender: string; actual: bigint } | null
  /** Contract that must hold the sell-token allowance, independent of who the taker is. Lets /price be cached per pair instead of per wallet. */
  spender?: string | null
  /** Present for firm quotes only. */
  transaction?: { to: string; data: string; value: bigint; gas: bigint | null }
  /** Platform fee already deducted from this quote, in USDC base units (the fee is only ever taken in USDC). */
  platformFee?: { bps: number; recipient: string; amount: bigint }
  /** Result of an eth_call of the transaction from the taker. Demotes failing quotes in ranking. */
  simulation?: 'ok' | 'failed' | 'skipped'
}

export type ProviderResult =
  | { kind: 'quote'; quote: GatewayQuote }
  | { kind: 'no_liquidity' }
  | { kind: 'error'; status: number; code: string; message: string; retryable: boolean }

export type QuoteKind = 'price' | 'quote'

export interface QuoteProvider {
  id: string
  /** False when the provider needs credentials that are not set. Unconfigured providers are skipped. */
  configured(): boolean
  supports(chainId: number): boolean
  fetch(kind: QuoteKind, req: GatewayRequest, signal: AbortSignal): Promise<ProviderResult>
  /** False when this request must not go to this provider (for example a fee it cannot take in USDC). Not asked at all. */
  eligible?(kind: QuoteKind, req: GatewayRequest): boolean
  /** This provider's own upstream allowance, when it is tighter or looser than the gateway's default per minute. */
  budget?: { max: number; windowMs: number }
  /** The contracts its transactions go to. The keeper asks only providers whose router the orders contract allows. */
  routers?(chainId: number): readonly string[]
}

export type Outcome = 'quote' | 'no_liquidity' | 'error' | 'timeout' | 'breaker_open' | 'budget' | 'unconfigured' | 'unsupported' | 'ineligible'

export interface ProviderOutcome {
  provider: string
  outcome: Outcome
  ms: number
  code?: string
}
