import { useMemo } from 'react'
import { formatUnits, type Address } from 'viem'
import { pagePath } from '@/lib/route'
import { useActivity, type ActivityRowDto } from '@/trading/activity'
import { DcaStatus, ORDER_TYPE_LABEL, Side, Status } from '@/trading/types'
import { compactAmount, fmtDateTime } from '@/trading/format'
import { formatToken } from '@/trading/math'
import { fillDays, dayLabel, toWeeks, type Range, usePnlStats } from '@/trading/stats'
import { openPositions, usdc, type Holdings } from '@/trading/holdings'
import type { useAccountSummary } from '@/trading/account'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { money } from '@/trading/report'
import { TokenBase } from '../TokenIcon'
import { LineChart, BarChart } from '../charts'
import { amountText, lookupToken, triggerText } from '../OrderTables'
import { Button, Skeleton } from '../ui'
import { Card, Nothing, RangePills, Stat, TxLink, Usdc, toneOf } from './bits'

const TOP = 5

/** Where the account's value sits: the biggest holdings as bars, the rest added up as one. */
function Allocation({ h }: { h: Holdings }) {
  const priced = h.holdings.filter((x) => (x.value ?? 0) > 0)
  const rest = priced.slice(TOP)
  const items: { key: string; token: TokenInfo | null; name: string; value: number }[] = priced.slice(0, TOP).map((x) => ({ key: x.token.address, token: x.token, name: x.token.symbol, value: x.value as number }))
  if (rest.length) items.push({ key: 'rest', token: null, name: `${rest.length} more`, value: rest.reduce((s, x) => s + (x.value ?? 0), 0) })
  if (!items.length) return <Nothing>Nothing to show yet. Deposit USDC to start.</Nothing>
  return (
    <ul className="space-y-2.5">
      {items.map((i) => {
        const share = h.total > 0 ? i.value / h.total : 0
        return (
          <li key={i.key}>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-2 font-semibold">
                {i.token && <TokenBase token={i.token} size={16} />}
                <span className="truncate">{i.name}</span>
              </span>
              <span className="num flex shrink-0 items-center gap-2">
                <span className="sensitive text-mute">{money(i.value, '').trim()}</span>
                <span className="w-12 text-right font-semibold">{share > 0 && share < 0.001 ? '<0.1%' : `${(share * 100).toFixed(1)}%`}</span>
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-label={`${i.name} share`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
              <div className="h-full rounded-full bg-ink/75" style={{ width: `${Math.max(share > 0 ? 1.5 : 0, share * 100)}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** One line of the recent trades: what was bought or sold, how, when, and for how much. Full figures are in Activity. */
function TradeRow({ row, network, tokens }: { row: ActivityRowDto; network: NetworkConfig; tokens: TokenInfo[] }) {
  const find = (a: string | null) => (a ? [network.quote, ...tokens].find((t) => t.address.toLowerCase() === a.toLowerCase()) : undefined)
  const buy = row.side === 'buy'
  const base = find(row.base)
  const spend = row.kind === 'swap' ? find(row.sellToken) : buy ? network.quote : base
  const get = row.kind === 'swap' ? find(row.buyToken) : buy ? base : network.quote
  const amount = (v: string | null, t: TokenInfo | undefined) => (v !== null && t ? `${compactAmount(Number(formatUnits(BigInt(v), t.decimals)))} ${t.symbol}` : '-')
  // A swap between two coins has no USDC side, so it is named by the two.
  const usdcLeg = row.kind !== 'swap' || spend?.address === network.quote.address || get?.address === network.quote.address
  const name = usdcLeg ? (base ? `${base.symbol}/${network.quote.symbol}` : '-') : `${spend?.symbol ?? '?'} to ${get?.symbol ?? '?'}`
  // The coin's amount leads and USDC is what it went for, so a sell reads "75 EURC for 85 USDC".
  const sold = usdcLeg && !buy
  const lead = sold ? amount(row.amountIn, spend) : amount(row.net, get)
  const against = sold ? amount(row.net, get) : amount(row.amountIn, spend)
  return (
    <li className="flex items-center gap-3 py-2 text-xs">
      <span className={`w-10 shrink-0 rounded-full py-0.5 text-center font-semibold ${usdcLeg ? (buy ? 'bg-pill-up text-up' : 'bg-pill-down text-down') : 'bg-raised text-mute'}`}>{usdcLeg ? (buy ? 'Buy' : 'Sell') : 'Swap'}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{name}</span>
        <span className="block truncate text-mute">
          {row.type}, {fmtDateTime(row.time)}
        </span>
      </span>
      <span className="num sensitive shrink-0 text-right">
        <span className="block font-semibold">{lead}</span>
        <span className="block text-mute">for {against}</span>
      </span>
      <TxLink chainId={network.chainId} hash={row.txHash} />
    </li>
  )
}

export function Overview({ network, holdings: h, account, owner, tokens, range, onRange }: {
  network: NetworkConfig
  holdings: Holdings
  account: ReturnType<typeof useAccountSummary>
  owner: Address
  tokens: TokenInfo[]
  range: Range
  onRange: (r: Range) => void
}) {
  const { setPage } = useSettings()
  const stats = usePnlStats(network.chainId, owner, range)
  const recent = useActivity(network.chainId, owner, 1)
  const p = stats.data
  const open = useMemo(() => (p ? openPositions(p.positions, h.holdings) : null), [p, h.holdings])
  const series = useMemo(() => {
    if (!p) return []
    const days = fillDays(p.daily, range)
    return days.length > 120 ? toWeeks(days) : days
  }, [p, range])
  const years = series.length > 0 && series[0].day.slice(0, 4) !== series[series.length - 1].day.slice(0, 4)
  const weekly = series.length > 1 && Date.parse(series[1].day) - Date.parse(series[0].day) > 86_400_000
  const q = network.quote.symbol

  const rows = recent.data?.rows.slice(0, 6) ?? []
  const openOrders = account.orders.filter((o) => o.status === Status.OPEN)
  const plans = account.dcas.filter((d) => d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED)
  const busy = h.loading || h.pricing

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card title="Account value">
          {h.loading ? (
            <Skeleton className="h-32" />
          ) : (
            <>
              <div className="text-[40px] font-semibold leading-none tracking-tight sm:text-5xl">
                <Usdc value={h.total} />
              </div>
              <p className="mt-2 text-[11px] text-mute">
                {h.unpriced > 0 && !h.pricing ? `${h.unpriced} ${h.unpriced === 1 ? 'token has' : 'tokens have'} no price and is left out.` : 'Wallet and order escrow together, at current prices.'}
              </p>
              <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-line pt-4">
                {(
                  [
                    ['In wallet', <Usdc key="a" value={h.available} unit={false} />],
                    ['In orders', <Usdc key="l" value={h.locked} unit={false} />],
                    ['Unrealized PnL', open ? <Usdc key="u" value={open.unrealized} signed unit={false} /> : <span key="u" className="text-mute">-</span>],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="truncate text-xs text-mute">{label}</dt>
                    <dd className="num mt-1 truncate text-base font-semibold">{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </Card>
        <Card
          title="Allocation"
          action={
            <a href={pagePath('dashboard', 'assets')} className="text-xs font-semibold text-mute hover:text-ink">
              All assets
            </a>
          }
        >
          {busy && h.holdings.length === 0 ? <Skeleton className="h-32" /> : <Allocation h={h} />}
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <h2 className="text-base font-semibold">Performance</h2>
        <RangePills value={range} onChange={onRange} />
      </div>

      {stats.isError && !p ? (
        <Card>
          <Nothing action={<Button onClick={() => void stats.refetch()}>Try again</Button>}>Your trade history could not be read just now.</Nothing>
        </Card>
      ) : (
        <>
          <div className={`grid grid-cols-2 gap-3 md:grid-cols-5 ${stats.isPlaceholderData ? 'opacity-70' : ''}`}>
            <Stat label="Realized PnL" sub={p ? `${p.closedCount} closed ${p.closedCount === 1 ? 'sell' : 'sells'}` : ' '}>
              {p ? <Usdc value={usdc(p.realized)} signed unit={false} /> : '-'}
            </Stat>
            <Stat label="Volume" sub={p ? `${p.activeDays} active ${p.activeDays === 1 ? 'day' : 'days'}` : ' '}>
              {p ? <Usdc value={usdc(p.volume)} unit={false} /> : '-'}
            </Stat>
            <Stat label="Trades" sub={p ? `${p.sides.buy.count} buys, ${p.sides.sell.count} sells` : ' '}>
              {p ? p.tradeCount : '-'}
            </Stat>
            <Stat label="Win rate" sub={p && p.closedCount > 0 ? `${p.wins} of ${p.closedCount} won` : 'No closed sells yet'}>
              {p && p.winRate !== null ? `${Math.round(p.winRate * 100)}%` : '-'}
            </Stat>
            <Stat label="Fees paid" sub="Protocol, keeper and gas" className="col-span-2 md:col-span-1">
              {p ? <Usdc value={usdc(p.fees.total)} unit={false} /> : '-'}
            </Stat>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Realized PnL" note={p ? `Running total in ${q}` : undefined} action={p && <span className={`num sensitive text-sm font-semibold ${toneOf(usdc(p.realized)) === 'up' ? 'text-up' : toneOf(usdc(p.realized)) === 'down' ? 'text-down' : ''}`}>{money(usdc(p.realized), q, true)}</span>}>
              {!p ? (
                <Skeleton className="h-[200px]" />
              ) : p.closedCount === 0 ? (
                <Nothing>Realized profit and loss starts with your first sell.</Nothing>
              ) : (
                <div className="sensitive">
                  <LineChart chart={{ kind: 'line', title: 'Realized PnL', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.cumulative })) }} height={200} grid header={false} />
                </div>
              )}
            </Card>
            <Card title="Trading volume" note={p ? `${weekly ? 'Per week' : 'Per day'} in ${q}` : undefined} action={p && <span className="num sensitive text-sm font-semibold">{money(usdc(p.volume), q)}</span>}>
              {!p ? (
                <Skeleton className="h-[200px]" />
              ) : p.tradeCount === 0 ? (
                <Nothing action={<Button variant="primary" onClick={() => setPage('trade')}>Trade</Button>}>No trades in this period.</Nothing>
              ) : (
                <div className="sensitive">
                  <BarChart chart={{ kind: 'bars', title: 'Trading volume', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.volume })) }} height={200} grid header={false} />
                </div>
              )}
            </Card>
          </div>
        </>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Card
          title="Recent trades"
          action={
            <a href={pagePath('dashboard', 'activity')} className="text-xs font-semibold text-mute hover:text-ink">
              All activity
            </a>
          }
        >
          {recent.isLoading ? (
            <Skeleton className="h-32" />
          ) : recent.isError && !recent.data ? (
            <Nothing>Your trades could not be read just now.</Nothing>
          ) : rows.length === 0 ? (
            <Nothing action={<Button variant="primary" onClick={() => setPage('trade')}>Make your first trade</Button>}>No trades yet.</Nothing>
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((r, i) => (
                <TradeRow key={`${r.txHash}-${i}`} row={r} network={network} tokens={tokens} />
              ))}
            </ul>
          )}
        </Card>
        <Card title="Open orders and plans">
          <dl className="grid grid-cols-3 gap-2 border-b border-line pb-3">
            {(
              [
                ['Orders', String(openOrders.length)],
                ['DCA plans', String(plans.length)],
                ['Held', h.loading ? '-' : money(h.locked, '').trim()],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="truncate text-xs text-mute">{label}</dt>
                <dd className={`num mt-0.5 truncate text-base font-semibold ${label === 'Held' ? 'sensitive' : ''}`}>{value}</dd>
              </div>
            ))}
          </dl>
          {openOrders.length + plans.length === 0 ? (
            <p className="py-4 text-center text-xs text-mute">Nothing is waiting. Limit, stop and DCA orders you place appear here.</p>
          ) : (
            <ul className="divide-y divide-line">
              {openOrders.slice(0, 3).map((o) => (
                <li key={`o${o.id}`} className="flex items-center justify-between gap-3 py-2 text-xs">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">
                      {ORDER_TYPE_LABEL[o.orderType] ?? 'Order'} {o.side === Side.BUY ? 'buy' : 'sell'} {lookupToken(network, o.base)?.symbol ?? 'token'}
                    </span>
                    <span className="num block truncate text-mute">At {triggerText(o)}</span>
                  </span>
                  <span className="num sensitive shrink-0 font-semibold">{amountText(network, o)}</span>
                </li>
              ))}
              {plans.slice(0, 2).map((d) => (
                <li key={`d${d.id}`} className="flex items-center justify-between gap-3 py-2 text-xs">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">DCA buy {lookupToken(network, d.base)?.symbol ?? 'token'}</span>
                    <span className="num block truncate text-mute">
                      {d.executions} {d.executions === 1 ? 'buy' : 'buys'} so far, {d.status === DcaStatus.PAUSED ? 'paused' : 'active'}
                    </span>
                  </span>
                  <span className="num sensitive shrink-0 font-semibold">{formatToken(d.amountPerBuy, network.quote.decimals, 2)} {q} each</span>
                </li>
              ))}
            </ul>
          )}
          <a href={pagePath('dashboard', 'activity')} className="press mt-3 flex min-h-[40px] items-center justify-center rounded-full bg-raised text-sm font-semibold hover:bg-raised/70">
            Manage orders
          </a>
        </Card>
      </div>
    </div>
  )
}
