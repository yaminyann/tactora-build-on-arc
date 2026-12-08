/**
 * What the Strategy Studio knows about the wallet and the market, from the same live hooks the rest of the app uses: balances, oracle prices of the
 * tokens in play, the order contract's own limits and fees, and the wallet's orders and DCA plans as the saved list follows them. Nothing here is a
 * guess: a figure the app cannot read is left undefined, and the checks say so instead of filling a number in.
 */
import { useMemo } from 'react'
import { formatUnits } from 'viem'
import type { NetworkConfig, TokenInfo } from '../networks'
import { useTokenList } from '../tokens'
import { useAccountSummary } from '../account'
import { useOraclePrices } from '../hooks'
import { useProtocolConfig } from '../admin'
import { useSettings } from '../settings'
import { loadSpentToday } from '../agent-permission'
import { chainViewOf } from './strategyExec'
import type { CheckEnv } from './strategyChecks'
import type { PreviewFees, Strategy } from './strategy'
import type { ChainView } from './strategyStore'

export interface StrategyEnv {
  tokens: TokenInfo[]
  symbols: string[]
  nlTokens: { symbol: string; name: string }[]
  prices: Record<string, number | undefined>
  balances: Record<string, number | undefined>
  chain: ChainView
  fees: PreviewFees | null
  accountLoaded: boolean
  /** The check environment for a strategy; `others` are the wallet's other saved strategies. */
  checkEnv: (others: Strategy[]) => CheckEnv
  orders: ReturnType<typeof useAccountSummary>['orders']
  dcas: ReturnType<typeof useAccountSummary>['dcas']
}

/** The symbol of the token a strategy is about (the one that is not USDC). */
export const tokenSymbolOf = (s: Pick<Strategy, 'action' | 'pair'>): string => (s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn)

export function useStrategyEnv(network: NetworkConfig, focus: Strategy[]): StrategyEnv {
  const s = useSettings()
  const tokens = useTokenList(network).tokens
  const account = useAccountSummary(network)
  const protocol = useProtocolConfig(network)

  // Oracle prices only for the tokens a strategy is about, so a long token list does not cost a read each.
  const wanted = useMemo(() => {
    const names = new Set<string>()
    for (const f of focus) {
      names.add(tokenSymbolOf(f).toLowerCase())
      if (f.action === 'rebalance') names.add(f.pair.tokenOut.toLowerCase())
    }
    return tokens.filter((t) => names.has(t.symbol.toLowerCase()))
  }, [focus, tokens])
  const oracle = useOraclePrices(network, wanted)

  const prices = useMemo(() => {
    const out: Record<string, number | undefined> = {}
    for (const t of wanted) {
      const o = oracle[t.address.toLowerCase()]
      out[t.symbol] = o?.status === 'ok' ? Number(formatUnits(o.price18, 18)) : undefined
    }
    // tokens the account already prices (the configured ones)
    for (const [addr, o] of Object.entries(account.prices)) {
      const t = tokens.find((x) => x.address.toLowerCase() === addr)
      if (t && out[t.symbol] === undefined && o?.status === 'ok') out[t.symbol] = Number(formatUnits(o.price18, 18))
    }
    return out
  }, [wanted, oracle, account.prices, tokens])

  const balances = useMemo(() => {
    const out: Record<string, number | undefined> = {}
    for (const r of account.rows) out[r.token.symbol] = Number(formatUnits(r.available, r.token.decimals))
    return out
  }, [account.rows])

  const chain = useMemo(() => chainViewOf(account.orders, account.dcas), [account.orders, account.dcas])
  const p = protocol.data
  const fees = useMemo<PreviewFees | null>(() => (p ? { protocolBps: p.platformFeeBps, flatUsdc: Number(formatUnits(p.keeperFlatFee, network.quote.decimals)) } : null), [p, network.quote.decimals])

  const checkEnv = useMemo(
    () =>
      (others: Strategy[]): CheckEnv => ({
        connected: account.connected,
        ordersAvailable: Boolean(network.ordersAddress),
        networkLabel: network.label,
        balances,
        prices,
        grant: s.agent,
        spentToday: loadSpentToday(),
        now: Date.now(),
        settingsSlippagePct: s.slippageBps / 100,
        settingsExpiryDays: s.expiryDays,
        minOrderUsdc: p ? Number(formatUnits(p.minOrderQuote, network.quote.decimals)) : null,
        maxDcaBuys: p ? p.maxDcaBuys : null,
        minDcaIntervalSeconds: p ? p.minDcaInterval : null,
        others,
      }),
    [account.connected, network.ordersAddress, network.label, network.quote.decimals, balances, prices, s.agent, s.slippageBps, s.expiryDays, p],
  )

  return {
    tokens,
    symbols: tokens.map((t) => t.symbol),
    nlTokens: tokens.map((t) => ({ symbol: t.symbol, name: t.name })),
    prices,
    balances,
    chain,
    fees,
    accountLoaded: account.connected && !account.loading,
    checkEnv,
    orders: account.orders,
    dcas: account.dcas,
  }
}
