/**
 * What the wallet holds and what its open orders hold, priced from the token's Arc pool (the same board as the Markets
 * page) or, without one, from the contract oracle. A token neither can price shows a dash.
 */
import { clsx } from 'clsx'
import { formatUnits } from 'viem'
import { useAccountSummary } from '@/trading/account'
import { changeText, priceText, rowsFromBoard, useMainnetBoard } from '@/trading/markets'
import { compactAmount, compactUsd } from '@/trading/format'
import type { NetworkConfig } from '@/trading/networks'
import { Empty, Skeleton } from './ui'
import { TokenBase } from './TokenIcon'

export function HoldingsTable({ network, onPick }: { network: NetworkConfig; onPick: (address: string) => void }) {
  const account = useAccountSummary(network)
  const board = useMainnetBoard()

  if (account.loading)
    return (
      <div className="space-y-2 p-3">
        <Skeleton className="h-7" />
        <Skeleton className="h-7" />
      </div>
    )

  const markets = new Map(rowsFromBoard(board.data).map((r) => [r.address.toLowerCase(), r]))
  const rows = account.rows
    .filter((r) => r.available + r.locked > 0n)
    .map((r) => {
      const quote = r.token.address === network.quote.address
      const market = quote ? undefined : markets.get(r.token.address.toLowerCase())
      const units = Number(formatUnits(r.available + r.locked, r.token.decimals))
      const value = quote ? units : market ? units * market.price : r.value !== null ? Number(formatUnits(r.value, network.quote.decimals)) : null
      return { ...r, quote, market, units, value }
    })
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1))

  if (rows.length === 0) return <Empty title="Nothing here yet">Tokens in this wallet, and funds held by your open orders, appear here.</Empty>

  return (
    <div className="thin-scroll overflow-x-auto">
      <table className="w-full min-w-[560px] text-xs">
        <thead>
          <tr className="border-b border-line/60 text-[11px] text-mute">
            <th className="px-3 py-2 text-left font-medium">Token</th>
            <th className="py-2 text-right font-medium">Balance</th>
            <th className="py-2 text-right font-medium">In orders</th>
            <th className="py-2 text-right font-medium">Price</th>
            <th className="py-2 text-right font-medium">Value</th>
            <th className="px-3 py-2 text-right font-medium">24h</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {rows.map((r) => {
            const pct = r.market?.change24hPct ?? null
            const name = (
              <span className="flex items-center gap-2">
                <TokenBase token={r.token} size={18} />
                <span className="font-semibold">{r.token.symbol}</span>
              </span>
            )
            return (
              <tr key={r.token.address}>
                <td className="px-3 py-1.5">
                  {r.quote ? (
                    name
                  ) : (
                    <button type="button" onClick={() => onPick(r.token.address)} className="min-h-[28px] rounded-full pr-2 hover:bg-raised" aria-label={`Trade ${r.token.symbol}`}>
                      {name}
                    </button>
                  )}
                </td>
                <td className="num sensitive py-1.5 text-right">{compactAmount(Number(formatUnits(r.available, r.token.decimals)))}</td>
                <td className="num sensitive py-1.5 text-right text-mute">{r.locked > 0n ? compactAmount(Number(formatUnits(r.locked, r.token.decimals))) : '-'}</td>
                <td className="num py-1.5 text-right">{r.quote ? '$1' : r.market ? `$${priceText(r.market.price)}` : '-'}</td>
                <td className="num sensitive py-1.5 text-right font-medium">{compactUsd(r.value)}</td>
                <td className={clsx('num px-3 py-1.5 text-right', pct === null ? 'text-mute' : pct >= 0 ? 'text-up' : 'text-down')}>{r.quote ? '-' : changeText(pct)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
