import { useMemo, useState } from 'react'
import { clsx } from 'clsx'
import type { Address } from 'viem'
import { pagePath } from '@/lib/route'
import { DcaStatus, ORDER_TYPE_LABEL, Side, Status } from '@/trading/types'
import { fmtPct } from '@/trading/format'
import { formatToken } from '@/trading/math'
import { dayLabel, fillDays, rangeWords, toWeeks, type Range, usePnlStats } from '@/trading/stats'
import { dayMove, openPositions, usdc, type AccountHoldings } from '@/trading/holdings'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { money } from '@/trading/report'
import { TokenBase } from '../TokenIcon'
import { BarChart, LineChart, SignedBars } from '../charts'
import { amountText, lookupToken, triggerText } from '../OrderTables'
import { Button, Row, Skeleton } from '../ui'
import { AiInsight } from './AiInsight'
import { Allocation } from './Allocation'
import { Heatmap } from './Heatmap'
import { Profile } from './Profile'
import { RecentTrades } from './RecentTrades'
import { Card, CardLink, MiniButton, Nothing, RangeTabs, Tabs, Usdc, toneClass, toneOf } from './bits'

type Stats = ReturnType<typeof usePnlStats>

const CHARTS = [
  { id: 'pnl', label: 'PnL' },
  { id: 'volume', label: 'Volume' },
  { id: 'fees', label: 'Fees' },
] as const
type ChartId = (typeof CHARTS)[number]['id']

/** One point a day for the window, or a week each when that would be more than 120 bars. An empty log still draws a month. */
function seriesOf(p: Stats['data'], range: Range) {
  if (!p) return { points: [], per: 'day' as const, years: false }
  const days = fillDays(p.daily, range || (p.daily.length ? 0 : 30))
  const points = days.length > 120 ? toWeeks(days) : days
  return { points, per: points.length === days.length ? ('day' as const) : ('week' as const), years: points.length > 0 && points[0].day.slice(0, 4) !== points[points.length - 1].day.slice(0, 4) }
}

/** The value now, what prices did to it today, and the trading curve of the chosen window. */
function Value({ h, stats, range, onRange, q, className }: { h: AccountHoldings; stats: Stats; range: Range; onRange: (r: Range) => void; q: string; className?: string }) {
  const [chart, setChart] = useState<ChartId>('pnl')
  const p = stats.data
  const move = dayMove(h.holdings)
  const { points, per, years } = useMemo(() => seriesOf(p, range), [p, range])
  const labelled = (pick: (d: (typeof points)[number]) => number) => points.map((d) => ({ x: dayLabel(d.day, years), y: pick(d) }))
  const caption = { pnl: 'Realized PnL, running total', volume: `Volume each ${per}`, fees: `Fees paid each ${per}` }[chart]
  return (
    <Card title="Account value" action={<RangeTabs value={range} onChange={onRange} />} className={className}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          {h.loading ? (
            <Skeleton className="h-9 w-44" />
          ) : (
            <div className="text-[34px] font-semibold leading-none tracking-tight">
              <Usdc value={h.total} />
            </div>
          )}
          <p className="mt-1.5 text-xs text-mute">
            {!h.loading && move ? (
              <>
                <span className={clsx('num sensitive font-semibold', toneClass(move.change))}>
                  {money(move.change, '', true).trim()} ({fmtPct(move.pct)})
                </span>{' '}
                from price moves in 24h
              </>
            ) : (
              'Wallet and order escrow together, at current prices'
            )}
            {h.unpriced > 0 && !h.pricing ? `. ${h.unpriced} ${h.unpriced === 1 ? 'token has' : 'tokens have'} no price and is left out` : ''}
          </p>
        </div>
        <Tabs value={chart} options={CHARTS} onChange={setChart} label="Chart" />
      </div>

      <div className={clsx('mt-3 flex flex-1 flex-col justify-end', stats.isPlaceholderData && 'opacity-70')}>
        <p className="mb-1 text-[11px] text-mute">{caption}</p>
        {stats.isError && !p ? (
          <Nothing action={<Button onClick={() => void stats.refetch()}>Try again</Button>}>Your trade history could not be read just now.</Nothing>
        ) : !p ? (
          <Skeleton className="h-[220px]" />
        ) : (
          <div className="sensitive">
            {chart === 'pnl' ? (
              <LineChart chart={{ kind: 'line', title: 'Realized PnL', unit: q, points: labelled((d) => d.cumulative) }} height={220} grid header={false} />
            ) : (
              <BarChart chart={{ kind: 'bars', title: chart === 'volume' ? 'Volume' : 'Fees', unit: q, points: labelled((d) => (chart === 'volume' ? d.volume : d.fees)) }} height={220} grid header={false} />
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

/** Profit and loss of the window, day by day, with the figures behind it. */
function ProfitAndLoss({ stats, unrealized, range, q, className }: { stats: Stats; unrealized: number | null; range: Range; q: string; className?: string }) {
  const { setPage } = useSettings()
  const p = stats.data
  const { points, per, years } = useMemo(() => seriesOf(p, range), [p, range])
  return (
    <Card title="Profit and loss" note={rangeWords(range)} className={className}>
      {stats.isError && !p ? (
        <Nothing>Profit and loss could not be read just now.</Nothing>
      ) : !p ? (
        <Skeleton className="h-full min-h-[260px]" />
      ) : (
        <div className={clsx('flex flex-1 flex-col', stats.isPlaceholderData && 'opacity-70')}>
          <div className="text-[28px] font-semibold leading-none tracking-tight">
            <Usdc value={usdc(p.realized)} signed />
          </div>
          <p className="mt-1.5 text-xs text-mute">{p.closedCount > 0 ? `Realized on ${p.closedCount} closed ${p.closedCount === 1 ? 'sell' : 'sells'}` : 'Nothing realized yet'}</p>
          <div className="my-3 flex min-h-[120px] flex-1 flex-col justify-center">
            {p.tradeCount === 0 ? (
              <Nothing action={<MiniButton onClick={() => setPage('trade')}>Trade</MiniButton>}>No trades in this period.</Nothing>
            ) : p.closedCount === 0 ? (
              <Nothing>Profit and loss starts with your first sell.</Nothing>
            ) : (
              <div className="sensitive">
                <SignedBars title={`Realized PnL each ${per}`} unit={q} points={points.map((d) => ({ x: dayLabel(d.day, years), y: d.realized }))} height={170} />
              </div>
            )}
          </div>
          <dl className="grid gap-x-6 border-t border-line pt-2 sm:grid-cols-2 min-[1160px]:grid-cols-1">
            <Row dense label="Unrealized (open now)" value={unrealized === null ? '-' : <span className="sensitive">{money(unrealized, q, true)}</span>} tone={unrealized === null ? undefined : toneOf(unrealized)} />
            <Row dense label="Volume" value={<span className="sensitive">{money(usdc(p.volume), q)}</span>} />
            <Row dense label="Trades" value={`${p.tradeCount} on ${p.activeDays} ${p.activeDays === 1 ? 'day' : 'days'}`} />
            <Row dense label="Win rate" value={p.winRate === null ? '-' : `${Math.round(p.winRate * 100)}% (${p.wins} of ${p.closedCount})`} />
            <Row dense label="Best sell" value={p.best && usdc(p.best.realized) > 0 ? <span className="sensitive">{money(usdc(p.best.realized), q, true)}</span> : '-'} tone={p.best && usdc(p.best.realized) > 0 ? 'up' : undefined} />
            <Row dense label="Fees paid" value={<span className="sensitive">{money(usdc(p.fees.total), q)}</span>} />
          </dl>
        </div>
      )}
    </Card>
  )
}

/** A coin of a short list: what it is, how much, and what that is worth. */
function CoinLine({ token, amount, value }: { token: TokenInfo; amount: string; value: string }) {
  return (
    <li className="flex items-center gap-2 py-2 text-xs">
      <TokenBase token={token} size={18} />
      <span className="truncate font-semibold">{token.symbol}</span>
      <span className="num sensitive ml-auto truncate text-mute">{amount}</span>
      <span className="num sensitive w-20 shrink-0 text-right font-semibold">{value}</span>
    </li>
  )
}

function InWallet({ h }: { h: AccountHoldings }) {
  const coins = h.holdings
    .filter((x) => x.available > 0n)
    .sort((a, b) => (b.availableValue ?? -1) - (a.availableValue ?? -1))
    .slice(0, 4)
  return (
    <Card title="In wallet" action={<CardLink href={pagePath('dashboard', 'assets')}>All assets</CardLink>}>
      {h.loading ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <div className="text-xl font-semibold tracking-tight">
            <Usdc value={h.available} />
          </div>
          {coins.length === 0 ? (
            <div className="mt-2 flex flex-1">
              <Nothing>Nothing in the wallet yet.</Nothing>
            </div>
          ) : (
            <ul className="mt-2 divide-y divide-line border-t border-line">
              {coins.map((x) => (
                <CoinLine key={x.token.address} token={x.token} amount={formatToken(x.available, x.token.decimals, 6)} value={x.availableValue === null ? '-' : money(x.availableValue, '').trim()} />
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  )
}

function InOrders({ network, h }: { network: NetworkConfig; h: AccountHoldings }) {
  const { setPage } = useSettings()
  const orders = h.account.orders.filter((o) => o.status === Status.OPEN)
  const plans = h.account.dcas.filter((d) => d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED)
  const symbol = (base: string) => lookupToken(network, base)?.symbol ?? 'token'
  const q = network.quote.symbol
  // Four lines at most: the orders first, then as many plans as fit.
  const rows = [
    ...orders.slice(0, 3).map((o) => ({ key: `o${o.id}`, name: `${ORDER_TYPE_LABEL[o.orderType] ?? 'Order'} ${o.side === Side.BUY ? 'buy' : 'sell'} ${symbol(o.base)}`, sub: `At ${triggerText(o)}`, amount: amountText(network, o) })),
    ...plans.map((d) => ({ key: `d${d.id}`, name: `DCA buy ${symbol(d.base)}`, sub: `${d.executions} ${d.executions === 1 ? 'buy' : 'buys'} so far, ${d.status === DcaStatus.PAUSED ? 'paused' : 'active'}`, amount: `${formatToken(d.amountPerBuy, network.quote.decimals, 2)} ${q} each` })),
  ].slice(0, 4)
  return (
    <Card title="In orders" action={<CardLink href={pagePath('dashboard', 'orders')}>Manage orders</CardLink>}>
      {h.loading ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-xl font-semibold tracking-tight">
              <Usdc value={h.locked} />
            </div>
            <span className="text-[11px] text-mute">
              {orders.length} open, {plans.length} DCA
            </span>
          </div>
          {rows.length === 0 ? (
            <div className="mt-2 flex flex-1">
              <Nothing action={<MiniButton onClick={() => setPage('trade')}>Place an order</MiniButton>}>Limit, stop and DCA orders wait here.</Nothing>
            </div>
          ) : (
            <ul className="mt-2 divide-y divide-line border-t border-line">
              {rows.map((r) => (
                <li key={r.key} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{r.name}</span>
                    <span className="num block truncate text-mute">{r.sub}</span>
                  </span>
                  <span className="num sensitive shrink-0 font-semibold">{r.amount}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  )
}

/** The coins the window's volume went through. */
function MostTraded({ network, stats, tokens, range, q, className }: { network: NetworkConfig; stats: Stats; tokens: TokenInfo[]; range: Range; q: string; className?: string }) {
  const p = stats.data
  const top = [...(p?.coins ?? [])].sort((a, b) => usdc(b.volume) - usdc(a.volume)).slice(0, 4)
  const token = (address: string) => [network.quote, ...tokens].find((t) => t.address.toLowerCase() === address.toLowerCase())
  return (
    <Card title="Most traded" note={rangeWords(range)} className={className}>
      {!p ? (
        stats.isError ? <Nothing>Your trades could not be read just now.</Nothing> : <Skeleton className="h-28" />
      ) : top.length === 0 ? (
        <Nothing>No trades in this period.</Nothing>
      ) : (
        <ul className="divide-y divide-line">
          {top.map((c) => {
            const t = token(c.base)
            return (
              <li key={c.base} className="flex items-center gap-2 py-2 text-xs first:pt-0 last:pb-0">
                {t && <TokenBase token={t} size={18} />}
                <span className="truncate font-semibold">{t?.symbol ?? `${c.base.slice(0, 6)}...`}</span>
                <span className="num ml-auto shrink-0 text-mute">
                  {c.count} {c.count === 1 ? 'trade' : 'trades'}
                </span>
                <span className="num sensitive w-24 shrink-0 text-right font-semibold">{money(usdc(c.volume), q)}</span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

export function Overview({ network, holdings: h, owner, tokens, range, onRange }: {
  network: NetworkConfig
  holdings: AccountHoldings
  owner: Address
  tokens: TokenInfo[]
  range: Range
  onRange: (r: Range) => void
}) {
  const stats = usePnlStats(network.chainId, owner, range)
  // The calendar always shows the whole log, whatever the period.
  const all = usePnlStats(network.chainId, owner, 0)
  const open = useMemo(() => (stats.data ? openPositions(stats.data.positions, h.holdings) : null), [stats.data, h.holdings])
  const q = network.quote.symbol

  // Two columns from 1160px (with the Agent panel beside, that is 1520px); each row's two cards stretch to the same height, so no holes are left between them.
  return (
    <>
      <AiInsight network={network} holdings={h} owner={owner} tokens={tokens} />
      <div className="grid gap-3 min-[1160px]:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_320px]">
        <Profile network={network} address={owner} className="min-[1160px]:col-start-1 min-[1160px]:row-start-1" />
        <Value h={h} stats={stats} range={range} onRange={onRange} q={q} className="min-[1160px]:col-start-1 min-[1160px]:row-start-2" />
        <ProfitAndLoss stats={stats} unrealized={open ? open.unrealized : null} range={range} q={q} className="min-[1160px]:col-start-2 min-[1160px]:row-span-2 min-[1160px]:row-start-1" />

        <div className="grid gap-3 md:grid-cols-2 min-[1160px]:col-start-1 min-[1160px]:row-start-3">
          <InWallet h={h} />
          <InOrders network={network} h={h} />
        </div>
        <Card title="Allocation" action={<CardLink href={pagePath('dashboard', 'assets')}>Details</CardLink>} className="min-[1160px]:col-start-2 min-[1160px]:row-start-3">
          {(h.loading || h.pricing) && h.holdings.length === 0 ? <Skeleton className="h-32" /> : <Allocation h={h} />}
        </Card>

        <RecentTrades network={network} owner={owner} tokens={tokens} className="min-[1160px]:col-start-1 min-[1160px]:row-start-4" />
        <div className="flex min-w-0 flex-col gap-3 min-[1160px]:col-start-2 min-[1160px]:row-start-4">
          <Card title="Trading calendar" note="Each square is a day">
            {all.data ? <Heatmap daily={all.data.daily} /> : all.isError ? <Nothing>Your trade history could not be read just now.</Nothing> : <Skeleton className="h-32" />}
          </Card>
          <MostTraded network={network} stats={stats} tokens={tokens} range={range} q={q} className="flex-1" />
        </div>
      </div>
    </>
  )
}
