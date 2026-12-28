import { clsx } from 'clsx'
import { formatUnits, type Address } from 'viem'
import { pagePath } from '@/lib/route'
import { useActivity, type ActivityRowDto } from '@/trading/activity'
import { compactAmount, fmtDateTime } from '@/trading/format'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { Skeleton } from '../ui'
import { Card, CardLink, MiniButton, Nothing, TxLink } from './bits'

const SHOWN = 8

interface Told {
  side: 'Buy' | 'Sell' | 'Swap'
  pair: string
  /** The coin's amount. */
  lead: string
  /** What it was bought or sold for. */
  against: string
}

/** A trade in words. The coin's amount leads and USDC is what it went for, so a sell reads "75 EURC for 85 USDC". */
function tell(row: ActivityRowDto, network: NetworkConfig, tokens: TokenInfo[]): Told {
  const find = (a: string | null) => (a ? [network.quote, ...tokens].find((t) => t.address.toLowerCase() === a.toLowerCase()) : undefined)
  const buy = row.side === 'buy'
  const base = find(row.base)
  const spend = row.kind === 'swap' ? find(row.sellToken) : buy ? network.quote : base
  const get = row.kind === 'swap' ? find(row.buyToken) : buy ? base : network.quote
  const amount = (v: string | null, t: TokenInfo | undefined) => (v !== null && t ? `${compactAmount(Number(formatUnits(BigInt(v), t.decimals)))} ${t.symbol}` : '-')
  // A swap between two coins has no USDC side, so it is named by the two.
  const usdcLeg = row.kind !== 'swap' || spend?.address === network.quote.address || get?.address === network.quote.address
  const sold = usdcLeg && !buy
  return {
    side: usdcLeg ? (buy ? 'Buy' : 'Sell') : 'Swap',
    pair: usdcLeg ? (base ? `${base.symbol}/${network.quote.symbol}` : '-') : `${spend?.symbol ?? '?'} to ${get?.symbol ?? '?'}`,
    lead: sold ? amount(row.amountIn, spend) : amount(row.net, get),
    against: sold ? amount(row.net, get) : amount(row.amountIn, spend),
  }
}

const SIDE = { Buy: 'bg-pill-up text-up', Sell: 'bg-pill-down text-down', Swap: 'bg-raised text-mute' } as const

const Side = ({ side }: { side: Told['side'] }) => <span className={clsx('inline-block w-10 rounded-full py-0.5 text-center text-xs font-semibold', SIDE[side])}>{side}</span>

/** The last fills, newest first. Full figures, fees included, are under Trade history. */
export function RecentTrades({ network, owner, tokens, className }: { network: NetworkConfig; owner: Address; tokens: TokenInfo[]; className?: string }) {
  const { setPage } = useSettings()
  const recent = useActivity(network.chainId, owner, 1)
  const rows = (recent.data?.rows.slice(0, SHOWN) ?? []).map((row) => ({ row, told: tell(row, network, tokens) }))
  return (
    <Card title="Recent trades" action={<CardLink href={pagePath('dashboard', 'trades')}>All trades</CardLink>} className={className} flush>
      {recent.isLoading ? (
        <div className="p-4">
          <Skeleton className="h-40" />
        </div>
      ) : recent.isError && !recent.data ? (
        <div className="flex flex-1 p-4">
          <Nothing>Your trades could not be read just now.</Nothing>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-1 p-4">
          <Nothing action={<MiniButton onClick={() => setPage('trade')}>Make your first trade</MiniButton>}>No trades yet.</Nothing>
        </div>
      ) : (
        <>
          <table className="num hidden w-full text-left text-xs sm:table">
            <thead className="text-mute">
              <tr>
                <th scope="col" className="py-2 pl-4 pr-2 font-medium">Pair</th>
                <th scope="col" className="px-2 py-2 font-medium">Side</th>
                <th scope="col" className="hidden px-2 py-2 font-medium md:table-cell">Type</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Amount</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">For</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Time</th>
                <th scope="col" className="w-10 py-2 pr-3">
                  <span className="sr-only">Transaction</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ row, told }, i) => (
                <tr key={`${row.txHash}-${i}`} className="border-t border-line hover:bg-raised/40">
                  <th scope="row" className="py-1.5 pl-4 pr-2 font-semibold">{told.pair}</th>
                  <td className="px-2 py-1.5">
                    <Side side={told.side} />
                  </td>
                  <td className="hidden px-2 py-1.5 text-mute md:table-cell">{row.type}</td>
                  <td className="sensitive px-2 py-1.5 text-right font-semibold">{told.lead}</td>
                  <td className="sensitive px-2 py-1.5 text-right">{told.against}</td>
                  <td className="px-2 py-1.5 text-right text-mute">{fmtDateTime(row.time)}</td>
                  <td className="py-1.5 pr-3 text-right">
                    <TxLink chainId={network.chainId} hash={row.txHash} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y divide-line px-4 sm:hidden">
            {rows.map(({ row, told }, i) => (
              <li key={`${row.txHash}-${i}`} className="flex items-center gap-3 py-2 text-xs">
                <Side side={told.side} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{told.pair}</span>
                  <span className="block truncate text-mute">
                    {row.type}, {fmtDateTime(row.time)}
                  </span>
                </span>
                <span className="num sensitive shrink-0 text-right">
                  <span className="block font-semibold">{told.lead}</span>
                  <span className="block text-mute">for {told.against}</span>
                </span>
                <TxLink chainId={network.chainId} hash={row.txHash} />
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}
