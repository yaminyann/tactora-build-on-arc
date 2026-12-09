import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { arcTestnet } from 'viem/chains'
import { env } from '@/runtimeEnv'
import { circleConfig, sponsorGas } from '@/wallet/circle'
import { fmtNum, shortAddr } from '@/trading/format'
import { adminCall } from '@/trading/platform'
import { Badge, Notice, Segmented, Skeleton } from '../ui'
import { adminHash } from './route'
import { Card, errText, Fact, Stat, StatGrid } from './ui'

interface WalletEvent {
  id: string
  at: number
  wallet: string | null
  ok: boolean
  ms: number | null
  provider: string | null
  model: string | null
  detail: string | null
}

interface RelayerRow {
  network: string
  label: string
  enabled: boolean
  reason: string | null
  address: string | null
  balanceUsdc: number | null
  usedToday: number
  dailyCap: number
  mintEnabled: boolean
  forwarder: string | null
}

export interface WalletsDto {
  hours: number
  connectors: { connector: string; connects: number; wallets: number }[]
  wallets: number
  passkey: {
    register: { total: number; failed: number }
    login: { total: number; failed: number }
    errors: { code: string; count: number }[]
    avgMs: number | null
    lastOkAt: number | null
    lastFailAt: number | null
  }
  daily: { day: string; connects: number; passkey: number }[]
  recent: WalletEvent[]
  relayers: RelayerRow[]
  circle: { ok: boolean; status: number | null; ms: number; detail: string } | null
  at: number
}

const KIND_LABEL: Record<string, string> = { passkey: 'Passkey wallet', injected: 'Browser wallet', walletconnect: 'WalletConnect', coinbase: 'Coinbase Wallet', other: 'Other' }
const ACTION_LABEL: Record<string, string> = { connected: 'Connected', register: 'Passkey sign-up', login: 'Passkey sign-in' }

/** What each fixed failure code means for the operator, and what to do about it. */
export const ERROR_HELP: Record<string, string> = {
  cancelled: 'The person closed the fingerprint prompt or it timed out. Normal; not a fault.',
  exists: 'A passkey with that name already exists on the device. Normal; they should sign in instead.',
  domain: 'The passkey belongs to a different website address. Add this address as the Passkey Domain in the Circle Console.',
  unsupported: 'The browser or device has no passkey support.',
  mainnet_policy: 'Mainnet needs a Gas Station policy in the Circle Console before an account can be created (Circle error 155509).',
  key_mismatch: 'A test Client Key is used on Mainnet or a live one on Testnet. Set the matching key.',
  chain_unsupported: 'Circle does not support passkey wallets on that network (Circle error 155507).',
  owner_not_found: 'Circle could not find the owner of the wallet (Circle error 155512). Signing in again or creating a new wallet usually fixes it.',
  key_rejected: 'Circle rejected the Client Key. Check VITE_CIRCLE_CLIENT_KEY and the Passkey Domain.',
  network: 'The browser could not reach Circle. A wrong key or domain looks like this too.',
  circle_error: 'Circle returned an error without a known code. Open the browser console on a failing attempt for the reason.',
  other: 'Not recognised. Open the browser console on a failing attempt.',
}
const BENIGN = new Set(['cancelled', 'exists', 'unsupported'])

/** Connections per day, passkey part in the accent colour. */
function DailyChart({ days }: { days: WalletsDto['daily'] }) {
  const max = Math.max(...days.map((d) => d.connects), 0)
  if (max === 0) return <p className="rounded-2xl bg-raised px-4 py-8 text-center text-sm text-mute">No connections reported in the last {days.length} days. They appear here when the app reports a connected wallet.</p>
  const W = 600
  const H = 140
  const pad = { l: 30, r: 6, t: 8, b: 20 }
  const bw = (W - pad.l - pad.r) / days.length
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Wallet connections per day for the last ${days.length} days. Highest day ${max}.`}>
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="stroke-line" strokeWidth="1" />
      <text x={pad.l - 6} y={y(max) + 4} textAnchor="end" className="fill-mute text-[10px]">{max}</text>
      <text x={pad.l - 6} y={y(0) + 4} textAnchor="end" className="fill-mute text-[10px]">0</text>
      {days.map((d, i) => (
        <g key={d.day}>
          <title>{`${d.day}: ${d.connects} connection${d.connects === 1 ? '' : 's'}, ${d.passkey} with a passkey`}</title>
          {d.connects > 0 && <rect x={pad.l + i * bw + bw * 0.15} y={y(d.connects)} width={bw * 0.7} height={Math.max(y(0) - y(d.connects), 1)} className="fill-raised stroke-line" strokeWidth="0.75" />}
          {d.passkey > 0 && <rect x={pad.l + i * bw + bw * 0.15} y={y(d.passkey)} width={bw * 0.7} height={Math.max(y(0) - y(d.passkey), 1)} className="fill-accent" />}
        </g>
      ))}
      <text x={pad.l} y={H - 4} className="fill-mute text-[10px]">{days[0].day.slice(5)}</text>
      <text x={W - pad.r} y={H - 4} textAnchor="end" className="fill-mute text-[10px]">{days[days.length - 1].day.slice(5)}</text>
    </svg>
  )
}

/** How this build is set up for the passkey wallet. Read in the browser from the same settings the sign-in dialog uses; the key itself is never shown. */
function BuildConfig() {
  const cfg = circleConfig()
  const prefix = cfg ? (cfg.clientKey.includes(':') ? cfg.clientKey.split(':')[0] : 'unrecognised format') : null
  const wc = Boolean(env.VITE_WALLETCONNECT_PROJECT_ID?.trim())
  const receiver = Boolean(env.VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET?.trim() || env.VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET?.trim())
  return (
    <Card title="Wallet setup of this site" hint="Read from this build's public settings. Keys are never shown.">
      <Fact label="Passkey wallet">{cfg ? <Badge tone="up">On</Badge> : <Badge tone="mute">Off (no Client Key)</Badge>}</Fact>
      <Fact label="Client Key type">{prefix ?? '-'}</Fact>
      <Fact label="Gas paid by Circle (Testnet)">{sponsorGas(arcTestnet.id) ? 'Yes' : 'No'}</Fact>
      <Fact label="Gas paid by Circle (Mainnet)">{sponsorGas(5042) ? 'Yes' : 'No (needs a Gas Station policy)'}</Fact>
      <Fact label="WalletConnect">{wc ? <Badge tone="up">On</Badge> : <Badge tone="mute">Off</Badge>}</Fact>
      <Fact label="Bridge receiver set">{receiver ? 'Yes' : 'No'}</Fact>
    </Card>
  )
}

/** Wallets: which kinds connect, whether the passkey wallet works, the gasless relayers and Circle's service. */
export function WalletsTab({ token }: { token: string }) {
  const [hours, setHours] = useState<24 | 168 | 720>(168)
  const q = useQuery({ queryKey: ['admin-wallets', token, hours], queryFn: () => adminCall<WalletsDto>(token, `/admin/wallets?hours=${hours}`), refetchInterval: 20_000, retry: false })
  const d = q.data
  const steps = d ? d.passkey.register.total + d.passkey.login.total : 0
  const failed = d ? d.passkey.register.failed + d.passkey.login.failed : 0
  const real = d ? d.passkey.errors.filter((e) => !BENIGN.has(e.code)).reduce((s, e) => s + e.count, 0) : 0
  const rate = (a: { total: number; failed: number }) => (a.total > 0 ? `${Math.round(((a.total - a.failed) / a.total) * 100)}%` : '-')

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="mute">Reported by the app</Badge>
        <span className="text-xs text-mute">A usage signal, not proof: the browser sends these, so a made-up report is possible.</span>
        <div className="ml-auto">
          <Segmented
            value={hours}
            onChange={setHours}
            options={[
              { id: 24, label: '24h' },
              { id: 168, label: '7d' },
              { id: 720, label: '30d' },
            ]}
          />
        </div>
      </div>

      {q.isLoading && <Skeleton className="h-72" />}
      {q.isError && (
        <Notice tone="error" title="Could not load wallets">
          {errText(q.error)}
        </Notice>
      )}

      {d && (
        <>
          <StatGrid cols={4}>
            <Stat label="Wallets connected" value={fmtNum(d.wallets, 0)} sub="different addresses" />
            <Stat label="Connections" value={fmtNum(d.connectors.reduce((s, c) => s + c.connects, 0), 0)} sub={`${fmtNum(d.connectors.find((c) => c.connector === 'passkey')?.connects ?? 0, 0)} with a passkey`} />
            <Stat label="Passkey sign-ups" value={`${d.passkey.register.total - d.passkey.register.failed} / ${d.passkey.register.total}`} sub={`worked ${rate(d.passkey.register)}`} tone={d.passkey.register.total >= 3 && d.passkey.register.failed / d.passkey.register.total >= 0.6 ? 'warn' : undefined} />
            <Stat label="Passkey sign-ins" value={`${d.passkey.login.total - d.passkey.login.failed} / ${d.passkey.login.total}`} sub={`worked ${rate(d.passkey.login)}`} tone={d.passkey.login.total >= 3 && d.passkey.login.failed / d.passkey.login.total >= 0.6 ? 'warn' : undefined} />
          </StatGrid>

          {steps === 0 && (
            <Notice tone="info" title="No passkey attempts reported yet">
              Counting starts with the first real sign-up or sign-in on this site. Until then this screen cannot say whether the passkey wallet works. Try one yourself from Connect wallet, then Passkey wallet, on Testnet.
            </Notice>
          )}
          {failed > 0 && real > 0 && (
            <Notice tone="warn" title={`${real} passkey ${real === 1 ? 'step' : 'steps'} failed for a reason that is not the person's choice`}>
              See the reasons below. Cancelled prompts and "already exists" are normal and are not counted here.
            </Notice>
          )}

          <div className="grid gap-3 lg:grid-cols-2">
            <Card title="Connections per day" hint="Grey: every wallet. Dark: passkey wallets.">
              <DailyChart days={d.daily} />
            </Card>
            <Card title="By kind of wallet">
              {d.connectors.length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-8 text-center text-sm text-mute">Nothing reported in this period.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-mute">
                    <tr>
                      <th className="py-1.5 font-semibold">Wallet</th>
                      <th className="py-1.5 text-right font-semibold">Connections</th>
                      <th className="py-1.5 text-right font-semibold">Addresses</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.connectors.map((c) => (
                      <tr key={c.connector} className="border-t border-line/60">
                        <td className="py-2 font-semibold">{KIND_LABEL[c.connector] ?? c.connector}</td>
                        <td className="num py-2 text-right">{fmtNum(c.connects, 0)}</td>
                        <td className="num py-2 text-right">{fmtNum(c.wallets, 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card title="Why passkey steps failed" hint={d.passkey.avgMs !== null ? `Average passkey step ${fmtNum(d.passkey.avgMs / 1000, 1)} s` : undefined}>
              {d.passkey.errors.length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-8 text-center text-sm text-mute">No failures in this period.</p>
              ) : (
                <ul className="space-y-2">
                  {d.passkey.errors.map((e) => (
                    <li key={e.code} className="rounded-xl bg-raised px-3 py-2 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{e.code}</span>
                        <Badge tone={BENIGN.has(e.code) ? 'mute' : 'warn'}>{e.count}</Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-mute">{ERROR_HELP[e.code] ?? ERROR_HELP.other}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <BuildConfig />
          </div>

          <Card title="Services behind the wallets" hint="Circle's passkey service is asked from this server; the relayers pay gas for gasless orders and mint bridge deposits.">
            <Fact label="Circle passkey service">
              {d.circle ? <Badge tone={d.circle.ok ? 'up' : 'down'}>{d.circle.ok ? `Reachable, ${d.circle.ms} ms` : `Not reachable: ${d.circle.detail}`}</Badge> : '-'}
            </Fact>
            {d.relayers.map((r) => (
              <Fact key={r.network} label={`${r.label} relayer`}>
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  <Badge tone={r.enabled ? 'up' : 'warn'}>{r.enabled ? 'Gasless on' : 'Gasless off'}</Badge>
                  {r.address && <span title={r.address}>{shortAddr(r.address)}</span>}
                  {r.balanceUsdc !== null && <span>{fmtNum(r.balanceUsdc, 2)} USDC</span>}
                  <span className="text-mute">{r.usedToday}/{r.dailyCap} today</span>
                </span>
              </Fact>
            ))}
            {d.relayers.filter((r) => !r.enabled && r.reason).map((r) => (
              <p key={r.network} className="mt-1 text-xs text-mute">
                {r.label}: {r.reason}
              </p>
            ))}
          </Card>

          <Card title="Latest reports" hint="Newest first. The full log is under Logs and audit (kind: wallet).">
            {d.recent.length === 0 ? (
              <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">No reports yet.</p>
            ) : (
              <div className="thin-scroll overflow-x-auto rounded-2xl border border-line">
                <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                  <thead className="bg-raised text-mute">
                    <tr>
                      <th className="px-3 py-2 font-semibold">When</th>
                      <th className="px-3 py-2 font-semibold">Wallet</th>
                      <th className="px-3 py-2 font-semibold">Step</th>
                      <th className="px-3 py-2 font-semibold">Result</th>
                      <th className="px-3 py-2 font-semibold">Address</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.recent.map((e) => (
                      <tr key={e.id} className="border-t border-line/70">
                        <td className="whitespace-nowrap px-3 py-2">{new Date(e.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="px-3 py-2">{KIND_LABEL[e.provider ?? ''] ?? e.provider}</td>
                        <td className="px-3 py-2">{ACTION_LABEL[e.model ?? ''] ?? e.model}</td>
                        <td className="px-3 py-2">{e.ok ? <Badge tone="up">Worked</Badge> : <Badge tone="warn">{e.detail ?? 'failed'}</Badge>}</td>
                        <td className="num px-3 py-2">{e.wallet ? <a href={adminHash('users', e.wallet)} className="underline underline-offset-2">{shortAddr(e.wallet)}</a> : '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
