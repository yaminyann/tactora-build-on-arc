/**
 * Gasless use of the order contract: the trader signs, Tactora's relayer sends the transaction and pays the network fee.
 *
 * A gasless action is one or two signatures and no transaction from the trader:
 *   1. an ERC-2612 permit (only when the escrowed token supports it and the allowance is too small), which approves the order
 *      contract for exactly the amount, and
 *   2. an EIP-712 request that names the call (create an order, cancel it, ...), the contract and a one-time nonce.
 * The relayer hands both to ArcForwarder, which checks them on chain. The trader's funds move only as signed, the request cannot be
 * changed, replayed or aimed at another contract, and if the relayer is down the normal route still works.
 *
 * Gasless is offered only when: the site has a forwarder and a funded relayer for this network, the trader allows it in Settings,
 * and the wallet is an ordinary account (a passkey wallet already has its fees sponsored, and cannot sign a permit).
 */
import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAccount, usePublicClient, useWalletClient } from 'wagmi'
import { encodeFunctionData, hashDomain, type Abi, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { CIRCLE_CONNECTOR_ID } from '@/wallet/circleConnector'
import { parseOnchainError } from './tx'
import type { NetworkConfig } from './networks'
import { ordersAbi } from './ordersAbi'
import { useSettings } from './settings'

export interface GaslessStatus {
  enabled: boolean
  reason: string | null
  forwarder: Address | null
  orders: Address | null
}

export const FORWARD_TYPES = {
  ForwardRequest: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'data', type: 'bytes' },
  ],
} as const

export const PERMIT_TYPES = {
  Permit: [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

export const forwarderDomain = (chainId: number, forwarder: Address) => ({ name: 'ArcForwarder', version: '1', chainId, verifyingContract: forwarder }) as const

/** A fresh 256-bit nonce. The forwarder accepts any unused one, so several signed requests can be sent in any order. */
export function randomNonce(): bigint {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return BigInt('0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join(''))
}

const permitAbi = [
  { type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'DOMAIN_SEPARATOR', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'version', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
] as const

export interface PermitInfo {
  name: string
  version: string
  nonce: bigint
}

/**
 * Whether `token` takes an ERC-2612 permit signed the standard way, and the values to sign. The domain the token reports on chain
 * is compared with the one built from its name and version, so a token with a non-standard permit is never signed for by guesswork.
 */
export async function readPermitInfo(client: PublicClient, token: Address, owner: Address, chainId: number): Promise<PermitInfo | null> {
  try {
    const [name, domain, nonce] = await Promise.all([
      client.readContract({ address: token, abi: permitAbi, functionName: 'name' }),
      client.readContract({ address: token, abi: permitAbi, functionName: 'DOMAIN_SEPARATOR' }),
      client.readContract({ address: token, abi: permitAbi, functionName: 'nonces', args: [owner] }),
    ])
    const version = await client.readContract({ address: token, abi: permitAbi, functionName: 'version' }).catch(() => '1')
    const expected = hashDomain({ domain: { name, version, chainId: BigInt(chainId), verifyingContract: token }, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }] } })
    return expected.toLowerCase() === domain.toLowerCase() ? { name, version, nonce } : null
  } catch {
    return null
  }
}

export function useGaslessStatus(network: NetworkConfig) {
  return useQuery({
    queryKey: ['gasless-status', network.key, network.ordersAddress],
    enabled: Boolean(network.ordersAddress),
    staleTime: 20_000,
    refetchInterval: 45_000,
    retry: false,
    queryFn: async (): Promise<GaslessStatus> => {
      const res = await fetch(`/api/relay/status?network=${network.key}`, { signal: AbortSignal.timeout(8_000) })
      if (!res.ok) throw new Error('relay status unavailable')
      const b = (await res.json()) as Partial<GaslessStatus>
      return { enabled: b.enabled === true, reason: typeof b.reason === 'string' ? b.reason : null, forwarder: (b.forwarder as Address | null) ?? null, orders: (b.orders as Address | null) ?? null }
    },
  })
}

export interface GaslessEscrow {
  token: Address
  amount: bigint
  /** The order contract's current allowance from the trader for `token`. */
  allowance: bigint
}

/** `fallback`: the relayer itself is unavailable (down, out of gas money, over its limit), so the caller may quietly use the normal route. */
/** encodeFunctionData for a function chosen at run time: the name and arguments are checked by the contract, not by the type system. */
const encodeCall = encodeFunctionData as (p: { abi: Abi; functionName: string; args: readonly unknown[] }) => Hex

export class RelayError extends Error {
  constructor(
    message: string,
    readonly fallback = false,
  ) {
    super(message)
  }
}

async function postRelay(network: NetworkConfig, body: unknown): Promise<Hex> {
  let res: Response
  try {
    res = await fetch(`/api/relay/submit?network=${network.key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)), signal: AbortSignal.timeout(70_000) })
  } catch {
    throw new RelayError('The gasless service did not answer.', true)
  }
  const json = (await res.json().catch(() => ({}))) as { hash?: Hex; error?: { message?: string } }
  // 503: switched off, out of gas money or over its daily limit. 429: this wallet used its hourly share. Both leave the normal route open.
  if (!res.ok || !json.hash) throw new RelayError(json.error?.message ?? 'The relayer did not accept this request.', res.status === 503 || res.status === 429)
  return json.hash
}

/**
 * Gasless writes for the order contract. `ready` says whether the route is on for this wallet and network; `canRun` also needs the
 * escrow to be coverable (an allowance already given, or a token that takes a permit).
 */
export function useGasless(network: NetworkConfig) {
  const { address, chainId, connector } = useAccount()
  const { gasless: wanted } = useSettings()
  const status = useGaslessStatus(network)
  const { data: wallet } = useWalletClient({ chainId: network.chainId })
  const client = usePublicClient({ chainId: network.chainId })
  const forwarder = status.data?.forwarder ?? null
  const ordinaryWallet = connector?.id !== CIRCLE_CONNECTOR_ID
  const ready = Boolean(wanted && status.data?.enabled && forwarder && address && wallet && client && chainId === network.chainId && ordinaryWallet && network.ordersAddress)

  /** Whether `token` takes a standard permit, so a missing approval can be signed instead of sent. */
  const supportsPermit = useCallback(
    async (token: Address): Promise<boolean> => {
      if (!ready || !client || !address) return false
      return (await readPermitInfo(client, token, address, network.chainId)) !== null
    },
    [ready, client, address, network.chainId],
  )

  const run = useCallback(
    async (label: string, call: { functionName: string; args: readonly unknown[] }, escrow: GaslessEscrow | null = null, onPhase?: (p: 'wallet' | 'confirming') => void): Promise<TransactionReceipt> => {
      if (!ready || !wallet || !client || !address || !forwarder || !network.ordersAddress) throw new RelayError('Gasless is not available right now.')
      try {
        onPhase?.('wallet')
        const now = Math.floor(Date.now() / 1000)
        let permit: unknown = null
        if (escrow && escrow.allowance < escrow.amount) {
          const info = await readPermitInfo(client, escrow.token, address, network.chainId)
          if (!info) throw new RelayError('This token needs an approval transaction first.')
          const deadline = BigInt(now + 1800)
          const sig = await wallet.signTypedData({
            account: address,
            domain: { name: info.name, version: info.version, chainId: network.chainId, verifyingContract: escrow.token },
            types: PERMIT_TYPES,
            primaryType: 'Permit',
            message: { owner: address, spender: network.ordersAddress, value: escrow.amount, nonce: info.nonce, deadline },
          })
          const r: Hex = `0x${sig.slice(2, 66)}`
          const s: Hex = `0x${sig.slice(66, 130)}`
          let v = parseInt(sig.slice(130, 132), 16)
          if (v < 27) v += 27
          permit = { token: escrow.token, value: escrow.amount, deadline, v, r, s }
        }
        const data = encodeCall({ abi: ordersAbi, functionName: call.functionName, args: call.args })
        const request = { from: address, to: network.ordersAddress, nonce: randomNonce(), deadline: BigInt(now + 1800), data }
        const signature = await wallet.signTypedData({ account: address, domain: forwarderDomain(network.chainId, forwarder), types: FORWARD_TYPES, primaryType: 'ForwardRequest', message: request })
        onPhase?.('confirming')
        const hash = await postRelay(network, { request, signature, permit })
        const receipt = await client.waitForTransactionReceipt({ hash })
        if (receipt.status !== 'success') throw new RelayError('The transaction reverted.')
        toast.success(`${label} confirmed`, { action: { label: 'View', onClick: () => window.open(buildTxExplorerUrl(network.chainId, hash), '_blank', 'noopener,noreferrer') } })
        return receipt
      } catch (e) {
        const msg = e instanceof RelayError ? e.message : parseOnchainError(e)
        // A relayer that is simply unavailable is not an error for the trader: the caller carries on with the normal route.
        if (msg !== 'Transaction cancelled.' && !(e instanceof RelayError && e.fallback)) toast.error(`${label} failed`, { description: msg })
        throw e
      }
    },
    [ready, wallet, client, address, forwarder, network],
  )

  return { ready, supportsPermit, run, status: status.data, loading: status.isLoading, reason: status.data?.reason ?? null }
}
