/**
 * Under the chart: the newest trades of the token's Arc pool (read from the chain by the server) and what the pool is.
 * Real trades only; a pool the server cannot read says so.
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
import { Panel, Segmented, Skeleton } from './ui'

type Tab = 'trades' | 'pool'
const SHOWN = 12

export function MarketActivity({ network, token, view }: { network: NetworkConfig; token: TokenInfo; view: TokenView | undefined }) {
  const [tab, setTab] = useState<Tab>('trades')
  const [all, setAll] = useState(false)
  const recent = useRecentTrades(network.chainId, token.address, tab === 'trades')
  const now = useNowSeconds()
  const pool = view?.market ?? null
  const trades = recent.data?.trades ?? []

  return (
    <Panel glass className="p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented value={tab} onChange={setTab} options={[{ id: 'trades', label: 'Recent trades' }, { id: 'pool', label: 'Pool info' }]} />
        {pool && (
          <span className="text-[11px] text-mute">
            {dexName(pool.dex)} pool, {pool.symbol}/{pool.quoteSymbol}
          </span>
        )}
      </div>

      <div className="mt-3 rounded-2xl bg-panel px-3 py-1 sm:px-4">
        {tab === 'trades' ? (
          recent.isLoading ? (
            <Rows />
          ) : recent.isError && !recent.data ? (
            <Note>Trades are temporarily unavailable.</Note>
          ) : recent.data?.reason === 'no_pool' ? (
            <Note>No DEX pool with liquidity was found for {token.symbol}, so there are no trades to show.</Note>
          ) : recent.data && !recent.data.indexed ? (
            <Note>This pool's trades cannot be read from the chain yet. Its price and chart come from the market services.</Note>
          ) : trades.length === 0 ? (
            <Note>No trades in this pool in the last week.</Note>
          ) : (
            <>
              <table className="w-full table-fixed text-[13px]">
                <thead>
                  <tr className="text-left text-[11px] text-mute">
                    <th className="w-[20%] py-2 font-medium">Time</th>
                    <th className="w-[14%] py-2 font-medium">Side</th>
                    <th className="py-2 text-right font-medium">Price (USD)</th>
                    <th className="hidden py-2 text-right font-medium sm:table-cell">{token.symbol}</th>
                    <th className="py-2 text-right font-medium">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/60">
                  {(all ? trades : trades.slice(0, SHOWN)).map((t, i) => (
                    <tr key={`${t.tx}:${i}`}>
                      <td className="num py-1.5">
                        <a href={buildTxExplorerUrl(network.chainId, t.tx)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[28px] items-center gap-1 text-mute hover:text-ink" aria-label={`Open the transaction from ${fmtAgo(now - t.time)} ago`}>
                          {fmtAgo(now - t.time)} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </td>
                      <td className={clsx('py-1.5 font-semibold', t.side === 'buy' ? 'text-up' : 'text-down')}>{t.side === 'buy' ? 'Buy' : 'Sell'}</td>
                      <td className="num truncate py-1.5 text-right">{priceFmt(t.priceUsd)}</td>
                      <td className="num hidden truncate py-1.5 text-right sm:table-cell">{compactAmount(t.amount)}</td>
                      <td className="num truncate py-1.5 text-right font-medium">{compactUsd(t.valueUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {trades.length > SHOWN && (
                <button onClick={() => setAll((v) => !v)} className="my-1.5 min-h-[36px] w-full rounded-full text-xs font-semibold text-mute hover:bg-raised hover:text-ink">
                  {all ? 'Show fewer' : `Show ${trades.length} trades`}
                </button>
              )}
            </>
          )
        ) : (
          <PoolFacts network={network} token={token} view={view} />
        )}
      </div>
    </Panel>
  )
}

function Rows() {
  return (
    <div className="space-y-2 py-3">
      {[0, 1, 2, 3, 4].map((i) => (
        <Skeleton key={i} className="h-5 w-full" />
      ))}
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-xs text-mute">{children}</p>
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[38px] items-center justify-between gap-3 py-1.5">
      <dt className="text-mute">{label}</dt>
      <dd className="num min-w-0 text-right font-medium">{children}</dd>
    </div>
  )
}

/** An address to read, copy, or open on the explorer. */
function AddressLine({ network, address }: { network: NetworkConfig; address: string }) {
  const copy = () => void navigator.clipboard?.writeText(address).then(() => toast.success('Address copied'))
  return (
    <span className="inline-flex items-center gap-1">
      <span title={address}>{shortAddr(address)}</span>
      <button onClick={copy} aria-label="Copy address" className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-full text-mute hover:bg-raised hover:text-ink">
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" aria-label="Open on the explorer" className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-full text-mute hover:bg-raised hover:text-ink">
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </span>
  )
}

function PoolFacts({ network, token, view }: { network: NetworkConfig; token: TokenInfo; view: TokenView | undefined }) {
  if (!view) return <Rows />
  const pool = view.market
  const stats = view.stats
  const buys = stats?.buys ?? 0
  const sells = stats?.sells ?? 0
  const buyShare = buys + sells > 0 ? (buys / (buys + sells)) * 100 : null
  // A 32-byte v4 pool id is not an address, so it has no explorer page of its own.
  const poolAddress = pool && pool.pair.length === 42 ? pool.pair : null

  return (
    <dl className="divide-y divide-line/60 text-[13px]">
      <Fact label="Token contract">
        <AddressLine network={network} address={token.address} />
      </Fact>
      {!pool ? (
        <Note>No DEX pool with liquidity was found for {token.symbol}.</Note>
      ) : (
        <>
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
          <Fact label="Pool price">{priceFmt(pool.priceUsd)} USD</Fact>
          <Fact label="Liquidity">{compactUsd(pool.liquidityUsd)}</Fact>
          <Fact label="24h volume">{compactUsd(pool.volume24hUsd)}</Fact>
          {stats?.trades !== null && stats?.trades !== undefined && (
            <div className="py-2.5">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-mute">24h trades</dt>
                <dd className="num font-medium">{fmtNum(stats.trades, 0)}</dd>
              </div>
              {buyShare !== null && (
                <div className="mt-2">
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
          )}
          {stats?.fdvUsd ? <Fact label="Fully diluted value">{compactUsd(stats.fdvUsd)}</Fact> : null}
        </>
      )}
    </dl>
  )
}
