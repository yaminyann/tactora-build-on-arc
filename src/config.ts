/**
 * wagmi configuration
 */

import { fallback, http, createConfig } from 'wagmi'
import { arbitrum, arbitrumSepolia, base, baseSepolia, mainnet, optimism, optimismSepolia, polygon, sepolia } from 'wagmi/chains'
import { arc, arcTestnet } from 'viem/chains'
import { injected, walletConnect } from 'wagmi/connectors'
import { getChain } from './onchain-facts'
import { circleEnabled } from './wallet/circle'
import { circlePasskey } from './wallet/circleConnector'
import { env } from './runtimeEnv'

/**
 * RPC URLs for a chain: VITE_RPC_URL_ARC_TESTNET / VITE_RPC_URL_ARC (comma-separated, tried in order) win over
 * the public endpoint from the chain facts. The public endpoint rate-limits, so a deployment should set its own.
 */
function rpcUrls(custom: string | undefined, fromFacts: string | undefined, viemDefault: string): string[] {
  const own = (custom ?? '').split(',').map((s) => s.trim()).filter((s) => /^https?:\/\//.test(s))
  return own.length ? own : [fromFacts ?? viemDefault]
}

/**
 * Requests per JSON-RPC batch. The server's own proxy takes 50. The public endpoints are not all that generous: dRPC refuses a batch of
 * more than 10 with HTTP 400, so a visitor who fell back to it saw a failed request (and a console error) before the next endpoint answered.
 */
export const RPC_BATCH_SIZE = { proxy: 50, direct: 10 } as const

/** JSON-RPC batching turns the many small reads a page makes into a few requests, which keeps rate limits away. */
function transportFor(urls: string[], proxyNetwork: 'arc-testnet' | 'arc') {
  const one = (u: string, batchSize: number) => http(u, { batch: { wait: 25, batchSize }, retryCount: 2, retryDelay: 400, timeout: 12_000 })
  // With several endpoints each visitor starts at a random one (so thousands of visitors spread over all of them) and moves
  // on to the next when one refuses.
  const start = urls.length > 1 ? Math.floor(Math.random() * urls.length) : 0
  const rotated = [...urls.slice(start), ...urls.slice(0, start)]
  // The server's read-only proxy comes first: visitors share its answers and the provider keys stay on the server. If it is
  // down or refuses, the visitor falls back to the providers directly. VITE_RPC_PROXY=false turns it off.
  const proxied = env.VITE_RPC_PROXY !== 'false' && typeof window !== 'undefined'
  const all = proxied ? [new URL(`/api/rpc/${proxyNetwork}`, window.location.origin).href, ...rotated] : rotated
  const size = (i: number) => (proxied && i === 0 ? RPC_BATCH_SIZE.proxy : RPC_BATCH_SIZE.direct)
  return all.length > 1 ? fallback(all.map((u, i) => one(u, size(i))), { rank: false }) : one(all[0], size(0))
}

/** The passkey wallet reads the chain through the same server proxy and endpoint list as the rest of the app, so one rate-limited endpoint cannot break it. */
function passkeyRpc(urls: string[], proxyNetwork: 'arc-testnet' | 'arc'): string[] {
  const proxied = env.VITE_RPC_PROXY !== 'false' && typeof window !== 'undefined'
  return proxied ? [new URL(`/api/rpc/${proxyNetwork}`, window.location.origin).href, ...urls] : urls
}

const testnetUrls = rpcUrls(env.VITE_RPC_URL_ARC_TESTNET, getChain(arcTestnet.id)?.rpcUrls[0], arcTestnet.rpcUrls.default.http[0])
const mainnetUrls = rpcUrls(env.VITE_RPC_URL_ARC, getChain(arc.id)?.rpcUrls[0], arc.rpcUrls.default.http[0])

/** WalletConnect (phone and desktop wallets that are not in this browser). Offered only when the operator sets a free project id from cloud.reown.com. */
const walletConnectId = env.VITE_WALLETCONNECT_PROJECT_ID?.trim()
export const walletConnectEnabled = Boolean(walletConnectId)

export const config = createConfig({
  // The other chains are the places a bridge deposit can come from (src/trading/cctp.ts). The wallet is asked to switch to one only
  // while a deposit is being sent, and Ethereum mainnet also serves ENS names.
  chains: [arcTestnet, arc, mainnet, sepolia, base, baseSepolia, arbitrum, arbitrumSepolia, optimism, optimismSepolia, polygon],
  // The passkey wallet is offered only when the operator has set a Circle Client Key. Browser wallets always work.
  connectors: [injected(), ...(walletConnectId ? [walletConnect({ projectId: walletConnectId, showQrModal: true, metadata: { name: 'Tactora', description: 'Non-custodial trading terminal on Arc', url: typeof window === 'undefined' ? 'https://tactora.xyz' : window.location.origin, icons: [] } })] : []), ...(circleEnabled ? [circlePasskey({ rpcUrls: { [arcTestnet.id]: passkeyRpc(testnetUrls, 'arc-testnet'), [arc.id]: passkeyRpc(mainnetUrls, 'arc') } })] : [])],
  // viem splits a multicall into requests of at most 1 KB of calldata by default, so one table refresh became
  // four or five requests. 16 KB keeps each refresh to a single request.
  batch: { multicall: { batchSize: 16_384, wait: 25 } },
  transports: {
    [arcTestnet.id]: transportFor(testnetUrls, 'arc-testnet'),
    [arc.id]: transportFor(mainnetUrls, 'arc'),
    [mainnet.id]: http(), // ENS resolution uses mainnet
    [sepolia.id]: http(),
    [base.id]: http(),
    [baseSepolia.id]: http(),
    [arbitrum.id]: http(),
    [arbitrumSepolia.id]: http(),
    [optimism.id]: http(),
    [optimismSepolia.id]: http(),
    [polygon.id]: http(),
  },
})
