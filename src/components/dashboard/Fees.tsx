import { useMemo } from 'react'
import { clsx } from 'clsx'
import type { Address } from 'viem'
import { dayLabel, fillDays, rangeWords, toWeeks, type Range, usePnlStats } from '@/trading/stats'
import { usdc } from '@/trading/holdings'
import { money } from '@/trading/report'
import type { NetworkConfig } from '@/trading/networks'
import { BarChart, StackBar } from '../charts'
import { OrderTabs } from '../OrderTabs'
import { Button, Skeleton } from '../ui'
import { Card, Nothing, Stat, Usdc } from './bits'

/** What trading here has cost: the totals of the window, the daily figures and every fill's fees. */
export function Fees({ network, owner, range }: { network: NetworkConfig; owner: Address; range: Range }) {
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
  const fees = p ? { protocol: usdc(p.fees.protocol), flat: usdc(p.fees.flat), gas: usdc(p.fees.gas), total: usdc(p.fees.total) } : null
  const share = p && fees && usdc(p.volume) > 0 ? fees.total / usdc(p.volume) : null

  return (
    <div className="space-y-3">
      {stats.isError && !p ? (
        <Card>
          <Nothing action={<Button onClick={() => void stats.refetch()}>Try again</Button>}>Your fees could not be read just now.</Nothing>
        </Card>
      ) : !p || !fees ? (
        <>
          <Skeleton className="h-20" />
          <Skeleton className="h-56" />
        </>
      ) : (
        <div className={clsx('space-y-3', stats.isPlaceholderData && 'opacity-70')}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Fees paid" sub={rangeWords(range)} className="col-span-2 md:col-span-1">
              <Usdc value={fees.total} unit={false} />
            </Stat>
            <Stat label="Protocol" sub="Paid to Tactora">
              <Usdc value={fees.protocol} unit={false} />
            </Stat>
            <Stat label="Keeper" sub="Flat fee per fill">
              <Usdc value={fees.flat} unit={false} />
            </Stat>
            <Stat label="Gas" sub="Of the filling transactions">
              <Usdc value={fees.gas} unit={false} />
            </Stat>
            <Stat label="Of volume" sub="Fees against volume">
              {share === null ? '-' : `${(share * 100).toFixed(share < 0.001 ? 3 : 2)}%`}
            </Stat>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card title="Where the fees went">
              <StackBar
                stack={{
                  title: money(fees.total, q),
                  unit: q,
                  parts: [
                    { name: 'Protocol', value: fees.protocol, display: money(fees.protocol, q) },
                    { name: 'Keeper', value: fees.flat, display: money(fees.flat, q) },
                    { name: 'Gas', value: fees.gas, display: money(fees.gas, q) },
                  ],
                }}
              />
              <ul className="mt-3 space-y-1 border-t border-line pt-3 text-[11px] text-mute">
                <li>{p.gasKnownRows >= p.tradeCount ? 'Gas is counted for every fill.' : `Gas is counted for ${p.gasKnownRows} of ${p.tradeCount} fills.`}</li>
                {p.feeUnknownRows > 0 && <li>{p.feeUnknownRows === 1 ? '1 fill has' : `${p.feeUnknownRows} fills have`} no separate fee in the logs: a swap carries its fee in the price.</li>}
              </ul>
            </Card>
            <Card title={`Fees per ${per}`} note={`In ${q}`}>
              <div className="sensitive">
                <BarChart chart={{ kind: 'bars', title: 'Fees', unit: q, points: series.map((d) => ({ x: dayLabel(d.day, years), y: d.fees })) }} height={150} grid header={false} />
              </div>
            </Card>
          </div>
        </div>
      )}

      <Card title="Fees of each fill" flush>
        <OrderTabs network={network} only={['fees']} />
      </Card>
    </div>
  )
}
