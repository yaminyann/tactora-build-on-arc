/**
 * The swap routers added beside KyberSwap and 0x (OpenOcean, LI.FI, SushiSwap) and how their calldata is read. The server
 * reads it before handing a quote out and the browser reads it again before the wallet is asked to sign, with the same rules.
 * Only the calls written here are understood; anything else is refused.
 *
 * Checked on 2026-12-29 (read-only simulation of real quotes on Arc):
 *  - OpenOcean exchange `swap`: verified source on Ethereum and Base. It pulls `desc.amount` only with flag 2 (claim), and
 *    enforces `minReturnAmount` on the balance that arrives at `dstReceiver`.
 *  - LI.FI diamond, GenericSwapFacetV3: verified on Arc. Every swap marked `requiresDeposit` takes money from the sender, so
 *    only the first may be.
 *  - Sushi RedSnwapper `snwap`: the address the official `sushi` package lists for Arc. It moves `amountIn` from the sender
 *    and enforces `amountOutMin` on the balance that arrives at `recipient`.
 */
import { decodeFunctionData, parseAbi, type Address, type Hex } from 'viem'

export const OPENOCEAN_ROUTER: Address = '0x6352a56caadC4F1E25CD6c75970Fa768A3304e64'
export const LIFI_DIAMOND: Address = '0xA4072583658Fae592A3506A42431cb6316a8d40b'
export const SUSHI_ROUTER: Address = '0xE52abd50ad151ecDf56427effD715E703696a6B1'

export const EXTRA_ROUTERS: readonly Address[] = [OPENOCEAN_ROUTER, LIFI_DIAMOND, SUSHI_ROUTER]

export interface RouterSwap {
  sellToken: Address
  buyToken: Address
  /** Taken from the sender, exactly. */
  sellAmount: bigint
  /** Who receives the output; null means the sender. */
  recipient: Address | null
  /** The least the router lets through, enforced on chain. */
  minBuyAmount: bigint
  /** OpenOcean only: the output it commits to. Whatever arrives above it stays with OpenOcean. */
  guaranteedAmount?: bigint
}

export type RouterRead = { ok: true; swap: RouterSwap } | { ok: false; why: string }

const openOceanAbi = parseAbi([
  'struct SwapDescription { address srcToken; address dstToken; address srcReceiver; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 guaranteedAmount; uint256 flags; address referrer; bytes permit; }',
  'struct CallDescription { uint256 target; uint256 gasLimit; uint256 value; bytes data; }',
  'function swap(address caller, SwapDescription desc, CallDescription[] calls) payable returns (uint256)',
])

const lifiAbi = parseAbi([
  'struct SwapData { address callTo; address approveTo; address sendingAssetId; address receivingAssetId; uint256 fromAmount; bytes callData; bool requiresDeposit; }',
  'function swapTokensSingleV3ERC20ToERC20(bytes32 transactionId, string integrator, string referrer, address receiver, uint256 minAmountOut, SwapData swapData)',
  'function swapTokensMultipleV3ERC20ToERC20(bytes32 transactionId, string integrator, string referrer, address receiver, uint256 minAmountOut, SwapData[] swapData)',
])

const sushiAbi = parseAbi(['function snwap(address tokenIn, uint256 amountIn, address recipient, address tokenOut, uint256 amountOutMin, address executor, bytes executorData) payable returns (uint256)'])

const ZERO = '0x0000000000000000000000000000000000000000'
/** OpenOcean's `_SHOULD_CLAIM`: take `amount` from the sender. Partial fill (1) is never accepted. */
const OPENOCEAN_CLAIM = 2n

const bad = (why: string): RouterRead => ({ ok: false, why })

function readOpenOcean(data: Hex): RouterRead {
  const { args } = decodeFunctionData({ abi: openOceanAbi, data })
  const desc = args[1]
  if (desc.flags !== OPENOCEAN_CLAIM) return bad('the OpenOcean swap uses options this app does not allow')
  if (desc.permit !== '0x') return bad('the OpenOcean swap carries a token permit')
  return {
    ok: true,
    swap: {
      sellToken: desc.srcToken,
      buyToken: desc.dstToken,
      sellAmount: desc.amount,
      recipient: desc.dstReceiver === ZERO ? null : desc.dstReceiver,
      minBuyAmount: desc.minReturnAmount,
      guaranteedAmount: desc.guaranteedAmount,
    },
  }
}

function readLifi(data: Hex): RouterRead {
  const call = decodeFunctionData({ abi: lifiAbi, data })
  const [, , , receiver, minAmountOut] = call.args
  const swaps = call.functionName === 'swapTokensSingleV3ERC20ToERC20' ? [call.args[5]] : call.args[5]
  const first = swaps[0]
  const last = swaps[swaps.length - 1]
  if (!first || !last) return bad('the LI.FI swap has no steps')
  if (call.functionName === 'swapTokensMultipleV3ERC20ToERC20') {
    if (!first.requiresDeposit) return bad('the LI.FI swap does not start from your tokens')
    if (swaps.slice(1).some((s) => s.requiresDeposit)) return bad('the LI.FI swap would take more than one payment from you')
  }
  return {
    ok: true,
    swap: { sellToken: first.sendingAssetId, buyToken: last.receivingAssetId, sellAmount: first.fromAmount, recipient: receiver, minBuyAmount: minAmountOut },
  }
}

function readSushi(data: Hex): RouterRead {
  const { args } = decodeFunctionData({ abi: sushiAbi, data })
  const [tokenIn, amountIn, recipient, tokenOut, amountOutMin] = args
  // Zero means "what the router already holds", which is not what the person is paying.
  if (amountIn === 0n) return bad('the SushiSwap swap names no amount')
  return { ok: true, swap: { sellToken: tokenIn, buyToken: tokenOut, sellAmount: amountIn, recipient, minBuyAmount: amountOutMin } }
}

const READERS: Readonly<Record<string, { name: string; read: (data: Hex) => RouterRead }>> = {
  [OPENOCEAN_ROUTER.toLowerCase()]: { name: 'OpenOcean', read: readOpenOcean },
  [LIFI_DIAMOND.toLowerCase()]: { name: 'LI.FI', read: readLifi },
  [SUSHI_ROUTER.toLowerCase()]: { name: 'SushiSwap', read: readSushi },
}

/** Reads a swap sent to one of the extra routers; null when `to` is not one of them. */
export function readRouterSwap(to: string, data: Hex): RouterRead | null {
  const reader = READERS[to.toLowerCase()]
  if (!reader) return null
  try {
    return reader.read(data)
  } catch {
    return bad(`the swap calldata is not a recognised ${reader.name} swap`)
  }
}

/** The least a swap's calldata may accept: the quoted amount less the user's slippage and half a percent for rounding and fees. */
export const minimumFloor = (quoted: bigint, slippageBps: number): bigint => (quoted * BigInt(10_000 - slippageBps - 50)) / 10_000n

export interface WantedSwap {
  sellToken: string
  buyToken: string
  sellAmount: bigint
  taker: string
}

/** The checks both sides make: the tokens, the amount and who receives it. Null when the swap does what was asked. */
export function routerSwapProblem(swap: RouterSwap, want: WantedSwap): string | null {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  if (!same(swap.sellToken, want.sellToken) || !same(swap.buyToken, want.buyToken)) return 'it swaps different tokens than you asked for'
  if (swap.recipient !== null && !same(swap.recipient, want.taker)) return 'it would send the output to a different address'
  if (swap.sellAmount !== want.sellAmount) return 'it sells a different amount than you entered'
  return null
}
