/**
 * What the AI is told about the trader, read from what the app already shows: the page and the coin on screen, the watchlist
 * and settings, and, only when sharing is on, a rounded summary of the portfolio (holdings and their value, open orders, the
 * last 30 days and the newest trades). Also the one thing the AI's suggestion may do on screen: fill the Trade page's form.
 */
import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatUnits } from 'viem'
import { useAccount } from 'wagmi'
import { fetchActivity, type ActivityRowDto } from '@/trading/activity'
import { accountSnapshot, PAGE_NAMES, type AccountOrder, type AccountSnapshot, type AccountTrade, type AiPrefill, type PageName, type PageView } from '@/trading/agent/context'
import { screenCoin } from '@/trading/agent/screen'
import { amountNumber, dayMove, usdc, useHoldings } from '@/trading/holdings'
import { marketKey, pickMarketForTrade, useFavorites, useMainnetBoard } from '@/trading/markets'
import { toInputString } from '@/trading/math'
import type { NetworkConfig } from '@/trading/networks'
import { fetchPnl } from '@/trading/report'
import { useSettings } from '@/trading/settings'
import { useTokenList } from '@/trading/tokens'
import { setTradePrefill } from '@/trading/tradePrefill'
import { DcaStatus, ORDER_TYPE_LABEL, Side, Status } from '@/trading/types'
import { useAgentDock } from './dock'

/** A question does not wait longer than this for the history service. */
const WAIT_MS = 1_500

const soon = <T>(p: Promise<T>): Promise<T | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), WAIT_MS)
    p.then(resolve, () => resolve(undefined)).finally(() => clearTimeout(timer))
  })

export function useModelContext(network: NetworkConfig) {
  const qc = useQueryClient()
  const s = useSettings()
  const dock = useAgentDock()
  const { address } = useAccount()
  const held = useHoldings(network)
  const tokens = useTokenList(network).tokens
  const board = useMainnetBoard()
  const { favorites } = useFavorites()

  const pageForModel = useCallback((): PageView => {
    const coin = screenCoin()
    const name: PageName = PAGE_NAMES.find((n) => n === s.page) ?? 'other'
    const watchlist = (board.data?.markets ?? []).filter((m) => favorites.has(marketKey(m.token))).map((m) => m.symbol)
    return { name, symbol: coin?.symbol, timeframe: coin?.timeframe, watchlist: watchlist.length ? watchlist.slice(0, 8) : undefined, slippagePct: s.slippageBps / 100, expiryDays: s.expiryDays }
  }, [s.page, s.slippageBps, s.expiryDays, board.data, favorites])

  const trade = useCallback(
    (row: ActivityRowDto): AccountTrade | null => {
      const find = (a: string | null) => (a ? [network.quote, ...tokens].find((t) => t.address.toLowerCase() === a.toLowerCase()) : undefined)
      const quote = network.quote.address.toLowerCase()
      const minutesAgo = Math.max(0, Math.floor((Date.now() / 1000 - row.time) / 60))
      const units = (v: string | null) => (v === null ? undefined : usdc(v))
      if (row.kind === 'swap') {
        const from = find(row.sellToken)
        const to = find(row.buyToken)
        if (!from || !to) return null
        if (from.address.toLowerCase() === quote) return { side: 'buy', pair: `${to.symbol}/${network.quote.symbol}`, usd: units(row.amountIn), minutesAgo }
        if (to.address.toLowerCase() === quote) return { side: 'sell', pair: `${from.symbol}/${network.quote.symbol}`, usd: units(row.net), minutesAgo }
        return { side: 'swap', pair: `${from.symbol} to ${to.symbol}`, minutesAgo }
      }
      const base = find(row.base)
      if (!base || !row.side) return null
      return { side: row.side, pair: `${base.symbol}/${network.quote.symbol}`, usd: units(row.side === 'buy' ? row.amountIn : row.net), minutesAgo }
    },
    [network, tokens],
  )

  /** Undefined when sharing is off, no wallet is connected or the balances are not read yet. */
  const accountForModel = useCallback(
    async (share: boolean, lastCommand: string | null): Promise<AccountSnapshot | undefined> => {
      const { account } = held
      if (!share || !account.connected || account.loading || !address) return undefined
      const chainId = network.chainId
      const [pnl, log] = await Promise.all([
        soon(qc.fetchQuery({ queryKey: ['pnl-stats', chainId, address, 30], queryFn: () => fetchPnl(chainId, address, undefined, 30), staleTime: 60_000, retry: false })),
        soon(qc.fetchQuery({ queryKey: ['activity', chainId, address, 1], queryFn: () => fetchActivity(chainId, address, 1), staleTime: 30_000, retry: false })),
      ])
      const symbolOf = new Map(tokens.map((t) => [t.address.toLowerCase(), t.symbol]))
      const open = account.orders.filter((o) => o.status === Status.OPEN)
      const orders: AccountOrder[] = open.slice(0, 6).flatMap((o) => {
        const symbol = symbolOf.get(o.base.toLowerCase())
        const price = o.triggerPrice > 0n ? o.triggerPrice : o.limitPrice
        return symbol ? [{ type: ORDER_TYPE_LABEL[o.orderType] ?? 'Order', side: o.side === Side.BUY ? ('buy' as const) : ('sell' as const), symbol, price: price > 0n ? Number(price) / 1e18 : undefined }] : []
      })
      const quote = held.holdings.find((h) => h.source === 'usdc')
      return accountSnapshot(true, true, {
        holdings: held.holdings.filter((h) => h.available + h.locked > 0n).map((h) => ({ symbol: h.token.symbol, amount: Number(formatUnits(h.available + h.locked, h.token.decimals)), value: h.value, change24hPct: h.change24hPct })),
        freeQuote: quote ? amountNumber(quote.available, quote.token.decimals) : 0,
        activeDca: account.dcas.filter((d) => d.status === DcaStatus.ACTIVE).length,
        openOrders: open.length,
        lastCommand,
        orders,
        recent: (log?.rows ?? []).slice(0, 5).flatMap((r) => trade(r) ?? []),
        month: pnl && pnl.tradeCount > 0 ? { trades: pnl.tradeCount, volumeUsd: usdc(pnl.volume), realizedUsd: usdc(pnl.realized), feesUsd: usdc(pnl.fees.total), winRatePct: pnl.winRate === null ? undefined : Math.round(pnl.winRate * 100) } : undefined,
        dayMove: dayMove(held.holdings),
      })
    },
    [held, address, network.chainId, qc, tokens, trade],
  )

  /** The listed token a suggestion names, or undefined: only a listed token can be filled in. */
  const listed = useCallback((symbol: string) => tokens.find((t) => t.symbol.toLowerCase() === symbol.toLowerCase()), [tokens])

  /** Puts a suggested order in the Trade page's market form. Nothing is sent: the trader checks it and confirms there. */
  const fillTrade = useCallback(
    (p: AiPrefill): boolean => {
      const token = listed(p.symbol)
      if (!token) return false
      let amount: string | undefined
      if (p.side === 'buy') amount = p.usdc === undefined ? undefined : String(p.usdc)
      else {
        const h = held.holdings.find((x) => x.token.address.toLowerCase() === token.address.toLowerCase())
        if (h && p.percent && h.available > 0n) amount = toInputString((h.available * BigInt(Math.round(p.percent))) / 100n, token.decimals)
      }
      setTradePrefill({ token: token.address, side: p.side, amount })
      pickMarketForTrade(token.address)
      s.setPage('trade')
      // On a phone the panel covers the page, so it makes way for the form.
      if (window.matchMedia('(max-width: 639px)').matches) dock.setOpen(false)
      return true
    },
    [held.holdings, listed, s, dock],
  )

  return { account: held.account, pageForModel, accountForModel, listed, fillTrade }
}
