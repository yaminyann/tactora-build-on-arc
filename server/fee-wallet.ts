/**
 * What the fee wallet holds besides USDC.
 *
 * KyberSwap charges the platform fee in the token being sold, so selling tBTC-like tokens pays the fee in that token and
 * the order contract pays its protocol fee in the token it bought. The dashboard's USDC balance alone would hide those.
 * Only tokens that actually passed through a Tactora trade are looked at (swaps users reported and protocol fee events),
 * so this is a short list, not a scan of the chain.
 */
import { erc20Abi, type Address } from 'viem'

export interface FeeToken {
  address: string
  symbol: string
  decimals: number
  /** Raw balance in the token's own units. */
  balanceUnits: string
}

type Multicall = (args: { contracts: readonly unknown[]; allowFailure: true }) => Promise<{ status: 'success' | 'failure'; result?: unknown }[]>

const ADDR = /^0x[0-9a-fA-F]{40}$/

export function candidateTokens(swapSellTokens: readonly string[], feeEventTokens: readonly string[], skip: string, max = 40): Address[] {
  const seen = new Set<string>()
  for (const t of [...feeEventTokens, ...swapSellTokens]) {
    const a = String(t).toLowerCase()
    if (ADDR.test(a) && a !== skip.toLowerCase() && !/^0x0{40}$/.test(a)) seen.add(a)
    if (seen.size >= max) break
  }
  return [...seen] as Address[]
}

export async function feeWalletTokens(multicall: Multicall, recipient: Address, tokens: readonly Address[]): Promise<FeeToken[]> {
  if (tokens.length === 0) return []
  const balances = await multicall({
    contracts: tokens.map((address) => ({ address, abi: erc20Abi, functionName: 'balanceOf', args: [recipient] })),
    allowFailure: true,
  })
  const held = tokens.filter((_, i) => balances[i]?.status === 'success' && BigInt(balances[i].result as bigint) > 0n)
  if (held.length === 0) return []
  const meta = await multicall({
    contracts: held.flatMap((address) => [
      { address, abi: erc20Abi, functionName: 'symbol' },
      { address, abi: erc20Abi, functionName: 'decimals' },
    ]),
    allowFailure: true,
  })
  return held.map((address, i) => {
    const sym = meta[i * 2]
    const dec = meta[i * 2 + 1]
    const bal = balances[tokens.indexOf(address)].result as bigint
    return {
      address,
      symbol: sym?.status === 'success' && typeof sym.result === 'string' ? sym.result.slice(0, 16) : 'token',
      decimals: dec?.status === 'success' ? Number(dec.result) : 18,
      balanceUnits: bal.toString(),
    }
  })
}
