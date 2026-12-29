/** The process-wide gateway, built from environment. Shared by the HTTP API and the keeper. */
import { erc20Abi, type Address, type Hex } from 'viem'
import { publicClientFor } from '../rpc'
import { Gateway } from './gateway'
import { createKyberProvider } from './kyber'
import { createLifiProvider } from './lifi'
import { createOpenOceanProvider } from './openocean'
import { DEFAULT_GAS_PRICE } from './routerQuote'
import { createSushiProvider } from './sushi'
import type { QuoteProvider } from './types'
import { zeroExProvider } from './zeroex'

const ARC_MAINNET = 5042
const USDC = '0x3600000000000000000000000000000000000000'
const GAS_PRICE_TTL_MS = 10 * 60_000

export async function readAllowance(chainId: number, token: string, owner: string, spender: string): Promise<bigint> {
  return publicClientFor(chainId).readContract({ address: token as Address, abi: erc20Abi, functionName: 'allowance', args: [owner as Address, spender as Address] })
}

let gasPriceRead: { at: number; value: Promise<bigint> } | undefined

/** Arc's gas price, read at most every ten minutes. It only feeds the ranking and the network fee row. */
function arcGasPrice(): Promise<bigint> {
  if (!gasPriceRead || Date.now() - gasPriceRead.at > GAS_PRICE_TTL_MS) {
    gasPriceRead = { at: Date.now(), value: publicClientFor(ARC_MAINNET).getGasPrice().catch(() => DEFAULT_GAS_PRICE) }
  }
  return gasPriceRead.value
}

/** Every provider is on unless GATEWAY_PROVIDERS names a shorter list. 0x still needs its key. */
export const DEFAULT_PROVIDERS = ['0x', 'kyber', 'openocean', 'lifi', 'sushi']

function enabledIds(): Set<string> {
  const raw = process.env.GATEWAY_PROVIDERS
  return new Set((raw ? raw.split(',') : DEFAULT_PROVIDERS).map((s) => s.trim().toLowerCase()).filter(Boolean))
}

export function buildGateway(): Gateway {
  const enabled = enabledIds()
  const fullShareOnly = process.env.PLATFORM_FEE_FULL_SHARE_ONLY === 'true'
  const routerDeps = { readAllowance, gasPrice: arcGasPrice }
  const providers: QuoteProvider[] = [
    zeroExProvider,
    createKyberProvider({ readAllowance }),
    createOpenOceanProvider({ ...routerDeps, fullShareOnly }),
    createLifiProvider({ ...routerDeps, apiKey: process.env.LIFI_API_KEY, integrator: process.env.LIFI_INTEGRATOR }),
    createSushiProvider({ ...routerDeps, fullShareOnly }),
  ].filter((p) => enabled.has(p.id))
  return new Gateway(providers, {
    timeoutMs: Number(process.env.GATEWAY_TIMEOUT_MS ?? 4000) || 4000,
    breakerThreshold: Number(process.env.GATEWAY_BREAKER_THRESHOLD ?? 3) || 3,
    breakerCooldownMs: Number(process.env.GATEWAY_BREAKER_COOLDOWN_MS ?? 30_000) || 30_000,
    budgetPerMin: Math.max(1, Math.floor(Number(process.env.UPSTREAM_BUDGET_PER_MIN ?? 600)) || 600),
    usdc: { [ARC_MAINNET]: USDC },
    // An eth_call from the taker catches stale or mis-built calldata before the wallet sees it.
    // A taker without balance also reverts, so a failure only demotes the quote.
    simulate:
      process.env.GATEWAY_SIMULATE === 'false'
        ? undefined
        : async (req, quote) => {
            if (!quote.transaction) return 'skipped'
            try {
              await publicClientFor(req.chainId).call({ account: req.taker as Address, to: quote.transaction.to as Address, data: quote.transaction.data as Hex, value: quote.transaction.value })
              return 'ok'
            } catch {
              return 'failed'
            }
          },
  })
}

export const gateway = buildGateway()
