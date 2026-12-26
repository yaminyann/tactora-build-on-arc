import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { formatUnits } from 'viem'
import { ExternalLink } from 'lucide-react'
import { buildAddressExplorerUrl, buildTxExplorerUrl } from '@/onchain-facts'
import { fmtDateTime, fmtNum, fmtUsd, shortAddr } from '@/trading/format'
import type { NetworkKey } from '@/trading/networks'
import { adminCall, unitsToNumber, type PlatformResponse } from '@/trading/platform'
import { Badge, Notice, Segmented, Skeleton } from '../ui'
import { adminPath } from './route'
import { Card, errText, Fact, Stat, StatGrid } from './ui'

const usd = (units: string) => fmtUsd(unitsToNumber(units), 2)

const SERIES = [
  { key: 'orderUnits', label: 'Orders', cls: 'fill-accent' },
  { key: 'dcaUnits', label: 'DCA', cls: 'fill-ink' },
  { key: 'swapUnits', label: 'Swaps', cls: 'fill-mute' },
] as const

function VolumeChart({ days }: { days: PlatformResponse['stats']['days'] }) {
  const totals = days.map((d) => unitsToNumber(d.totalUnits))
  const max = Math.max(...totals, 0)
  const W = 600
  const H = 150
  const pad = { l: 44, r: 6, t: 8, b: 20 }
  const bw = (W - pad.l - pad.r) / days.length
  if (max === 0) return <p className="rounded-2xl bg-raised px-4 py-10 text-center text-sm text-mute">No volume in this period. Trades appear once orders fill, DCA buys run or swaps are reported.</p>
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max)
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Daily volume in USDC for the last ${days.length} days. Highest day ${fmtUsd(max, 0)}.`}>
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="stroke-line" strokeWidth="1" />
        <text x={pad.l - 6} y={y(max) + 4} textAnchor="end" className="fill-mute text-[10px]">{fmtNum(max, 0)}</text>
        <text x={pad.l - 6} y={y(0) + 4} textAnchor="end" className="fill-mute text-[10px]">0</text>
        {days.map((d, i) => {
          const parts = SERIES.map((s) => ({ ...s, v: unitsToNumber(d[s.key]) }))
          return (
            <g key={d.date}>
              <title>{`${d.date}: ${usd(d.totalUnits)} in ${d.trades} trades`}</title>
              {parts.map((p, idx) => {
                if (p.v === 0) return null
                const base = parts.slice(0, idx).reduce((n, q) => n + q.v, 0)
                const top = y(base + p.v)
                return <rect key={p.key} x={pad.l + i * bw + bw * 0.15} y={top} width={bw * 0.7} height={Math.max(y(base) - top, 1)} className={clsx(p.cls, 'stroke-line')} strokeWidth="0.75" />
              })}
            </g>
          )
        })}
        <text x={pad.l} y={H - 4} className="fill-mute text-[10px]">{days[0].date.slice(5)}</text>
        <text x={W - pad.r} y={H - 4} textAnchor="end" className="fill-mute text-[10px]">{days[days.length - 1].date.slice(5)}</text>
      </svg>
      <ul className="mt-1 flex flex-wrap gap-3 text-xs">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <svg width="12" height="12" aria-hidden="true">
              <rect width="12" height="12" className={clsx(s.cls, 'stroke-line')} strokeWidth="1" />
            </svg>
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  )
}

function AddressLink({ chainId, address }: { chainId: number; address: string }) {
  return (
    <a href={buildAddressExplorerUrl(chainId, address)} target="_blank" rel="noopener noreferrer" title={address} className="num inline-flex items-center gap-1 underline underline-offset-2">
      {shortAddr(address)}
      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
    </a>
  )
}

function Revenue({ data }: { data: PlatformResponse }) {
  const { fee, stats, chainId } = data
  const f = stats.fees
  return (
    <Card title="Revenue" hint="The fee wallet balance is the real number. The rest is worked out from the indexed trades.">
      <div className="space-y-2">
        {fee.problem && <Notice tone="error" title="Swap fee is off">{fee.problem}</Notice>}
        {!fee.appliesOnThisChain && <Notice tone="info" title="No swap fee on testnet">The test routers do not charge a fee, so nothing reaches the fee wallet here. The fee is collected on Arc mainnet.</Notice>}
        {!fee.recipient && !fee.problem && <Notice tone="warn" title="No swap fee is being collected">Set PLATFORM_FEE_BPS and PLATFORM_FEE_RECIPIENT on the server.</Notice>}
      </div>
      <Fact label="Fee wallet">{fee.recipient ? <AddressLink chainId={chainId} address={fee.recipient} /> : 'Not set'}</Fact>
      <Fact label="Balance now (USDC, live)">{fee.balanceUnits === null ? (fee.recipient ? 'Unavailable' : 'n/a') : usd(fee.balanceUnits)}</Fact>
      <Fact label="Swap fee rate">{!fee.appliesOnThisChain ? 'Not charged on testnet' : fee.bps ? `${(fee.bps / 100).toFixed(2)}%` : 'Off'}</Fact>
      <Fact label="Swap fees earned (estimate)">
        <span className="text-up">{usd(f.swapFeeEstimateUnits)}</span>
      </Fact>
      <Fact label="Protocol fee from orders (USDC)">
        <span className="text-up">{usd(f.protocolFeeUsdcUnits)}</span>
      </Fact>
      <Fact label="Keeper fees (USDC, paid to keepers)">{usd(f.keeperFeeUsdcUnits)}</Fact>
      {fee.tokens.map((t) => (
        <Fact key={t.address} label={`${t.symbol} in the fee wallet`}>
          {fmtNum(Number(formatUnits(BigInt(t.balanceUnits), t.decimals)), 6)}
        </Fact>
      ))}
      <p className="mt-2 text-[11px] text-mute">
        The aggregator pays the swap fee straight to the fee wallet in USDC only. The estimate counts swaps that sold or bought USDC at today's rate
        {f.swapsFeeNotValued > 0 ? `; ${fmtNum(f.swapsFeeNotValued, 0)} swaps had no USDC side and carry no fee` : ''}. Keeper fees go to whoever runs the keeper.
      </p>
    </Card>
  )
}

const KIND: Record<PlatformResponse['stats']['recent'][number]['kind'], string> = {
  order_created: 'Order placed',
  order_filled: 'Order filled',
  dca_created: 'DCA started',
  dca_run: 'DCA buy',
  swap: 'Swap',
}

/** The platform's numbers: volume, revenue, orders, DCA, swaps and the latest activity. Users have their own screen. */
export function StatisticsTab({ token, network }: { token: string; network: NetworkKey }) {
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const q = useQuery({
    queryKey: ['platform-stats', token, days, network],
    queryFn: () => adminCall<PlatformResponse>(token, `/admin/platform/stats?days=${days}&users=200&network=${network}`),
    refetchInterval: 30_000,
    retry: false,
  })
  const d = q.data
  const s = d?.stats
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {d && <Badge tone={d.indexer.running && !d.indexer.lastError ? 'up' : 'warn'}>{d.chainId === 5042 ? 'Arc mainnet' : 'Arc testnet'}</Badge>}
        {d && d.indexer.lagBlocks !== null && <span className="text-xs text-mute">Indexer {d.indexer.lagBlocks} blocks behind</span>}
        <div className="ml-auto">
          <Segmented
            value={days}
            onChange={setDays}
            options={[
              { id: 7, label: '7d' },
              { id: 30, label: '30d' },
              { id: 90, label: '90d' },
            ]}
          />
        </div>
      </div>

      {q.isLoading && <Skeleton className="h-72" />}
      {q.isError && (
        <Notice tone="error" title="Could not load statistics">
          {errText(q.error)}
        </Notice>
      )}
      {d && s && (
        <>
          {d.indexer.lastError && <Notice tone="warn" title="The indexer reported an error">Numbers may be behind. {d.indexer.lastError}</Notice>}
          <StatGrid cols={4}>
            <Stat label="Total volume" value={usd(s.volumeUnits.total)} sub="USDC leg of every trade" />
            <Stat label="Swap fees earned" value={usd(s.fees.swapFeeEstimateUnits)} tone="up" sub={!d.fee.appliesOnThisChain ? 'Not charged on testnet' : s.fees.swapFeeBps ? `Estimate at ${(s.fees.swapFeeBps / 100).toFixed(2)}%` : 'Fee is off'} />
            <Stat label="Fee wallet" value={d.fee.balanceUnits === null ? 'n/a' : usd(d.fee.balanceUnits)} sub="USDC, live" />
            <Stat label="Users" value={fmtNum(s.users.total, 0)} sub={`${s.users.active7d} active, ${s.users.new7d} new in 7 days`} />
            <Stat label="Orders filled" value={fmtNum(s.orders.filled, 0)} sub={`${s.orders.open} open, ${s.orders.created} placed`} />
            <Stat label="DCA buys" value={fmtNum(s.dca.runs, 0)} sub={`${s.dca.active} active of ${s.dca.plans} plans`} />
            <Stat label="Swaps" value={fmtNum(s.swaps.count, 0)} sub={`${usd(s.volumeUnits.swaps)} valued`} />
            <Stat label="Order volume" value={usd(s.volumeUnits.orders)} sub={`DCA ${usd(s.volumeUnits.dca)}`} />
          </StatGrid>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card title="Daily volume" hint={`Last ${days} days, USDC.`}>
              <VolumeChart days={s.days} />
            </Card>
            <Revenue data={d} />
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card title="Latest activity" actions={<a href={adminPath('users')} className="text-xs font-semibold underline underline-offset-2">All users</a>}>
              {s.recent.length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">New orders, fills and swaps show up here.</p>
              ) : (
                <ul className="divide-y divide-line/60 text-sm">
                  {s.recent.slice(0, 12).map((a) => (
                    <li key={`${a.txHash}-${a.owner}-${a.kind}-${a.time}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1.5">
                      <span className="w-28 font-semibold">{KIND[a.kind]}</span>
                      {a.owner ? (
                        <a href={adminPath('users', a.owner)} className="num text-xs text-mute underline underline-offset-2">
                          {shortAddr(a.owner)}
                        </a>
                      ) : (
                        <span />
                      )}
                      <span className="num w-24 text-right">{a.usdcUnits ? usd(a.usdcUnits) : ''}</span>
                      <a href={buildTxExplorerUrl(d.chainId, a.txHash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-mute underline underline-offset-2">
                        {fmtDateTime(a.time)}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Orders by type" hint={`Cancelled ${s.orders.cancelled}, expired ${s.orders.expired}.`}>
              {Object.keys(s.orders.byType).length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">No orders yet.</p>
              ) : (
                Object.entries(s.orders.byType)
                  .sort((a, b) => b[1] - a[1])
                  .map(([name, n]) => (
                    <Fact key={name} label={name}>
                      {n}
                    </Fact>
                  ))
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  )
}
