import { useState } from 'react'
import { clsx } from 'clsx'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { useOracle, useOraclePrices } from '@/trading/hooks'
import { useDexMarket, useMarket, type Timeframe } from '@/trading/market'
import { useIndicativePrice, useTokenList } from '@/trading/tokens'
import { Button, Panel, Segmented, Skeleton } from './ui'
import { MarketHeader, TokenSelector } from './PairBar'
import { ChartToolbar, PriceChart } from './PriceChart'
import { MarketStrip, type TileModel } from './MarketStrip'
import { TokenBase } from './TokenIcon'
import { TradePanel } from './TradePanel'
import { OrderTabs } from './OrderTabs'
import { NetworkBanner } from './NetworkBanner'
import { TestnetTools } from './TestnetTools'
import { AccountPanel } from './AccountPanel'

type Pane = 'order' | 'chart' | 'orders' | 'account'

export function Terminal({ network }: { network: NetworkConfig }) {
  const { setNetworkKey, defaultTimeframe } = useSettings()
  const [baseAddr, setBaseAddr] = useState<string | undefined>()
  // A market on the strip that is not listed on this network: its reference chart is shown, the order form keeps the token picked before.
  const [view, setView] = useState<TileModel | null>(null)
  const pickBase = (t: TokenInfo) => {
    setView(null)
    setBaseAddr(t.address)
  }
  const [tf, setTf] = useState<Timeframe>(defaultTimeframe)
  // Phones show one section at a time, like an app. Wide screens show two columns.
  const [pane, setPane] = useState<Pane>('order')
  const only = (id: Pane) => (pane === id ? '' : 'hidden lg:block')
  const choosePane = (p: Pane) => {
    setPane(p)
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }
  const list = useTokenList(network)
  const bases = list.tokens
  // Derived: an address picked on another network falls back to this network's first token.
  const base: TokenInfo | undefined = bases.find((t) => t.address === baseAddr) ?? bases[0]

  // Market data: Coinbase for the few assets it lists, otherwise the token's deepest real pool on the chain.
  const chartProduct = view?.product ?? base?.referenceProduct
  const hasCex = Boolean(chartProduct)
  const cex = useMarket(chartProduct, tf)
  const dex = useDexMarket(network.chainId, base?.address, tf, !hasCex && !network.isTestnet && Boolean(base))
  const market = hasCex ? cex : dex
  const hasChart = market.kind !== null && !market.noPool
  const oracle = useOracle(network, base)
  const feeds = useOraclePrices(network, network.ordersAddress ? bases : [])
  const indicative = useIndicativePrice(network, base, !network.isTestnet && !(market.kind !== null && market.last !== null && !market.error))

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
              <p className="mx-auto mt-2 max-w-sm text-sm text-mute">No tokens are available for this network. Switch to Arc Testnet to try every order type with test tokens.</p>
              <Button variant="primary" className="mt-5" onClick={() => setNetworkKey('arc-testnet')}>
                Use Arc Testnet
              </Button>
            </>
          )}
        </Panel>
      </div>
    )
  }

  const sourceLabel =
    market.kind === 'cex'
      ? `Reference chart from Coinbase ${chartProduct}. It is not an Arc pool price.`
      : market.kind === 'dex' && market.pool
        ? `Chart of the deepest ${market.pool.dex} pool on Arc (${market.pool.symbol}/${market.pool.quoteSymbol}), in USD. Data from DexScreener and GeckoTerminal.`
        : null

  return (
    <div className="space-y-4">
      <NetworkBanner network={network} />
      <div className="lg:hidden">
        <Segmented className="w-full" value={pane} onChange={choosePane} options={[{ id: 'order', label: 'Order' }, { id: 'chart', label: 'Chart' }, ...(network.ordersAddress ? [{ id: 'orders' as const, label: 'Orders' }] : []), { id: 'account', label: 'Account' }]} />
      </div>

      {/* Two independent columns, so neither leaves a hole under the shorter one. On phones both dissolve into one list that shows a pane at a time. */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_390px] lg:items-start">
        <div className="contents lg:block lg:min-w-0 lg:space-y-4">
          <div className={clsx('order-2 min-w-0', only('chart'))}>
            <Panel glass className="p-4 sm:p-6">
              <MarketHeader
                selector={
                  view ? (
                    <div className="inline-flex min-h-[48px] items-center gap-2.5 rounded-full bg-panel/80 py-1 pl-3 pr-1.5">
                      <TokenBase token={{ symbol: view.symbol }} size={26} />
                      <span className="text-lg font-medium">{view.symbol}</span>
                      <span className="text-sm text-mute">/ USD · reference only</span>
                      <button type="button" onClick={() => setView(null)} className="press ml-1 min-h-[36px] rounded-full bg-accent px-3.5 text-[13px] font-semibold text-accent-ink">
                        Back to {base.symbol}
                      </button>
                    </div>
                  ) : (
                    <TokenSelector network={network} bases={bases} value={base} onChange={pickBase} feeds={feeds} />
                  )
                }
                actions={hasChart ? <ChartToolbar timeframe={tf} onTimeframe={setTf} /> : undefined}
                market={market}
                oracle={view ? undefined : oracle.data}
                oracleLoading={view ? false : oracle.isLoading}
                indicative={view ? undefined : { price18: indicative.data ?? null, loading: indicative.isLoading }}
              />
              {hasChart ? (
                <PriceChart
                  candles={market.candles}
                  loading={market.loading}
                  error={market.error}
                  timeframe={tf}
                  sourceLabel={sourceLabel}
                  live={market.live}
                  liveLabel={market.kind === 'dex' ? 'Auto-refresh' : 'Live'}
                  lastPrice={market.last}
                />
              ) : (
                <div className="mt-5 rounded-2xl bg-panel/60 p-5 text-sm">
                  <h2 className="text-lg">No chart for {base.symbol}</h2>
                  <p className="mt-1 max-w-xl text-mute">
                    {network.isTestnet
                      ? `${base.symbol} is a test token that follows a public test price, so there is no market to chart. Use the Testnet tools to move its price.`
                      : market.error
                        ? 'The chart service did not answer. The swap form still shows a live aggregator quote and route for your exact size.'
                        : market.loading
                          ? 'Loading market data...'
                          : `No DEX pool with liquidity was found for ${base.symbol}, so there is no price history to draw. You can still swap it: the form shows a live aggregator quote and the route for your exact size.`}
                  </p>
                </div>
              )}
            </Panel>
          </div>

          <div className={clsx('order-3 min-w-0', only('chart'))}>
            <MarketStrip bases={bases} selected={base} view={view} onSelect={pickBase} onView={(m) => (setView(m), window.scrollTo({ top: 0, behavior: 'smooth' }))} />
          </div>

        </div>

        <div className="contents lg:block lg:space-y-4 lg:self-start lg:[@media(min-height:860px)]:sticky lg:[@media(min-height:860px)]:top-24">
          <div className={clsx('order-1 min-w-0', only('order'))}>
            <TradePanel network={network} base={base} oracle={oracle.data} />
          </div>
          <aside className={clsx('order-5 min-w-0 space-y-4', only('account'))}>
            <AccountPanel network={network} />
            <TestnetTools network={network} base={base} />
          </aside>
        </div>
      </div>

      {/* Full width under both columns, so neither column leaves a hole. */}
      {network.ordersAddress && (
        <div className={clsx('min-w-0', only('orders'))}>
          <OrderTabs network={network} />
        </div>
      )}
    </div>
  )
}
