/**
 * The hosts the browser app connects to, as CSP origins, one per line (M3-10, docs/operations.md "Security headers").
 *
 *   bun scripts/csp-hosts.ts <output file>      the web image build runs this and keeps the result as /etc/nginx/csp-hosts.txt
 *
 * deploy/41-csp-connect.sh adds the hosts set at run time (VITE_RPC_URL_*, VITE_CIRCLE_CLIENT_URL, CSP_CONNECT_EXTRA) when the container starts.
 * The RPC hosts come from the data the app itself reads (the chain facts and the viem default of every chain in the wagmi config), so a
 * new chain or a viem upgrade changes the list by itself. The other hosts are named here: tests/csp-hosts.test.ts reads the source for
 * every host literal so a new one cannot be added to the app without being added here.
 */
import fs from 'node:fs'
import { CONFIG_CHAINS } from '../src/chainList'
import { ONCHAIN_CHAINS } from '../src/onchain-facts'

/** Live prices (src/trading/market.ts). */
export const COINBASE_HOSTS = ['https://api.exchange.coinbase.com', 'wss://ws-feed.exchange.coinbase.com'] as const
/** KyberSwap limit orders (src/trading/kyberLimit.ts). */
export const KYBER_LIMIT_HOSTS = ['https://limit-order.kyberswap.com'] as const
/** The passkey wallet's transport (src/wallet/circle.ts DEFAULT_CLIENT_URL). */
export const CIRCLE_HOSTS = ['https://modular-sdk.circle.com'] as const
/**
 * WalletConnect: every service host the installed @walletconnect and @reown packages name (tests/csp-hosts.test.ts scans them, so an upgrade
 * that adds a host fails there). Seen in use when the connect dialog was opened and the wallet list loaded: the relay (wss), pulse (metrics)
 * and api.web3modal.org (the wallet list). The rest are named by the SDK but were not seen in use: RPC fallback, Verify, Echo, secure site.
 */
export const WALLETCONNECT_HOSTS = [
  'wss://relay.walletconnect.org',
  'https://pulse.walletconnect.org',
  'https://rpc.walletconnect.org',
  'https://api.web3modal.org',
  'https://verify.walletconnect.org',
  'https://verify.walletconnect.com',
  'https://echo.walletconnect.com',
  'https://secure.walletconnect.org',
  'https://secure-mobile.walletconnect.org',
  'https://secure-mobile.walletconnect.com',
] as const

/** scheme://host[:port] of a URL, or null when it is not a plain http(s) or ws(s) URL. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    return ['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) ? u.origin : null
  } catch {
    return null
  }
}

/** Every origin that is known when the image is built, sorted and without repeats. */
export function fixedConnectHosts(): string[] {
  const urls: string[] = [...COINBASE_HOSTS, ...KYBER_LIMIT_HOSTS, ...CIRCLE_HOSTS, ...WALLETCONNECT_HOSTS]
  for (const c of ONCHAIN_CHAINS) if (!c.isTestnet) urls.push(...c.rpcUrls)
  for (const c of CONFIG_CHAINS) {
    const d: { http: readonly string[]; webSocket?: readonly string[] } = c.rpcUrls.default
    urls.push(...d.http, ...(d.webSocket ?? []))
  }
  return [...new Set(urls.map(originOf).filter((o): o is string => o !== null))].sort()
}

if (import.meta.main) {
  const out = process.argv[2]
  if (!out) {
    console.error('usage: bun scripts/csp-hosts.ts <output file>')
    process.exit(2)
  }
  const hosts = fixedConnectHosts()
  fs.writeFileSync(out, hosts.join('\n') + '\n')
  console.log(`csp-hosts: ${hosts.length} origins written to ${out}`)
}
