import { useMemo, useState } from 'react'
import type { Address } from 'viem'
import { ArrowDownToLine, Search } from 'lucide-react'
import { openPositions, type Holding, type Holdings } from '@/trading/holdings'
import { usePnlStats } from '@/trading/stats'
import { formatToken } from '@/trading/math'
import { priceFmt, fmtPct } from '@/trading/format'
import { money } from '@/trading/report'
import { pickMarketForTrade } from '@/trading/markets'
import { useSettings } from '@/trading/settings'
import type { NetworkConfig } from '@/trading/networks'
import { TokenBase } from '../TokenIcon'
import { useBridgeDrawer } from '../BridgeDrawer'
import { Chip, Skeleton } from '../ui'
import { BarListView } from '../charts'
import { Allocation } from './Allocation'
import { Card, Nothing, Stat, Usdc, toneClass, toneOf } from './bits'

/** A holding under this many USDC is "small". */
const SMALL = 1

const SOURCE = { usdc: 'Fixed', oracle: 'Oracle', market: 'Market' } as const

export function Assets({ network, holdings: h, owner }: { network: NetworkConfig; holdings: Holdings; owner: Address }) {
  const { setPage } = useSettings()
  const bridge = useBridgeDrawer()
  const stats = usePnlStats(network.chainId, owner, 0)
  const [query, setQuery] = useState('')
  const [hideSmall, setHideSmall] = useState(false)
  const open = useMemo(() => openPositions(stats.data?.positions ?? [], h.holdings), [stats.data, h.holdings])
  const position = new Map(open.open.map((o) => [o.base, o]))
  const q = network.quote
  const isQuote = (x: Holding) => x.token.address.toLowerCase() === q.address.toLowerCase()

  const needle = query.trim().toLowerCase()
  const small = h.holdings.filter((x) => !isQuote(x) && x.value !== null && x.value < SMALL).length
  const shown = h.holdings
    .filter((x) => !hideSmall || isQuote(x) || x.value === null || x.value >= SMALL)
    .filter((x) => !needle || x.token.symbol.toLowerCase().includes(needle) || x.token.name.toLowerCase().includes(needle))

  const trade = (x: Holding) => {
    pickMarketForTrade(x.token.address)
    setPage('trade')
  }
  const action = (x: Holding) =>
    isQuote(x) ? (
      <button type="button" onClick={() => bridge.open()} className="press inline-flex min-h-[32px] items-center gap-1 rounded-full bg-raised px-3 text-xs font-semibold hover:bg-raised/70">
        <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
        Deposit
      </button>
    ) : (
      <button type="button" onClick={() => trade(x)} className="press min-h-[32px] rounded-full bg-accent px-3.5 text-xs font-semibold text-accent-ink hover:opacity-90" aria-label={`Trade ${x.token.symbol}`}>
        Trade
      </button>
    )
  const amount = (x: Holding, raw: bigint) => formatToken(raw, x.token.decimals, 6)
  const change = (x: Holding) => (x.change24hPct === null ? '-' : fmtPct(x.change24hPct / 100))
  const largest = Math.max(1e-9, ...open.open.map((o) => Math.abs(o.unrealized)))
  const changeClass = (x: Holding) => (x.change24hPct === null ? 'text-mute' : toneClass(x.change24hPct))
  const unrealized = (x: Holding) => position.get(x.token.address.toLowerCase())

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Account value" sub={q.symbol}>
          {h.loading ? '-' : <Usdc value={h.total} unit={false} />}
        </Stat>
        <Stat label="In wallet" sub="Free to trade or send">
          {h.loading ? '-' : <Usdc value={h.available} unit={false} />}
        </Stat>
        <Stat label="In orders" sub="Held by orders and DCA plans">
          {h.loading ? '-' : <Usdc value={h.locked} unit={false} />}
        </Stat>
        <Stat label="Unrealized PnL" sub="On coins bought here">
          {stats.data ? <Usdc value={open.unrealized} signed unit={false} /> : '-'}
        </Stat>
      </div>

      <Card
        title="Holdings"
        flush
        action={
          <div className="flex flex-wrap items-center gap-2">
            {small > 0 && (
              <Chip active={hideSmall} onClick={() => setHideSmall((v) => !v)}>
                Hide small ({small})
              </Chip>
            )}
            <label className="flex min-h-[30px] items-center gap-1.5 rounded-full bg-panel px-3 ring-1 ring-line">
              <Search className="h-3.5 w-3.5 text-mute" aria-hidden="true" />
              <span className="sr-only">Search assets</span>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="w-28 bg-transparent text-xs outline-none placeholder:text-mute" />
            </label>
          </div>
        }
      >
        {h.loading ? (
          <div className="p-4">
            <Skeleton className="h-40" />
          </div>
        ) : shown.length === 0 ? (
          <div className="flex p-4">
            <Nothing>{needle ? `Nothing you hold matches "${query.trim()}".` : 'You hold nothing here yet.'}</Nothing>
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto lg:block">
              <table className="num w-full text-right text-xs">
                <thead className="text-mute">
                  <tr>
                    <th scope="col" className="py-2 pl-4 text-left font-medium">Asset</th>
                    <th scope="col" className="px-2 py-2 font-medium">Price</th>
                    <th scope="col" className="px-2 py-2 font-medium">24h</th>
                    <th scope="col" className="px-2 py-2 font-medium">Wallet</th>
                    <th scope="col" className="px-2 py-2 font-medium">In orders</th>
                    <th scope="col" className="px-2 py-2 font-medium">Value</th>
                    <th scope="col" className="px-2 py-2 font-medium">Unrealized PnL</th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((x) => {
                    const u = unrealized(x)
                    return (
                      <tr key={x.token.address} className="border-t border-line">
                        <th scope="row" className="py-2 pl-4 text-left">
                          <span className="flex items-center gap-2">
                            <TokenBase token={x.token} size={24} />
                            <span>
                              <span className="block text-[13px] font-semibold">{x.token.symbol}</span>
                              <span className="block max-w-[140px] truncate text-[11px] font-normal text-mute">{x.token.name}</span>
                            </span>
                          </span>
                        </th>
                        <td className="px-2 py-2.5">
                          {x.price === null ? <span className="text-mute">No price</span> : priceFmt(x.price)}
                          {x.source && x.source !== 'usdc' && <span className="block text-[10px] text-mute">{SOURCE[x.source]}</span>}
                        </td>
                        <td className={`px-2 py-2.5 ${changeClass(x)}`}>{change(x)}</td>
                        <td className="sensitive px-2 py-2.5">{amount(x, x.available)}</td>
                        <td className="sensitive px-2 py-2.5">{x.locked > 0n ? amount(x, x.locked) : '-'}</td>
                        <td className="sensitive px-2 py-2.5 font-semibold">{x.value === null ? '-' : money(x.value, '').trim()}</td>
                        <td className="sensitive px-2 py-2.5">
                          {u ? (
                            <span title={`Average cost ${priceFmt(u.avgCost)} ${q.symbol}`} className={toneClass(u.unrealized)}>
                              {money(u.unrealized, '', true).trim()}
                              <span className="block text-[10px] text-mute">avg {priceFmt(u.avgCost)}</span>
                            </span>
                          ) : (
                            <span className="text-mute">-</span>
                          )}
                        </td>
                        <td className="py-2 pr-4 text-right">{action(x)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <ul className="divide-y divide-line px-4 lg:hidden">
              {shown.map((x) => {
                const u = unrealized(x)
                return (
                  <li key={x.token.address} className="py-3">
                    <div className="flex items-center gap-3">
                      <TokenBase token={x.token} size={28} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold">{x.token.symbol}</div>
                        <div className="num truncate text-[11px] text-mute">
                          {isQuote(x) ? x.token.name : x.price === null ? 'No price' : priceFmt(x.price)} <span className={changeClass(x)}>{change(x) === '-' ? '' : change(x)}</span>
                        </div>
                      </div>
                      <div className="num text-right">
                        <div className="sensitive text-sm font-semibold">{x.value === null ? '-' : money(x.value, '').trim()}</div>
                        {!isQuote(x) && <div className="sensitive text-[11px] text-mute">{amount(x, x.available + x.locked)}</div>}
                      </div>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-mute">
                      <span className="num sensitive">
                        {x.locked > 0n && `${amount(x, x.locked)} in orders`}
                        {x.locked > 0n && u && ', '}
                        {u && <span className={toneClass(u.unrealized)}>PnL {money(u.unrealized, '', true).trim()}</span>}
                      </span>
                      {action(x)}
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        )}
        <p className="border-t border-line px-4 py-2.5 text-[11px] text-mute">
          Prices: the contract's oracle where it has a feed, otherwise the market price of the token's busiest pool. Values are in {q.symbol}.
          {h.unpriced > 0 ? ` ${h.unpriced} held ${h.unpriced === 1 ? 'token has' : 'tokens have'} no price and is left out of the totals.` : ''}
          {open.unpriced > 0 ? ` ${open.unpriced} bought ${open.unpriced === 1 ? 'coin has' : 'coins have'} no price, so its PnL is not shown.` : ''}
        </p>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="Allocation" note="Share of account value">
          {h.loading ? <Skeleton className="h-32" /> : <Allocation h={h} />}
        </Card>
        <Card title="Unrealized PnL" note="Coins bought here, at current prices">
          {!stats.data ? (
            stats.isError ? <Nothing>Your trade history could not be read just now.</Nothing> : <Skeleton className="h-32" />
          ) : open.open.length === 0 ? (
            <Nothing>Coins you buy here show their gain or loss.</Nothing>
          ) : (
            <div className="sensitive">
              <BarListView
                list={{
                  title: '',
                  items: open.open.map((o) => {
                    const x = h.holdings.find((v) => v.token.address.toLowerCase() === o.base)
                    return { name: x?.token.symbol ?? o.base, display: money(o.unrealized, q.symbol, true), value: o.unrealized, share: Math.abs(o.unrealized) / largest, tone: toneOf(o.unrealized) ?? ('mute' as const), sub: `Average cost ${priceFmt(o.avgCost)} ${q.symbol}` }
                  }),
                }}
              />
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
