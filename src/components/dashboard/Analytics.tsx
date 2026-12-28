import { useMemo } from 'react'
import { clsx } from 'clsx'
import type { Address } from 'viem'
import { byWeekday, dayLabel, fillDays, profitFactor, toWeeks, type Range, usePnlStats } from '@/trading/stats'
import { usdc } from '@/trading/holdings'
import { money } from '@/trading/report'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { TokenBase } from '../TokenIcon'
import { BarChart, BarListView, SignedBars, StackBar } from '../charts'
import { Button, Skeleton } from '../ui'
import { Card, MiniButton, Nothing, Stat, Usdc, shortAddress, toneClass } from './bits'

const day = (t: number) => dayLabel(new Date(t * 1000).toISOString().slice(0, 10))

export function Analytics({ network, owner, tokens, range }: { network: NetworkConfig; owner: Address; tokens: TokenInfo[]; range: Range }) {
  const { setPage } = useSettings()
  const stats = usePnlStats(network.chainId, owner, range)
  const p = stats.data
  const q = network.quote.symbol
  const series = useMemo(() => {
    if (!p) return []
    const days = fillDays(p.daily, range || (p.daily.length ? 0 : 30))
    return days.length > 120 ? toWeeks(days) : days
  }, [p, range])
  const years = series.length > 0 && series[0].day.slice(0, 4) !== series[series.length - 1].day.slice(0, 4)
  const per = series.length > 1 && Date.parse(series[1].day) - Date.parse(series[0].day) > 86_400_000 ? 'week' : 'day'
  const token = (address: string) => [network.quote, ...tokens].find((t) => t.address.toLowerCase() === address.toLowerCase())
  const symbol = (address: string) => token(address)?.symbol ?? shortAddress(address)

  if (stats.isError && !p)
    return (
      <Card>
        <Nothing action={<Button onClick={() => void stats.refetch()}>Try again</Button>}>Your trade history could not be read just now.</Nothing>
      </Card>
    )
  if (!p)
    return (
      <div className="space-y-3">
        <Skeleton className="h-20" />
        <Skeleton className="h-64" />
      </div>
    )

  const average = p.tradeCount > 0 ? usdc(p.volume) / p.tradeCount : null
  const factor = profitFactor(p.grossProfit, p.grossLoss)
  const best = p.best && usdc(p.best.realized) > 0 ? p.best : null
  const worst = p.worst && usdc(p.worst.realized) < 0 ? p.worst : null
  const buys = usdc(p.sides.buy.volume)
  const sells = usdc(p.sides.sell.volume)
  const topType = Math.max(1e-9, ...p.types.map((t) => usdc(t.volume)))
  const empty = p.tradeCount === 0

  return (
    <div className={clsx('space-y-3', stats.isPlaceholderData && 'opacity-70')}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8">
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
        <Stat label="Profit factor" sub={factor !== null ? 'Gains over losses' : p.closedCount > 0 ? 'No losing sells yet' : 'Needs a closed sell'}>
          {factor === null ? '-' : factor.toFixed(2)}
        </Stat>
        <Stat label="Best sell" sub={best ? `${symbol(best.base)}, ${day(best.time)}` : 'No gains yet'}>
          {best ? <Usdc value={usdc(best.realized)} signed unit={false} /> : '-'}
        </Stat>
        <Stat label="Worst sell" sub={worst ? `${symbol(worst.base)}, ${day(worst.time)}` : 'No losses yet'}>
          {worst ? <Usdc value={usdc(worst.realized)} signed unit={false} /> : '-'}
        </Stat>
      </div>

      {empty ? (
        <Card>
          <Nothing action={<MiniButton onClick={() => setPage('trade')}>Trade</MiniButton>}>No trades in this period, so there is nothing to break down.</Nothing>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            <Card title="Volume" note={`Per ${per} in ${q}`}>
              <div className="sensitive">
                <BarChart chart={{ kind: 'bars', title: 'Volume', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.volume })) }} height={210} grid header={false} />
              </div>
            </Card>
            <Card title="Gains and losses" note={`Realized per ${per} in ${q}`}>
              {p.closedCount === 0 ? (
                <Nothing>Profit and loss starts with your first sell.</Nothing>
              ) : (
                <div className="sensitive flex flex-1 flex-col justify-center">
                  <SignedBars title={`Realized PnL per ${per}`} unit={q} points={series.map((d) => ({ x: dayLabel(d.day, years), y: d.realized }))} height={210} />
                </div>
              )}
            </Card>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-3">
              <Card title="Buys and sells" note="Volume by side">
                <StackBar
                  stack={{
                    title: `${p.sides.buy.count} buys, ${p.sides.sell.count} sells`,
                    unit: q,
                    parts: [
                      { name: 'Bought', value: buys, display: money(buys, q) },
                      { name: 'Sold', value: sells, display: money(sells, q) },
                    ],
                  }}
                />
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3 border-t border-line pt-3 text-xs">
                  {(
                    [
                      ['Average buy', p.sides.buy.count ? money(buys / p.sides.buy.count, q) : '-', ''],
                      ['Average sell', p.sides.sell.count ? money(sells / p.sides.sell.count, q) : '-', ''],
                      ['Gains from sells', money(usdc(p.grossProfit), q), usdc(p.grossProfit) > 0 ? 'text-up' : ''],
                      ['Losses from sells', money(usdc(p.grossLoss), q), usdc(p.grossLoss) > 0 ? 'text-down' : ''],
                    ] as const
                  ).map(([label, value, cls]) => (
                    <div key={label} className="min-w-0">
                      <dt className="truncate text-mute">{label}</dt>
                      <dd className={clsx('num sensitive mt-0.5 truncate text-sm font-semibold', cls)}>{value}</dd>
                    </div>
                  ))}
                </dl>
              </Card>
              <Card title="By day of the week" note={`Volume in ${q}`} className="flex-1">
                <div className="sensitive flex flex-1 flex-col justify-end">
                  <BarChart chart={{ kind: 'bars', title: 'Volume by weekday', unit: q, points: byWeekday(p.daily).map((d) => ({ x: d.day, y: d.volume })) }} height={130} grid header={false} />
                </div>
              </Card>
            </div>
            <Card title="Order types" note="Volume by how it was placed">
              <BarListView
                list={{
                  title: '',
                  items: p.types.map((t) => ({ name: t.type, display: money(usdc(t.volume), q), value: usdc(t.volume), share: usdc(t.volume) / topType, tone: 'mute' as const, sub: `${t.count} ${t.count === 1 ? 'fill' : 'fills'}` })),
                }}
              />
            </Card>
          </div>

          <Card title="By token" flush>
            <div className="overflow-x-auto">
              <table className="num w-full text-right text-xs">
                <thead className="text-mute">
                  <tr>
                    <th scope="col" className="py-2 pl-4 text-left font-medium">Token</th>
                    <th scope="col" className="hidden px-2 py-2 font-medium sm:table-cell">Trades</th>
                    <th scope="col" className="px-2 py-2 font-medium">Volume</th>
                    <th scope="col" className="hidden px-2 py-2 font-medium sm:table-cell">Buys / sells</th>
                    <th scope="col" className="px-2 py-2 font-medium">Realized PnL</th>
                    <th scope="col" className="py-2 pr-4 font-medium">Win rate</th>
                  </tr>
                </thead>
                <tbody>
                  {p.coins.map((c) => {
                    const t = token(c.base)
                    const closed = c.wins + c.losses
                    const r = usdc(c.realized)
                    return (
                      <tr key={c.base} className="border-t border-line">
                        <th scope="row" className="py-2 pl-4 text-left font-semibold">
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
                        <td className={clsx('sensitive px-2 py-2 font-semibold', toneClass(r))}>{closed > 0 ? money(r, '', true).trim() : '-'}</td>
                        <td className="py-2 pr-4">{closed > 0 ? `${Math.round((c.wins / closed) * 100)}%` : '-'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      {p.unmatchedSells > 0 && <p className="text-[11px] text-mute">{p.unmatchedSells} sells of coins that were not bought here have no known cost: they count in volume, not in PnL or win rate.</p>}
      {p.truncated && <p className="text-[11px] text-mute">Only the newest trades were read, so the oldest ones are not in these figures.</p>}
    </div>
  )
}
