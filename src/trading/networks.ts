import type { Address, Hex } from 'viem'
import { arc } from 'viem/chains'
import { getChain, getUsdc } from '@/onchain-facts'
import { env } from '@/runtimeEnv'
import { EXTRA_ROUTERS } from './routers'

export type NetworkKey = 'arc'

export interface TokenInfo {
  symbol: string
  name: string
  address: Address
  decimals: number
  /** Coinbase Exchange product used ONLY for the reference chart (not an Arc pool price). */
  referenceProduct?: string
  /** Token logo from the aggregator's registry (https only). */
  logoURI?: string
}

export interface NetworkConfig {
  key: NetworkKey
  chainId: number
  label: string
  /** Deployed ArcTradeOrders contract. Read from VITE_ORDERS_ADDRESS_* in .env. */
  ordersAddress?: Address
  /** Deployment transaction, used to find the first block to read logs from. */
  deployTxHash?: Hex
  quote: TokenInfo
  /** Tradable base tokens. A token is only tradable when the contract has an oracle feed for it. */
  bases: TokenInfo[]
  zeroEx: { supported: boolean; reason: string }
  oracle: { supported: boolean; reason: string }
  /**
   * Contracts a market swap may be sent to, and may be approved as spender. The backend's quote is
   * untrusted input: a transaction or allowance spender outside this list is rejected before the
   * wallet is asked to sign anything.
   */
  swapTargets: Address[]
}


/**
 * 0x AllowanceHolder. Deterministic address for Cancun chains; code is present at this address on
 * Arc mainnet. Confirm it against 0x's contract list before mainnet use.
 */
export const ZEROEX_ALLOWANCE_HOLDER: Address = '0x0000000000001fF3684f28c67538d4D072C22734'

/** KyberSwap MetaAggregationRouterV2. Code is present at this address on Arc mainnet; confirm it against KyberSwap's docs before mainnet use. */
export const KYBER_ROUTER: Address = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'

function addr(value: unknown): Address | undefined {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) ? (value as Address) : undefined
}

function usdcFor(chainId: number): TokenInfo {
  const fact = getUsdc(chainId)
  if (!fact) throw new Error(`USDC is missing from onchain facts for chain ${chainId}`)
  return { symbol: 'USDC', name: 'USD Coin', address: fact.address as Address, decimals: fact.decimals }
}

const MAINNET_ID = arc.id

/**
 * Arc mainnet is the only network. Base tokens are intentionally empty here: the picker loads the tokens the aggregator can
 * route from the backend, and orders work for the ones that have an oracle feed on the contract.
 */
export const NETWORKS: Record<NetworkKey, NetworkConfig> = {
  arc: {
    key: 'arc',
    chainId: MAINNET_ID,
    label: 'Arc',
    ordersAddress: addr(env.VITE_ORDERS_ADDRESS_ARC_MAINNET),
    deployTxHash: env.VITE_ORDERS_DEPLOY_TX_ARC_MAINNET as Hex | undefined,
    quote: usdcFor(MAINNET_ID),
    bases: [],
    zeroEx: { supported: true, reason: '' },
    oracle: { supported: true, reason: '' },
    // Extra reviewed targets can be added with VITE_SWAP_TARGETS_ARC (comma-separated addresses).
    swapTargets: [ZEROEX_ALLOWANCE_HOLDER, KYBER_ROUTER, ...EXTRA_ROUTERS, ...String(env.VITE_SWAP_TARGETS_ARC ?? '').split(',').map((s) => addr(s.trim())).filter((a): a is Address => Boolean(a))],
  },
}

export const NETWORK_LIST: NetworkConfig[] = [NETWORKS.arc]

/** Tokens the terminal can trade from the network's own list. */
export function tradableBases(network: NetworkConfig): TokenInfo[] {
  return network.bases
}

export function networkByChainId(chainId: number | undefined): NetworkConfig | undefined {
  return NETWORK_LIST.find((n) => n.chainId === chainId)
}

export function explorerBase(chainId: number): string {
  return getChain(chainId)?.explorerBase ?? ''
}
