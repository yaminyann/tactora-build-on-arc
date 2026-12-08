import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { buildAddressExplorerUrl, buildTxExplorerUrl } from '@/onchain-facts'
import { fmtDateTime, fmtNum, fmtUsd, shortAddr } from '@/trading/format'
import type { NetworkKey } from '@/trading/networks'
import { adminCall, unitsToNumber } from '@/trading/platform'
import { Badge, Notice, Segmented, Skeleton } from '../ui'
import { adminHash, type AdminTab } from './route'
import { Card, errText, Fact, Stat, StatGrid } from './ui'

interface Deposit {
  tx: string
  time: number
  recipient: string
  minted: string
  fee: string
  net: string
  feeBps: number
}

interface BridgeDto {
  configured: boolean
  network: string
  chainId: number
  receiver: string | null
  reason: string | null
  config: { feeBps: number; maxFeeBps: number; treasury: string; owner: string; pendingOwner: string | null; receiverUsdc: string; treasuryUsdc: string } | null
  scan: { from: number | null; next: number; head: number | null; lagBlocks: number | null; error: string | null }
  summary: {
    deposits: number
    users: number
    mintedUnits: string
    feeUnits: string
    netUnits: string
    averageUnits: string
    largestUnits: string
    last24h: { deposits: number; mintedUnits: string; feeUnits: string }
    last7d: { deposits: number; mintedUnits: string; feeUnits: string }
    days: { date: string; deposits: number; mintedUnits: string; feeUnits: string }[]
    top: { address: string; deposits: number; mintedUnits: string; feeUnits: string; lastAt: number }[]
    byFee: { feeBps: number; deposits: number; feeUnits: string }[]
    recent: Deposit[]
  } | null
  rates: { chain: string; domain: number; fastBps: number | null }[]
  relayer: { mintEnabled: boolean; mintReason: string | null; address: string | null; balanceUsdc: number | null; usedToday: number; dailyCap: number }
}

const usd = (units: string, f = 2) => fmtUsd(unitsToNumber(units), f)
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`

function AddressLink({ chainId, address }: { chainId: number; address: string }) {
  return (
    <a href={buildAddressExplorerUrl(chainId, address)} target="_blank" rel="noopener noreferrer" title={address} className="num inline-flex items-center gap-1 underline underline-offset-2">
      {shortAddr(address)}
      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
    </a>
  )
}

/** Daily bridged volume as bars, with the fee earned that day in the tooltip. */
function DailyChart({ days }: { days: NonNullable<BridgeDto['summary']>['days'] }) {
  const vols = days.map((d) => unitsToNumber(d.mintedUnits))
  const max = Math.max(...vols, 0)
  if (max === 0) return <p className="rounded-2xl bg-raised px-4 py-10 text-center text-sm text-mute">No deposits in this period. They appear here once a deposit is finished on Arc.</p>
  const W = 600
  const H = 150
  const pad = { l: 44, r: 6, t: 8, b: 20 }
  const bw = (W - pad.l - pad.r) / days.length
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Daily bridged volume in USDC for the last ${days.length} days. Highest day ${fmtUsd(max, 0)}.`}>
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="stroke-line" strokeWidth="1" />
      <text x={pad.l - 6} y={y(max) + 4} textAnchor="end" className="fill-mute text-[10px]">{fmtNum(max, 0)}</text>
      <text x={pad.l - 6} y={y(0) + 4} textAnchor="end" className="fill-mute text-[10px]">0</text>
      {days.map((d, i) => {
        const v = vols[i]
        if (v === 0) return null
        return (
          <g key={d.date}>
            <title>{`${d.date}: ${usd(d.mintedUnits)} in ${d.deposits} deposit${d.deposits === 1 ? '' : 's'}, fee ${usd(d.feeUnits, 4)}`}</title>
            <rect x={pad.l + i * bw + bw * 0.15} y={y(v)} width={bw * 0.7} height={Math.max(y(0) - y(v), 1)} className="fill-accent stroke-line" strokeWidth="0.75" />
          </g>
        )
      })}
      <text x={pad.l} y={H - 4} className="fill-mute text-[10px]">{days[0].date.slice(5)}</text>
      <text x={W - pad.r} y={H - 4} textAnchor="end" className="fill-mute text-[10px]">{days[days.length - 1].date.slice(5)}</text>
    </svg>
  )
}

/** The bridge: what the receiver contract has finished, what it earned, its settings, Circle's rates and the relayer that mints for travellers. */
export function BridgeTab({ token, network, go }: { token: string; network: NetworkKey; go: (t: AdminTab) => void }) {
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const q = useQuery({
    queryKey: ['admin-bridge', token, network, days],
    queryFn: () => adminCall<BridgeDto>(token, `/admin/bridge?network=${network}&days=${days}`),
    refetchInterval: 30_000,
    retry: false,
  })
  const d = q.data
  const s = d?.summary
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {d && <Badge tone={d.scan.error ? 'warn' : 'up'}>{d.chainId === 5042 ? 'Arc mainnet' : 'Arc testnet'}</Badge>}
        {d?.scan.lagBlocks != null && d.configured && <span className="text-xs text-mute">Ledger {d.scan.lagBlocks} blocks behind</span>}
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
        <Notice tone="error" title="Could not load the bridge">
          {errText(q.error)}
        </Notice>
      )}
      {d && !d.configured && (
        <Notice tone="info" title="No bridge receiver on this network">
          {d.reason}
        </Notice>
      )}
      {d?.scan.error && (
        <Notice tone="warn" title="The chain did not answer fully">
          The numbers below may be behind. {d.scan.error}
        </Notice>
      )}
      {d && s && d.config && (
        <>
          <StatGrid cols={4}>
            <Stat label="Deposits" value={fmtNum(s.deposits, 0)} sub={`${s.last24h.deposits} in 24h, ${s.last7d.deposits} in 7 days`} />
            <Stat label="Volume bridged" value={usd(s.mintedUnits)} sub={`${usd(s.last7d.mintedUnits)} in 7 days`} />
            <Stat label="Fees earned" value={usd(s.feeUnits, 4)} tone="up" sub={`${pct(d.config.feeBps)} now, ${usd(s.last7d.feeUnits, 4)} in 7 days`} />
            <Stat label="Depositors" value={fmtNum(s.users, 0)} sub={s.deposits ? `${usd(s.averageUnits)} average, ${usd(s.largestUnits)} largest` : 'None yet'} />
          </StatGrid>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card title="Daily volume" hint={`Last ${days} days, USDC delivered to Arc (after Circle's own fee, before the Tactora fee).`}>
              <DailyChart days={s.days} />
            </Card>
            <Card
              title="Bridge fee"
              hint="Set by the receiver's owner, 0 to the ceiling fixed in the contract. Changing it needs no redeploy."
              actions={
                <button onClick={() => go('contract')} className="text-xs font-semibold underline underline-offset-2">
                  Change it
                </button>
              }
            >
              <Fact label="Fee now">{pct(d.config.feeBps)}</Fact>
              <Fact label="Ceiling (in the code)">{pct(d.config.maxFeeBps)}</Fact>
              <Fact label="Receiver">{d.receiver && <AddressLink chainId={d.chainId} address={d.receiver} />}</Fact>
              <Fact label="Treasury">
                <AddressLink chainId={d.chainId} address={d.config.treasury} />
              </Fact>
              <Fact label="Treasury USDC">{usd(d.config.treasuryUsdc)}</Fact>
              <Fact label="Owner">
                <AddressLink chainId={d.chainId} address={d.config.owner} />
              </Fact>
              {d.config.pendingOwner && <Fact label="Ownership offered to">{<AddressLink chainId={d.chainId} address={d.config.pendingOwner} />}</Fact>}
              <Fact label="Held by the receiver">
                <span className={BigInt(d.config.receiverUsdc) > 0n ? 'text-warn' : undefined}>{usd(d.config.receiverUsdc)}</span>
              </Fact>
              <p className="mt-2 text-[11px] text-mute">The receiver should hold 0 USDC: every deposit is paid out in the same transaction that mints it.</p>
              {s.byFee.length > 0 && (
                <div className="mt-3">
                  <div className="mb-1 text-xs font-semibold">Deposits by fee level</div>
                  {s.byFee.map((f) => (
                    <Fact key={f.feeBps} label={pct(f.feeBps)}>
                      {f.deposits} deposit{f.deposits === 1 ? "" : "s"}, {usd(f.feeUnits, 4)} fees
                    </Fact>
                  ))}
                </div>
              )}
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card title="Latest deposits">
              {s.recent.length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">Finished deposits show up here with the fee each one paid.</p>
              ) : (
                <ul className="divide-y divide-line/60 text-sm">
                  {s.recent.map((r) => (
                    <li key={`${r.tx}-${r.recipient}-${r.minted}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1.5">
                      <a href={adminHash('users', r.recipient)} className="num w-28 text-xs text-mute underline underline-offset-2">
                        {shortAddr(r.recipient)}
                      </a>
                      <span className="num w-28 text-right font-semibold">{usd(r.minted)}</span>
                      <span className="num w-24 text-right text-xs text-mute">
                        fee {usd(r.fee, 4)} ({pct(r.feeBps)})
                      </span>
                      <a href={buildTxExplorerUrl(d.chainId, r.tx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-mute underline underline-offset-2">
                        {fmtDateTime(r.time)}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Top depositors" hint="By volume, all time.">
              {s.top.length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">No depositors yet.</p>
              ) : (
                s.top.map((t) => (
                  <Fact key={t.address} label={shortAddr(t.address)}>
                    {usd(t.mintedUnits)} <span className="text-xs font-normal text-mute">({t.deposits})</span>
                  </Fact>
                ))
              )}
            </Card>
          </div>
        </>
      )}

      {d && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <Card title="Circle Fast Transfer rates" hint="What Circle charges per source chain toward Arc, read live. Standard is free. This is Circle's fee, not Tactora's.">
            {d.rates.map((r) => (
              <Fact key={r.chain} label={r.chain}>
                {r.fastBps === null ? 'Standard only or unavailable' : `${(r.fastBps / 100).toFixed(3)}%`}
              </Fact>
            ))}
          </Card>
          <Card title="Relayer" hint="Mints deposits on Arc for travellers who arrive with no USDC for gas. Its wallet only holds gas money.">
            <Fact label="Minting for travellers">
              <Badge tone={d.relayer.mintEnabled ? 'up' : 'warn'}>{d.relayer.mintEnabled ? 'On' : 'Off'}</Badge>
            </Fact>
            {!d.relayer.mintEnabled && d.relayer.mintReason && <p className="py-1.5 text-xs text-mute">{d.relayer.mintReason}</p>}
            <Fact label="Wallet">{d.relayer.address ? <AddressLink chainId={d.chainId} address={d.relayer.address} /> : 'Not set'}</Fact>
            <Fact label="Gas balance (USDC)">{d.relayer.balanceUsdc === null ? 'n/a' : fmtNum(d.relayer.balanceUsdc, 3)}</Fact>
            <Fact label="Relayed today">
              {d.relayer.usedToday} of {d.relayer.dailyCap}
            </Fact>
          </Card>
        </div>
      )}
    </div>
  )
}
