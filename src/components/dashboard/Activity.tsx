import type { ReactNode } from 'react'
import type { Address } from 'viem'
import { averagePrice18, formatPrice18, formatToken } from '@/trading/math'
import { fmtPct, priceFmt } from '@/trading/format'
import { DCA_STATUS_LABEL, DcaStatus, Status } from '@/trading/types'
import { usdc, type AccountHoldings } from '@/trading/holdings'
import { usePnlStats } from '@/trading/stats'
import type { NetworkConfig } from '@/trading/networks'
import { lookupToken, Table } from '../OrderTables'
import { OrderTabs } from '../OrderTabs'
import { Empty } from '../ui'
import { Card, Stat, Usdc } from './bits'

export type ActivityView = 'orders' | 'trades' | 'dca'

const Tiles = ({ items }: { items: [label: string, value: ReactNode, sub: string][] }) => (
  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
    {items.map(([label, value, sub]) => (
      <Stat key={label} label={label} sub={sub}>
        {value}
      </Stat>
    ))}
  </div>
)

/**
 * Orders, fills and DCA plans, with the same tables as the Trade page under a few totals. The table card takes the rest of
 * the window, so an empty list is still a full page.
 */
export function Activity({ network, holdings: h, owner, view }: { network: NetworkConfig; holdings: AccountHoldings; owner: Address; view: ActivityView }) {
  const all = usePnlStats(network.chainId, owner, 0)
  const p = all.data
  const q = network.quote
  const { orders, dcas } = h.account
  const count = (status: number) => orders.filter((o) => o.status === status).length
  const plansIn = (status: number) => dcas.filter((d) => d.status === status).length
  const total = (values: bigint[]) => Number(values.reduce((s, v) => s + v, 0n)) / 10 ** q.decimals

  const tiles: Record<ActivityView, [string, ReactNode, string][]> = {
    orders: [
      ['Open orders', count(Status.OPEN), 'Waiting for their price'],
      ['In orders and plans', h.loading ? '-' : <Usdc key="l" value={h.locked} unit={false} />, q.symbol],
      ['Filled', count(Status.EXECUTED), 'Orders executed'],
      ['Cancelled or expired', count(Status.CANCELLED) + count(Status.EXPIRED), 'Escrow returned'],
    ],
    trades: [
      ['All-time trades', p ? p.tradeCount : '-', p ? `${p.activeDays} active ${p.activeDays === 1 ? 'day' : 'days'}` : ' '],
      ['All-time volume', p ? <Usdc key="v" value={usdc(p.volume)} unit={false} /> : '-', q.symbol],
      ['Buys and sells', p ? `${p.sides.buy.count} / ${p.sides.sell.count}` : '-', 'Buys, then sells'],
      ['Fees paid', p ? <Usdc key="f" value={usdc(p.fees.total)} unit={false} /> : '-', 'Protocol, keeper and gas'],
    ],
    dca: [
      ['Active plans', plansIn(DcaStatus.ACTIVE), 'Buying on schedule'],
      ['Paused', plansIn(DcaStatus.PAUSED), 'Resume them any time'],
      ['Spent so far', <Usdc key="s" value={total(dcas.map((d) => d.totalSpent))} unit={false} />, `${q.symbol}, all plans`],
      ['Left to spend', <Usdc key="b" value={total(dcas.filter((d) => d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED).map((d) => d.budgetRemaining))} unit={false} />, q.symbol],
    ],
  }

  const usd = (v: bigint) => `${formatToken(v, q.decimals, 2)} ${q.symbol}`
  return (
    <>
      <Tiles items={tiles[view]} />
      {!network.ordersAddress ? (
        <Card flush className="flex-1">
          <div className="flex flex-1 flex-col justify-center">
            <Empty title="No order contract on this network">Orders and DCA appear here once an order contract is configured. Market swaps do not need one.</Empty>
          </div>
        </Card>
      ) : view === 'orders' ? (
        <OrderTabs network={network} only={['open', 'history', 'positions']} className="flex-1" />
      ) : view === 'trades' ? (
        <Card title="Trade history" note="Order fills, DCA buys and market swaps" flush className="flex-1">
          <div className="flex flex-1 flex-col [&>*:only-child]:flex-1">
            <OrderTabs network={network} only={['trades']} />
          </div>
        </Card>
      ) : (
        <>
          <Card title="DCA plans" flush className="flex-1">
            <div className="flex flex-1 flex-col [&>*:only-child]:flex-1">
              <OrderTabs network={network} only={['dca']} />
            </div>
          </Card>
          {dcas.length > 0 && (
            <Card title="DCA performance" note="Average price paid against the price now" flush>
              <div className="sensitive">
                <Table
                  head={['Token', 'Status', 'Buys', 'Spent', 'Bought', 'Avg. entry', 'Price now', 'Vs entry']}
                  empty={{ title: 'No DCA plans', body: 'Create a recurring buy from the Trade page or the Agent.' }}
                  rows={dcas.map((d) => {
                    const t = lookupToken(network, d.base)
                    const avg = t ? averagePrice18(d.totalSpent, d.totalBought, t.decimals, q.decimals) : 0n
                    const now = h.priceOf(d.base)
                    const entry = avg > 0n ? Number(avg) / 1e18 : null
                    const diff = now !== null && entry ? now / entry - 1 : null
                    return [
                      t?.symbol ?? '-',
                      DCA_STATUS_LABEL[d.status],
                      d.executions,
                      usd(d.totalSpent),
                      t ? `${formatToken(d.totalBought, t.decimals, 6)} ${t.symbol}` : '-',
                      avg > 0n ? formatPrice18(avg) : '-',
                      now !== null ? priceFmt(now) : '-',
                      diff !== null ? (
                        <span key="d" className={diff >= 0 ? 'text-up' : 'text-down'}>
                          {fmtPct(diff)}
                        </span>
                      ) : (
                        '-'
                      ),
                    ]
                  })}
                />
              </div>
            </Card>
          )}
        </>
      )}
    </>
  )
}
