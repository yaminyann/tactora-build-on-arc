import { arbitrum, base, mainnet, optimism, polygon } from 'wagmi/chains'
import { arc } from 'viem/chains'

/**
 * The chains the browser talks to. The other chains are the places a bridge deposit can come from (src/trading/cctp.ts); Ethereum mainnet
 * also serves ENS names. It lives in its own file so that deploy/build/csp-hosts.ts can list their RPC hosts for the web image's Content-Security-Policy
 * from the same list the wagmi config uses.
 */
export const CONFIG_CHAINS = [arc, mainnet, base, arbitrum, optimism, polygon] as const
