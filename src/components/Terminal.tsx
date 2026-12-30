import { useEffect, useMemo, useState } from 'react'
import { clsx } from 'clsx'
import { useAccount } from 'wagmi'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { publishScreenCoin } from '@/trading/agent/screen'
import { onTradePrefill } from '@/trading/tradePrefill'
import { useOracle, useOraclePrices, useOrders } from '@/trading/hooks'
import { useDexMarket, useMarket, useTokenView, type Timeframe } from '@/trading/market'
import { useIndicativePrice, useTokenList } from '@/trading/tokens'
import { dexName } from '@/trading/format'
import { clearPickedMarket, peekPickedMarket, useMarketPick } from '@/trading/markets'
import { ORDER_TYPE_LABEL, OrderType, Side, Status } from '@/trading/types'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { Button, Panel, Segmented, Skeleton } from './ui'
import { MarketHeader, TokenSelector } from './PairBar'
import { ChartCard, type OrderLine } from './PriceChart'
import { PoolFacts, RecentTradeList } from './MarketActivity'
import { MarketList } from './MarketList'
import { MarketTradeTicker } from './MarketTradeTicker'
import { TradePanel } from './TradePanel'
import { OrderTabs } from './OrderTabs'
import { NetworkBanner } from './NetworkBanner'
import { AccountPanel } from './AccountPanel'

type Pane = 'order' | 'chart' | 'orders' | 'account'

/**
 * The Trade page. Wide screens: the market list, then the chart card (token figures over the chart) and the tabs, then the order form; very wide ones
 * give the pool's trades their own column. Narrower desktops drop the list, and phones show one section at a time.
 */
export function Terminal({ network }: { network: NetworkConfig }) {
  const { defaultTimeframe } = useSettings()
  const { address } = useAccount()
  const [baseAddr, setBaseAddr] = useState<string | undefined>(peekPickedMarket)
  useEffect(() => clearPickedMarket(), [])
  useMarketPick(setBaseAddr)
  const pickBase = (t: TokenInfo) => setBaseAddr(t.address)
  const [tf, setTf] = useState<Timeframe>(defaultTimeframe)
  // Phones show one section at a time, like an app.
  const [pane, setPane] = useState<Pane>('order')
  const only = (id: Pane) => (pane === id ? '' : 'hidden lg:block')
  const choosePane = (p: Pane) => {
    setPane(p)
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }
  // A suggestion from the assistant fills the order form, so phones show that section.
  useEffect(
    () =>
      onTradePrefill(() => {
        setPane('order')
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
      }),
    [],
  )
  const desktop = useMediaQuery('(min-width: 1024px)')
  const hasList = useMediaQuery('(min-width: 1280px)')
  const hasTradesColumn = useMediaQuery('(min-width: 1800px)')
  const list = useTokenList(network)
  const bases = list.tokens
  // Derived: an address picked on another network falls back to this network's first token.
  const base: TokenInfo | undefined = bases.find((t) => t.address.toLowerCase() === baseAddr?.toLowerCase()) ?? bases[0]
  // The Agent is told which coin and chart window are on screen.
  const onScreen = base?.symbol
  useEffect(() => {
    publishScreenCoin(onScreen ? { symbol: onScreen, timeframe: tf } : null)
    return () => publishScreenCoin(null)
  }, [onScreen, tf])

  // Market data: Coinbase for the few assets it lists, otherwise the token's deepest real pool on the chain.
  const hasCex = Boolean(base?.referenceProduct)
  const cex = useMarket(base?.referenceProduct, tf)
  const dex = useDexMarket(network.chainId, base?.address, tf, !hasCex && Boolean(base))
  const market = hasCex ? cex : dex
  // The token's pool on Arc, whatever prices the chart: trade counts, liquidity, and the pool facts.
  const view = useTokenView(network.chainId, base?.address)
  const hasChart = market.kind !== null && !market.noPool
  const oracle = useOracle(network, base)
  const feeds = useOraclePrices(network, network.ordersAddress ? bases : [])
  const indicative = useIndicativePrice(network, base, !(market.kind !== null && market.last !== null && !market.error))

  // The trader's open orders on this token, drawn on the chart at their prices.
  const orders = useOrders(network, address)
  const lines = useMemo<OrderLine[]>(() => {
    if (!base) return []
    return (orders.data ?? [])
      .filter((o) => o.status === Status.OPEN && o.base.toLowerCase() === base.address.toLowerCase())
      .flatMap((o) => {
        const side = o.side === Side.BUY ? ('buy' as const) : ('sell' as const)
        const out: OrderLine[] = []
        const oco = o.orderType === OrderType.OCO
        if (o.triggerPrice > 0n) out.push({ price: Number(o.triggerPrice) / 1e18, title: oco ? 'Stop-loss' : ORDER_TYPE_LABEL[o.orderType], side })
        if (o.limitPrice > 0n) out.push({ price: Number(o.limitPrice) / 1e18, title: oco ? 'Take-profit' : 'Limit', side })
        return out
      })
  }, [orders.data, base])

  // Nothing to trade yet: say why, instead of a shell of disabled panels.
  if (!base) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-6">
        <NetworkBanner network={network} />
        <Panel className="p-8 text-center">
          {list.loading ? (
            <div className="space-y-3">
              <Skeleton className="mx-auto h-5 w-48" />
              <Skeleton className="mx-auto h-4 w-64" />
            </div>
          ) : list.error ? (
            <>
              <h1 className="text-2xl">Could not load the token list</h1>
              <p className="mx-auto mt-2 max-w-sm text-sm text-mute">The backend could not reach the token registry. Check that the API is running, then retry.</p>
              <Button variant="primary" className="mt-5" onClick={list.retry}>
                Retry
              </Button>
            </>
          ) : (
            <>
              <h1 className="text-2xl">Trading is not enabled on {network.label} yet</h1>
              <p className="mx-auto mt-2 max-w-sm text-sm text-mute">No tokens are available for this network yet. Check back shortly.</p>
            </>
          )}
        </Panel>
      </div>
    )
  }

  // Where the price and chart come from, said once, under the chart.
  const poolData = market.source === 'onchain' ? 'read from Arc' : market.source === 'onchain+geckoterminal' ? 'older candles from GeckoTerminal' : 'data from DexScreener and GeckoTerminal'
  const sourceLabel =
    market.kind === 'cex'
      ? `Coinbase ${base.referenceProduct} reference price, not an Arc pool. Volume and liquidity are Arc's.`
      : market.kind === 'dex' && market.pool
        ? `${dexName(market.pool.dex)} ${market.pool.symbol}/${market.pool.quoteSymbol} pool on Arc, ${poolData}.`
        : null

  const noChart = hasChart ? undefined : (
    <div className="max-w-sm">
      <p className="text-sm font-semibold">No chart for {base.symbol}</p>
      <p className="mt-1 text-xs text-mute">
        {market.error
          ? 'The chart service did not answer. The swap form still shows a live aggregator quote and route for your exact size.'
          : market.loading
            ? 'Loading market data...'
            : `No DEX pool with liquidity was found for ${base.symbol}, so there is no price history to draw. You can still swap it: the form shows a live aggregator quote and the route for your exact size.`}
      </p>
    </div>
  )

  const trades = <RecentTradeList key={base.address} network={network} token={base} />

  return (
    <div className="space-y-2.5 lg:pb-14 xl:pb-0">
      <NetworkBanner network={network} compact />
      <div className="lg:hidden">
        <Segmented
          className="w-full"
          value={pane}
          onChange={choosePane}
          options={[
            { id: 'order', label: 'Order' },
            { id: 'chart', label: 'Chart' },
            { id: 'orders', label: network.ordersAddress ? 'Orders' : 'Holdings' },
            { id: 'account', label: 'Account' },
          ]}
        />
      </div>

      {/* On phones the columns dissolve into one list that shows a pane at a time. */}
      <div className="flex flex-col gap-2.5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start xl:grid-cols-[264px_minmax(0,1fr)_330px] 2xl:grid-cols-[300px_minmax(0,1fr)_340px] min-[1800px]:grid-cols-[300px_minmax(0,1fr)_248px_340px]">
        {/* The screen's name for screen readers and search engines; absolutely placed, so it takes no cell. */}
        <h1 className="sr-only">Trade</h1>
        {hasList && (
          <aside className="sticky top-14 h-[calc(100dvh-4rem)]" aria-label="Markets">
            <MarketList network={network} tokens={bases} selected={base.address} onSelect={pickBase} />
          </aside>
        )}

        <div className="contents lg:block lg:min-w-0 lg:space-y-2.5">
          <div className={clsx('order-2 min-w-0 space-y-2.5', only('chart'))}>
            <ChartCard
              header={
                <MarketHeader
                  token={base}
                  selector={<TokenSelector network={network} bases={bases} value={base} onChange={pickBase} feeds={feeds} />}
                  market={market}
                  view={view.data}
                  indicative={{ price18: indicative.data ?? null, loading: indicative.isLoading }}
                />
              }
              candles={market.candles}
              loading={market.loading}
              error={market.error}
              timeframe={tf}
              onTimeframe={setTf}
              sourceLabel={sourceLabel}
              live={market.live}
              liveLabel={market.kind === 'dex' && market.source !== 'onchain' ? 'Auto-refresh' : 'Live'}
              lastPrice={market.last}
              volumeInUsd={market.kind === 'dex'}
              noChart={noChart}
              info={<PoolFacts network={network} token={base} view={view.data} />}
              lines={lines}
            />
            {!desktop && (
              <div className="glass rounded-[22px] p-2">
                <h2 className="px-2 py-1 text-sm font-semibold">Recent trades</h2>
                <div className="rounded-2xl bg-panel">{trades}</div>
              </div>
            )}
          </div>
          <div className={clsx('order-3 min-w-0', only('orders'))}>
            <OrderTabs network={network} trade={{ token: base, market: desktop && !hasTradesColumn ? trades : undefined, onPickToken: setBaseAddr }} />
          </div>
        </div>

        {hasTradesColumn && (
          <aside className="glass sticky top-14 flex h-[calc(100dvh-4rem)] flex-col rounded-[22px] p-2" aria-label="Recent trades">
            <h2 className="px-2 pb-1 pt-0.5 text-sm font-semibold">Trades</h2>
            <div className="thin-scroll min-h-0 flex-1 overflow-y-auto rounded-2xl bg-panel px-2">
              <RecentTradeList key={base.address} network={network} token={base} narrow />
            </div>
          </aside>
        )}

        <div className="contents lg:block lg:space-y-2.5 lg:self-start lg:[@media(min-height:860px)]:sticky lg:[@media(min-height:860px)]:top-14">
          <div className={clsx('order-1 min-w-0', only('order'))}>
            <TradePanel network={network} base={base} oracle={oracle.data} priceUsd={market.last} picker={<TokenSelector network={network} bases={bases} value={base} onChange={pickBase} feeds={feeds} variant="pill" />} />
          </div>
          {(address || !desktop) && (
            <div className={clsx('order-5 min-w-0', only('account'))}>
              <AccountPanel network={network} />
            </div>
          )}
        </div>
      </div>

      {/* The Markets page's price tape, where there is no market list to do its job. */}
      {!hasList && <MarketTradeTicker selected={base.address} onSelect={setBaseAddr} />}
    </div>
  )
}
