/**
 * RPC selection shared by the keeper and the quote gateway.
 *
 * Order of preference for a chain (`name` is `Arc` or `Arc_Testnet`):
 *   0. RPC_PRIMARY_URL_<name> (optional): tried first by every process, with the list below as its fallback. Put a paid
 *      provider's keyed URL here.
 *   1. RPC_URL_<name>: one URL or a comma-separated list. With several, requests fail over in order.
 *   2. The provisioned proxy (Arc Studio only).
 *   3. The public RPC from the generated chain facts.
 */
import { createPublicClient, http, type Chain, type PublicClient, type Transport } from 'viem'
import { arc, arcTestnet } from 'viem/chains'
import { getChain } from '../src/onchain-facts'
import { poolTransport } from './rpc-pool'

export function resolveRpcUrls(name: string, fallbackUrls: readonly string[], env: Record<string, string | undefined> = process.env): string[] {
  const primary = env[`RPC_PRIMARY_URL_${name}`]?.trim()
  const rest = resolveFallbackUrls(name, fallbackUrls, env)
  return primary ? [primary, ...rest.filter((u) => u !== primary)] : rest
}

function resolveFallbackUrls(name: string, fallbackUrls: readonly string[], env: Record<string, string | undefined>): string[] {
  const own = (env[`RPC_URL_${name}`] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (own.length) return own
  const proxied = (env.RPC_PROXY_CHAINS ?? '').split(',').includes(name)
  if (proxied && env.RPC_PROXY_BASE_URL) return [`${env.RPC_PROXY_BASE_URL}/api/rpc/${name}?_rpc_token=${env.RPC_PROXY_TOKEN}`]
  return [...fallbackUrls]
}

/**
 * A single URL uses plain http. Several use a pool (server/rpc-pool.ts): sticky, a different starting endpoint per role so
 * the keeper, indexer and API do not all queue on the first URL, and a refused endpoint rests before it is used again.
 * `name` says which process this is (for example `keeper:Arc`).
 */
export function transportFor(urls: readonly string[], name = `${process.env.ROLE ?? 'all'}:rpc`): Transport {
  if (urls.length <= 1) return http(urls[0])
  return poolTransport(urls, name)
}

export const CHAIN_NAMES: Readonly<Record<number, { chain: Chain; rpcName: string }>> = {
  [arc.id]: { chain: arc, rpcName: 'Arc' },
  [arcTestnet.id]: { chain: arcTestnet, rpcName: 'Arc_Testnet' },
}

const clients = new Map<number, PublicClient>()

/** Cached read client for a supported chain. */
export function publicClientFor(chainId: number): PublicClient {
  const hit = clients.get(chainId)
  if (hit) return hit
  const entry = CHAIN_NAMES[chainId]
  const facts = getChain(chainId)
  if (!entry || !facts) throw new Error(`Unsupported chain ${chainId}`)
  const client = createPublicClient({ chain: entry.chain, transport: transportFor(resolveRpcUrls(entry.rpcName, facts.rpcUrls), `${process.env.ROLE ?? 'all'}:${entry.rpcName}`) }) as PublicClient
  clients.set(chainId, client)
  return client
}
