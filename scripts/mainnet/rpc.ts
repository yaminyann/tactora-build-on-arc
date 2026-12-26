/**
 * How the mainnet scripts reach the chain.
 *
 * MAINNET_RPC_URL (one URL or a comma-separated list) is used alone, so a rehearsal against a local fork can never fall through to the
 * real chain. Without it the servers' own settings apply: RPC_PRIMARY_URL_Arc, then RPC_URL_Arc, then the public endpoint. Several URLs
 * are tried in order and a refused one rests (server/rpc-pool.ts).
 */
import { http, type Transport } from 'viem'
import { arc } from 'viem/chains'
import { resolveRpcUrls } from '../../server/rpc'
import { poolTransport } from '../../server/rpc-pool'
import { getChain } from '../../src/onchain-facts'

type Env = Record<string, string | undefined>

export function mainnetRpcUrls(env: Env = process.env): string[] {
  const own = (env.MAINNET_RPC_URL ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return own.length ? own : resolveRpcUrls('Arc', getChain(arc.id)?.rpcUrls ?? arc.rpcUrls.default.http, env)
}

/** The host only: a provider's URL carries its API key in the path, and what these scripts print gets pasted around. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'an unreadable URL'
  }
}

export function mainnetRpc(env: Env = process.env): { transport: Transport; label: string } {
  const urls = mainnetRpcUrls(env)
  const transport = urls.length === 1 ? http(urls[0], { timeout: 30_000 }) : poolTransport(urls, 'script:Arc', { pinFirst: true, timeoutMs: 30_000 })
  return { transport, label: urls.map(hostOf).join(', ') }
}
