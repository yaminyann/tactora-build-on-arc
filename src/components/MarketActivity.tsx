/**
 * The token's Arc pool beside and under the chart: its newest trades (read from the chain by the server) and what the
 * pool is. Real trades only; a pool the server cannot read says so.
 */
import { useState, type ReactNode } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import { buildAddressExplorerUrl, buildTxExplorerUrl } from '@/onchain-facts'
import { compactAmount, compactUsd, dexName, fmtAgo, fmtNum, priceFmt, shortAddr } from '@/trading/format'
import { useNowSeconds } from '@/trading/hooks'
import { useRecentTrades, type TokenView } from '@/trading/market'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { Skeleton } from './ui'

const SHOWN = 15

/** `narrow` is the column beside the chart: price (coloured by side), value and age, the newest at the top. */
export function RecentTradeList({ network, token, narrow }: { network: NetworkConfig; token: TokenInfo; narrow?: boolean }) {
  const [all, setAll] = useState(false)
  const recent = useRecentTrades(network.chainId, token.address, true)
  const now = useNowSeconds()
  const trades = recent.data?.trades ?? []

  if (recent.isLoading) return <Rows />
  if (recent.isError && !recent.data) return <Note>Trades are temporarily unavailable.</Note>
  if (recent.data?.reason === 'no_pool') return <Note>No DEX pool with liquidity was found for {token.symbol}, so there are no trades to show.</Note>
  if (recent.data && !recent.data.indexed) return <Note>This pool's trades cannot be read from the chain yet. Its price and chart come from the market services.</Note>
  if (trades.length === 0) return <Note>No trades in this pool in the last week.</Note>

  const link = (tx: string, at: number, children: ReactNode) => (
    <a href={buildTxExplorerUrl(network.chainId, tx)} target="_blank" rel="noopener noreferrer" className="hover:text-ink hover:underline" aria-label={`Open the transaction from ${fmtAgo(now - at)} ago`}>
      {children}
    </a>
  )

  if (narrow) {
    return (
      <table className="w-full table-fixed text-xs">
        <thead className="sticky top-0 bg-panel">
          <tr className="text-[11px] text-mute">
            <th className="py-1.5 text-left font-medium">Price (USD)</th>
            <th className="py-1.5 text-right font-medium">Value</th>
            <th className="w-[22%] py-1.5 text-right font-medium">Age</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((t, i) => (
            <tr key={`${t.tx}:${i}`}>
              <td className={clsx('num truncate py-[3px] font-medium', t.side === 'buy' ? 'text-up' : 'text-down')}>
                <span className="sr-only">{t.side === 'buy' ? 'Buy at ' : 'Sell at '}</span>
                {priceFmt(t.priceUsd)}
              </td>
              <td className="num truncate py-[3px] text-right">{compactUsd(t.valueUsd)}</td>
              <td className="num py-[3px] text-right text-mute">{link(t.tx, t.time, fmtAgo(now - t.time))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  return (
    <>
      <table className="w-full table-fixed text-xs">
        <thead>
          <tr className="text-left text-[11px] text-mute">
            <th className="w-[16%] px-3 py-2 font-medium">Time</th>
            <th className="w-[12%] py-2 font-medium">Side</th>
            <th className="py-2 text-right font-medium">Price (USD)</th>
            <th className="hidden py-2 text-right font-medium sm:table-cell">{token.symbol}</th>
            <th className="px-3 py-2 text-right font-medium">Value</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {(all ? trades : trades.slice(0, SHOWN)).map((t, i) => (
            <tr key={`${t.tx}:${i}`}>
              <td className="num px-3 py-1.5 text-mute">{link(t.tx, t.time, <>{fmtAgo(now - t.time)} ago</>)}</td>
              <td className={clsx('py-1.5 font-semibold', t.side === 'buy' ? 'text-up' : 'text-down')}>{t.side === 'buy' ? 'Buy' : 'Sell'}</td>
              <td className="num truncate py-1.5 text-right">{priceFmt(t.priceUsd)}</td>
              <td className="num hidden truncate py-1.5 text-right sm:table-cell">{compactAmount(t.amount)}</td>
              <td className="num truncate px-3 py-1.5 text-right font-medium">{compactUsd(t.valueUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {trades.length > SHOWN && (
        <button onClick={() => setAll((v) => !v)} className="my-1.5 min-h-[32px] w-full text-xs font-semibold text-mute hover:text-ink">
          {all ? 'Show fewer' : `Show all ${trades.length}`}
        </button>
      )}
    </>
  )
}

function Rows() {
  return (
    <div className="space-y-2 p-3">
      {[0, 1, 2, 3, 4].map((i) => (
        <Skeleton key={i} className="h-4 w-full" />
      ))}
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-3 py-6 text-center text-xs text-mute">{children}</p>
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[34px] items-center justify-between gap-3">
      <dt className="text-mute">{label}</dt>
      <dd className="num min-w-0 truncate text-right font-medium">{children}</dd>
    </div>
  )
}

/** An address to read, copy, or open on the explorer. */
function AddressLine({ network, address }: { network: NetworkConfig; address: string }) {
  const copy = () => void navigator.clipboard?.writeText(address).then(() => toast.success('Address copied'))
  return (
    <span className="inline-flex items-center gap-1">
      <span title={address}>{shortAddr(address)}</span>
      <button onClick={copy} aria-label="Copy address" className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full text-mute hover:bg-raised hover:text-ink">
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" aria-label="Open on the explorer" className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full text-mute hover:bg-raised hover:text-ink">
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </span>
  )
}

/** The chart card's "Info" tab: the token, its deepest pool and the last day of that pool. */
export function PoolFacts({ network, token, view }: { network: NetworkConfig; token: TokenInfo; view: TokenView | undefined }) {
  if (!view) return <Rows />
  const pool = view.market
  const stats = view.stats
  const buys = stats?.buys ?? 0
  const sells = stats?.sells ?? 0
  const buyShare = buys + sells > 0 ? (buys / (buys + sells)) * 100 : null
  // A 32-byte v4 pool id is not an address, so it has no explorer page of its own.
  const poolAddress = pool && pool.pair.length === 42 ? pool.pair : null

  return (
    <div className="rounded-2xl bg-panel px-3 py-1 text-[13px] sm:px-4">
      <dl className="grid gap-x-8 divide-line/60 sm:grid-cols-2">
        <Fact label="Name">{token.name}</Fact>
        <Fact label="Token contract">
          <AddressLine network={network} address={token.address} />
        </Fact>
        <Fact label="Decimals">{token.decimals}</Fact>
        {pool && (
          <>
            <Fact label="DEX">
              {dexName(pool.dex)}, {pool.symbol}/{pool.quoteSymbol}
            </Fact>
            <Fact label="Pool">
              {poolAddress ? (
                <AddressLine network={network} address={poolAddress} />
              ) : pool.url ? (
                <a href={pool.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
                  {shortAddr(pool.pair)} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : (
                shortAddr(pool.pair)
              )}
            </Fact>
            <Fact label="Pool price">${priceFmt(pool.priceUsd)}</Fact>
            <Fact label="Liquidity">{compactUsd(pool.liquidityUsd)}</Fact>
            <Fact label="24h volume">{compactUsd(pool.volume24hUsd)}</Fact>
            <Fact label="Fully diluted value">{compactUsd(stats?.fdvUsd)}</Fact>
            <Fact label="24h trades">{stats?.trades != null ? fmtNum(stats.trades, 0) : '-'}</Fact>
          </>
        )}
      </dl>
      {!pool && <Note>No DEX pool with liquidity was found for {token.symbol}.</Note>}
      {buyShare !== null && (
        <div className="border-t border-line/60 py-2.5">
          <div className="flex h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
            <div className="bg-up" style={{ width: `${buyShare}%` }} />
            <div className="flex-1 bg-down" />
          </div>
          <div className="num mt-1 flex justify-between text-[11px]">
            <span className="text-up">Buys {fmtNum(buys, 0)}</span>
            <span className="text-down">Sells {fmtNum(sells, 0)}</span>
          </div>
        </div>
      )}
    </div>
  )
}
