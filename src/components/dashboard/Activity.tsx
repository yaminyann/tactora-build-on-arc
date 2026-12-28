import { averagePrice18, formatPrice18, formatToken } from '@/trading/math'
import { fmtPct, priceFmt } from '@/trading/format'
import { DCA_STATUS_LABEL } from '@/trading/types'
import type { AccountHoldings } from '@/trading/holdings'
import type { NetworkConfig } from '@/trading/networks'
import { lookupToken, Table } from '../OrderTables'
import { OrderTabs } from '../OrderTabs'
import { Empty, Panel } from '../ui'
import { Card } from './bits'

/** Every order, plan, fill and fee (the same tables as the Trade page), with how each DCA plan is doing against its entry. */
export function Activity({ network, holdings: h }: { network: NetworkConfig; holdings: AccountHoldings }) {
  const q = network.quote
  const usd = (v: bigint) => `${formatToken(v, q.decimals, 2)} ${q.symbol}`
  const plans = h.account.dcas
  return (
    <div className="space-y-4">
      {network.ordersAddress ? (
        <OrderTabs network={network} />
      ) : (
        <Panel glass>
          <Empty title="No order contract on this network">Orders and DCA appear here once an order contract is configured. Market swaps do not need one.</Empty>
        </Panel>
      )}
      {plans.length > 0 && (
        <Card title="DCA performance" note="Average price paid against the price now">
          <div className="sensitive">
            <Table
              head={['Token', 'Status', 'Buys', 'Spent', 'Bought', 'Avg. entry', 'Price now', 'Vs entry']}
              empty={{ title: 'No DCA plans', body: 'Create a recurring buy from the Trade page or the Agent.' }}
              rows={plans.map((d) => {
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
    </div>
  )
}
