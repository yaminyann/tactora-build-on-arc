import type { Holdings } from '@/trading/holdings'
import type { TokenInfo } from '@/trading/networks'
import { money } from '@/trading/report'
import { TokenBase } from '../TokenIcon'
import { Nothing } from './bits'

const TOP = 5

/** Where the account's value sits: the biggest holdings as bars, the rest added up as one. */
export function Allocation({ h }: { h: Holdings }) {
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
              <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(share > 0 ? 1.5 : 0, share * 100)}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}
