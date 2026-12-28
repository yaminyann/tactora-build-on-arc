import { useMemo } from 'react'
import type { Address } from 'viem'
import { dayLabel, fillDays, profitFactor, toWeeks, type Range, usePnlStats } from '@/trading/stats'
import { usdc } from '@/trading/holdings'
import { money } from '@/trading/report'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { TokenBase } from '../TokenIcon'
import { BarChart, BarListView, LineChart, StackBar } from '../charts'
import { Button, Skeleton } from '../ui'
import { Card, Nothing, RangePills, Stat, Usdc, shortAddress, toneOf } from './bits'
import { Heatmap } from './Heatmap'

export function Analytics({ network, owner, tokens, range, onRange }: {
  network: NetworkConfig
  owner: Address
  tokens: TokenInfo[]
  range: Range
  onRange: (r: Range) => void
}) {
  const { setPage } = useSettings()
  const stats = usePnlStats(network.chainId, owner, range)
  // The calendar always shows the last half year, whatever the period above it.
  const all = usePnlStats(network.chainId, owner, 0)
  const p = stats.data
  const q = network.quote.symbol
  const series = useMemo(() => {
    if (!p) return []
    const days = fillDays(p.daily, range)
    return days.length > 120 ? toWeeks(days) : days
  }, [p, range])
  const years = series.length > 0 && series[0].day.slice(0, 4) !== series[series.length - 1].day.slice(0, 4)
  const per = series.length > 1 && Date.parse(series[1].day) - Date.parse(series[0].day) > 86_400_000 ? 'week' : 'day'
  const token = (address: string) => [network.quote, ...tokens].find((t) => t.address.toLowerCase() === address.toLowerCase())
  const symbol = (address: string) => token(address)?.symbol ?? shortAddress(address)

  const head = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-mute">Your own trades through this app, read from the chain.</p>
      <RangePills value={range} onChange={onRange} />
    </div>
  )

  if (stats.isError && !p)
    return (
      <div className="space-y-4">
        {head}
        <Card>
          <Nothing action={<Button onClick={() => void stats.refetch()}>Try again</Button>}>Your trade history could not be read just now.</Nothing>
        </Card>
      </div>
    )
  if (!p)
    return (
      <div className="space-y-4">
        {head}
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
      </div>
    )

  const average = p.tradeCount > 0 ? usdc(p.volume) / p.tradeCount : null
  const factor = profitFactor(p.grossProfit, p.grossLoss)
  const best = p.best && usdc(p.best.realized) > 0 ? p.best : null
  const worst = p.worst && usdc(p.worst.realized) < 0 ? p.worst : null
  const buys = usdc(p.sides.buy.volume)
  const sells = usdc(p.sides.sell.volume)
  const fees = { protocol: usdc(p.fees.protocol), flat: usdc(p.fees.flat), gas: usdc(p.fees.gas) }
  const topType = Math.max(1e-9, ...p.types.map((t) => usdc(t.volume)))
  const empty = p.tradeCount === 0

  return (
    <div className={`space-y-4 ${stats.isPlaceholderData ? 'opacity-70' : ''}`}>
      {head}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Trades" sub={`${p.activeDays} active ${p.activeDays === 1 ? 'day' : 'days'}`}>
          {p.tradeCount}
        </Stat>
        <Stat label="Volume" sub={q}>
          <Usdc value={usdc(p.volume)} unit={false} />
        </Stat>
        <Stat label="Average trade" sub={q}>
          {average === null ? '-' : <Usdc value={average} unit={false} />}
        </Stat>
        <Stat label="Largest trade" sub={q}>
          {empty ? '-' : <Usdc value={usdc(p.largest)} unit={false} />}
        </Stat>
        <Stat label="Win rate" sub={p.closedCount > 0 ? `${p.wins} of ${p.closedCount} won` : 'No closed sells yet'}>
          {p.winRate === null ? '-' : `${Math.round(p.winRate * 100)}%`}
        </Stat>
        <Stat label="Profit factor" sub={factor !== null ? 'Total gains over total losses' : p.closedCount > 0 ? 'No losing sells yet' : 'Needs a closed sell'}>
          {factor === null ? '-' : factor.toFixed(2)}
        </Stat>
        <Stat label="Best sell" sub={best ? `${symbol(best.base)}, ${dayLabel(new Date(best.time * 1000).toISOString().slice(0, 10))}` : 'No gains yet'}>
          {best ? <Usdc value={usdc(best.realized)} signed unit={false} /> : '-'}
        </Stat>
        <Stat label="Worst sell" sub={worst ? `${symbol(worst.base)}, ${dayLabel(new Date(worst.time * 1000).toISOString().slice(0, 10))}` : 'No losses yet'}>
          {worst ? <Usdc value={usdc(worst.realized)} signed unit={false} /> : '-'}
        </Stat>
      </div>

      {empty ? (
        <Card>
          <Nothing action={<Button variant="primary" onClick={() => setPage('trade')}>Trade</Button>}>No trades in this period, so there is nothing to break down.</Nothing>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Volume" note={`Per ${per} in ${q}`}>
              <div className="sensitive">
                <BarChart chart={{ kind: 'bars', title: 'Volume', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.volume })) }} height={200} grid header={false} />
              </div>
            </Card>
            <Card title="Realized PnL" note={`Running total in ${q}`}>
              {p.closedCount === 0 ? (
                <Nothing>Realized profit and loss starts with your first sell.</Nothing>
              ) : (
                <div className="sensitive">
                  <LineChart chart={{ kind: 'line', title: 'Realized PnL', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.cumulative })) }} height={200} grid header={false} />
                </div>
              )}
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Buys and sells">
              <StackBar
                stack={{
                  title: 'Volume by side',
                  unit: q,
                  parts: [
                    { name: 'Bought', value: buys, display: money(buys, q) },
                    { name: 'Sold', value: sells, display: money(sells, q) },
                  ],
                }}
              />
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-4 border-t border-line pt-3 text-xs">
                {(
                  [
                    ['Buys', String(p.sides.buy.count), ''],
                    ['Sells', String(p.sides.sell.count), ''],
                    ['Average buy', p.sides.buy.count ? money(buys / p.sides.buy.count, q) : '-', 'sensitive'],
                    ['Average sell', p.sides.sell.count ? money(sells / p.sides.sell.count, q) : '-', 'sensitive'],
                    ['Gains from sells', money(usdc(p.grossProfit), q), usdc(p.grossProfit) > 0 ? 'sensitive text-up' : 'sensitive'],
                    ['Losses from sells', money(usdc(p.grossLoss), q), usdc(p.grossLoss) > 0 ? 'sensitive text-down' : 'sensitive'],
                  ] as const
                ).map(([label, value, cls]) => (
                  <div key={label} className="min-w-0">
                    <dt className="truncate text-mute">{label}</dt>
                    <dd className={`num mt-0.5 truncate text-sm font-semibold ${cls}`}>{value}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card title="Order types">
              <BarListView
                list={{
                  title: 'Volume by how the order was placed',
                  items: p.types.map((t) => ({ name: t.type, display: money(usdc(t.volume), q), value: usdc(t.volume), share: usdc(t.volume) / topType, tone: 'mute' as const, sub: `${t.count} ${t.count === 1 ? 'fill' : 'fills'}` })),
                }}
              />
            </Card>
          </div>

          <Card title="By token">
            <div className="overflow-x-auto">
              <table className="num w-full text-right text-xs">
                <thead className="text-mute">
                  <tr>
                    <th scope="col" className="py-2 text-left font-medium">Token</th>
                    <th scope="col" className="hidden px-2 py-2 font-medium sm:table-cell">Trades</th>
                    <th scope="col" className="px-2 py-2 font-medium">Volume</th>
                    <th scope="col" className="hidden px-2 py-2 font-medium sm:table-cell">Buys / sells</th>
                    <th scope="col" className="px-2 py-2 font-medium">Realized PnL</th>
                    <th scope="col" className="py-2 font-medium">Win rate</th>
                  </tr>
                </thead>
                <tbody>
                  {p.coins.map((c) => {
                    const t = token(c.base)
                    const closed = c.wins + c.losses
                    const r = usdc(c.realized)
                    return (
                      <tr key={c.base} className="border-t border-line">
                        <th scope="row" className="py-2 text-left font-semibold">
                          <span className="flex items-center gap-2">
                            {t && <TokenBase token={t} size={18} />}
                            {symbol(c.base)}
                          </span>
                        </th>
                        <td className="hidden px-2 py-2 sm:table-cell">{c.count}</td>
                        <td className="sensitive px-2 py-2">{money(usdc(c.volume), '').trim()}</td>
                        <td className="hidden px-2 py-2 sm:table-cell">
                          {c.buys} / {c.sells}
                        </td>
                        <td className={`sensitive px-2 py-2 font-semibold ${toneOf(r) === 'up' ? 'text-up' : toneOf(r) === 'down' ? 'text-down' : ''}`}>{closed > 0 ? money(r, '', true).trim() : '-'}</td>
                        <td className="py-2">{closed > 0 ? `${Math.round((c.wins / closed) * 100)}%` : '-'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Fees" note={`${money(usdc(p.fees.total), q)} in this period`}>
              <StackBar
                stack={{
                  title: 'Where the fees went',
                  unit: q,
                  parts: [
                    { name: 'Protocol', value: fees.protocol, display: money(fees.protocol, q) },
                    { name: 'Keeper', value: fees.flat, display: money(fees.flat, q) },
                    { name: 'Gas', value: fees.gas, display: money(fees.gas, q) },
                  ],
                }}
              />
              <ul className="mt-3 space-y-1 text-[11px] text-mute">
                <li>{p.gasKnownRows >= p.tradeCount ? 'Gas is counted for every fill.' : `Gas is counted for ${p.gasKnownRows} of ${p.tradeCount} fills.`}</li>
                {p.feeUnknownRows > 0 && <li>{p.feeUnknownRows === 1 ? '1 fill has' : `${p.feeUnknownRows} fills have`} no separate fee in the logs: a swap carries its fee in the price.</li>}
              </ul>
            </Card>
            <Card title="Fees per day" note={`Per ${per} in ${q}`}>
              <div className="sensitive">
                <BarChart chart={{ kind: 'bars', title: 'Fees', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.fees })) }} height={160} grid header={false} />
              </div>
            </Card>
          </div>
        </>
      )}

      <Card title="Trading calendar" note="Each square is a day">
        {all.isLoading && !all.data ? <Skeleton className="h-28" /> : <Heatmap daily={all.data?.daily ?? []} />}
      </Card>

      {p.unmatchedSells > 0 && <p className="text-[11px] text-mute">{p.unmatchedSells} sells of coins that were not bought here have no known cost: they count in volume, not in PnL or win rate.</p>}
      {p.truncated && <p className="text-[11px] text-mute">Only the newest trades were read, so the oldest ones are not in these figures.</p>}
    </div>
  )
}
