/**
 * Does a transaction hash that a browser handed over really exist on the source chain, and is it a CCTP burn? (M3-5)
 *
 * The bridge watcher only follows burns. Without this check anyone could fill its list with random hashes, each one a question to
 * Circle's attestation service and a slot a real trader could not use. The answer comes from the source chain's own receipt: it must
 * have succeeded and carry a log from the route's TokenMessenger (the contract that burns the USDC and writes DepositForBurn).
 *
 * The RPC is the public one viem lists for the chain unless CCTP_RPC_URL_<ROUTE> names another (for example CCTP_RPC_URL_BASE or
 * CCTP_RPC_URL_ETHEREUM_SEPOLIA). A failure to ask is "unknown", never "not a burn": the watcher waits and asks again.
 */
import { createPublicClient, http, TransactionReceiptNotFoundError, type Hex, type PublicClient } from 'viem'
import type { CctpRoute } from '../src/trading/cctp'

export type BurnCheck = 'burn' | 'not_burn' | 'missing' | 'unknown'

export interface SourceReceipt {
  status: 'success' | 'reverted'
  logs: readonly { address: string }[]
}

/** Resolves null when the chain has no such transaction (yet), and throws when the chain could not be asked. */
export type ReceiptReader = (route: CctpRoute, tx: Hex) => Promise<SourceReceipt | null>

export const sourceRpcEnvName = (route: CctpRoute): string => `CCTP_RPC_URL_${route.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`

export function sourceRpcUrl(route: CctpRoute, env: Record<string, string | undefined> = process.env): string | undefined {
  const own = env[sourceRpcEnvName(route)]?.trim()
  return /^https?:\/\//.test(own ?? '') ? own : route.chain.rpcUrls.default.http[0]
}

const clients = new Map<string, PublicClient>()

export const readSourceReceipt: ReceiptReader = async (route, tx) => {
  let client = clients.get(route.id)
  if (!client) {
    client = createPublicClient({ chain: route.chain, transport: http(sourceRpcUrl(route), { timeout: 5_000, retryCount: 1 }) }) as PublicClient
    clients.set(route.id, client)
  }
  try {
    const r = await client.getTransactionReceipt({ hash: tx })
    return { status: r.status, logs: r.logs }
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return null
    throw e
  }
}

/** A receipt is a burn when it succeeded and the route's TokenMessenger wrote a log in it. */
export function judgeBurn(route: CctpRoute, receipt: SourceReceipt): 'burn' | 'not_burn' {
  if (receipt.status !== 'success') return 'not_burn'
  const messenger = route.tokenMessenger.toLowerCase()
  return receipt.logs.some((l) => l.address.toLowerCase() === messenger) ? 'burn' : 'not_burn'
}

export async function checkBurn(route: CctpRoute, tx: Hex, read: ReceiptReader = readSourceReceipt): Promise<BurnCheck> {
  let receipt: SourceReceipt | null
  try {
    receipt = await read(route, tx)
  } catch {
    return 'unknown'
  }
  return receipt ? judgeBurn(route, receipt) : 'missing'
}
