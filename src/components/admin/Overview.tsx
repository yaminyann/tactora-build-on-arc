import { useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, CircleSlash, Play } from 'lucide-react'
import { clsx } from 'clsx'
import { adminCall, unitsToNumber, type PlatformResponse } from '@/trading/platform'
import { fmtNum, fmtUsd } from '@/trading/format'
import type { NetworkKey } from '@/trading/networks'
import { ago, fmtDuration, fmtMs, useAdminGet, type OverviewDto, type SelfTestDto, type WorkerLike } from '@/trading/adminApi'
import { Button, Notice, Skeleton } from '../ui'
import { Card, errText, Fact, Pill, Stat, StatGrid, type Tone } from './ui'

function workerState(w: WorkerLike | undefined, distributed: boolean): { label: string; tone: Tone } {
  if (!w) return { label: 'Unknown', tone: 'mute' }
  if (w.paused) return { label: 'Paused', tone: 'warn' }
  if (distributed && !w.worker) return { label: 'No worker reporting', tone: 'down' }
  if (w.running) return { label: 'Running', tone: 'up' }
  if (w.worker && !w.leader) return { label: 'Standby', tone: 'mute' }
  if (!w.enabled) return { label: 'Off', tone: 'mute' }
  return { label: 'Stopped', tone: 'down' }
}

/** The first thing an operator sees: is it working, what is wrong, and a button that proves it. */
/** The business in six numbers, each one a link to the screen that explains it. */
function BusinessRow({ token, network, go }: { token: string; network: NetworkKey; go: (tab: string) => void }) {
  const q = useAdminGet<PlatformResponse>(token, `/admin/platform/stats?days=7&users=1&network=${network}`, { refetchMs: 30_000 })
  const d = q.data
  const s = d?.stats
  const usd = (u: string) => fmtUsd(unitsToNumber(u), 2)
  const tile = (tab: string, node: ReactNode) => (
    <button type="button" onClick={() => go(tab)} className="press min-w-0 rounded-2xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]">
      {node}
    </button>
  )
  if (q.isError) return <Card title="Business"><p className="text-xs text-mute">The business numbers need the indexer: {errText(q.error)}</p></Card>
  return (
    <Card title="Business" hint="Users and money on the selected network. Open a tile for the detail." className="p-3 sm:p-4">
      <StatGrid cols={6}>
        {tile('users', <Stat label="Users" value={s ? fmtNum(s.users.total, 0) : '-'} sub={d ? `${d.wallets.byKind.passkey.all} passkey, ${d.wallets.connectedOnly} not traded yet` : 'loading'} />)}
        {tile('stats', <Stat label="Volume" value={s ? usd(s.volumeUnits.total) : '-'} sub="USDC leg of all trades" />)}
        {tile('stats', <Stat label="Orders open" value={s ? fmtNum(s.orders.open, 0) : '-'} sub={s ? `${s.orders.filled} filled` : 'loading'} />)}
        {tile('stats', <Stat label="DCA active" value={s ? fmtNum(s.dca.active, 0) : '-'} sub={s ? `${s.dca.runs} buys so far` : 'loading'} />)}
        {tile('stats', <Stat label="Swaps" value={s ? fmtNum(s.swaps.count, 0) : '-'} sub={s ? `${usd(s.volumeUnits.swaps)} valued` : 'loading'} />)}
        {tile('stats', <Stat label="Fee wallet" value={d ? (d.fee.balanceUnits === null ? 'n/a' : usd(d.fee.balanceUnits)) : '-'} tone="up" sub="USDC, live" />)}
      </StatGrid>
    </Card>
  )
}

export function OverviewTab({ token, network, go }: { token: string; network: NetworkKey; go: (tab: string) => void }) {
  const q = useAdminGet<OverviewDto>(token, '/admin/overview', { refetchMs: 8_000 })
  const [result, setResult] = useState<SelfTestDto | null>(null)
  const test = useMutation({ mutationFn: () => adminCall<SelfTestDto>(token, '/admin/selftest', { method: 'POST' }), onSuccess: setResult })
  const clear = useMutation({ mutationFn: () => adminCall<{ cleared: number }>(token, '/admin/cache/clear', { method: 'POST' }) })

  if (q.isError) return <Notice tone="error" title="Could not load the overview">{errText(q.error)}</Notice>
  const o = q.data
  if (!o) return <Skeleton className="h-96" />
  const errors = o.health.problems.filter((p) => p.severity === 'error')
  const calls = o.llm.usage.rows.reduce((n, r) => n + r.calls, 0)
  const fails = o.llm.usage.rows.reduce((n, r) => n + r.failures, 0)
  const nets = Object.entries(o.system.networks)
  const rpcEndpoints = o.rpc.flatMap((p) => p.endpoints)

  return (
    <div className="space-y-4">
      <section className={clsx('flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5 shadow-card sm:p-4', o.health.ok && o.health.problems.length === 0 ? 'bg-panel' : errors.length ? 'bg-panel ring-2 ring-down/60' : 'bg-panel ring-2 ring-warn/60')}>
        <div className="flex min-w-0 items-start gap-3">
          {o.health.problems.length === 0 ? <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-up" aria-hidden="true" /> : <AlertTriangle className={clsx('mt-0.5 h-6 w-6 shrink-0', errors.length ? 'text-down' : 'text-warn')} aria-hidden="true" />}
          <div className="min-w-0">
            <h2 className="text-lg font-semibold sm:text-xl">{o.health.problems.length === 0 ? 'Everything checked is working' : `${o.health.problems.length} ${o.health.problems.length === 1 ? 'thing needs' : 'things need'} attention`}</h2>
            <p className="text-xs text-mute">Up {fmtDuration(o.uptimeSeconds)}, refreshed every 8 seconds. Press the button to test every part for real.</p>
            {o.health.problems.length > 0 && (
              <ul className="mt-2 space-y-1">
                {o.health.problems.map((p) => (
                  <li key={p.id} className="flex items-start gap-2 text-sm">
                    <Pill tone={p.severity === 'error' ? 'down' : 'warn'}>{p.severity === 'error' ? 'Broken' : 'Watch'}</Pill>
                    <span>{p.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" loading={test.isPending} onClick={() => test.mutate()}>
            <Play className="h-4 w-4" aria-hidden="true" /> Run self-test
          </Button>
          <Button variant="ghost" loading={clear.isPending} onClick={() => clear.mutate()}>
            Clear caches
          </Button>
        </div>
      </section>
      <BusinessRow token={token} network={network} go={go} />
      <Card title="Wallets and coin data" hint="Passkey sign-ins and the two market services, last 24 hours. Open a tile for the detail." className="p-3 sm:p-4">
        <StatGrid cols={3}>
          <button type="button" onClick={() => go('wallets')} className="press min-w-0 rounded-2xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]">
            <Stat
              label="Passkey steps"
              value={o.passkey ? (o.passkey.total === 0 ? 'None yet' : `${o.passkey.total - o.passkey.failed} of ${o.passkey.total} worked`) : '-'}
              tone={o.passkey && o.passkey.total >= 5 && o.passkey.failed / o.passkey.total >= 0.6 ? 'warn' : undefined}
              sub="sign-ups and sign-ins, reported by the app"
            />
          </button>
          {o.sources.map((src) => (
            <button key={src.id} type="button" onClick={() => go('markets')} className="press min-w-0 rounded-2xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]">
              <Stat label={src.id === 'dexscreener' ? 'DexScreener' : 'GeckoTerminal'} value={`${src.calls.toLocaleString()} calls`} tone={src.calls >= 10 && src.failures / src.calls >= 0.5 ? 'warn' : undefined} sub={`${src.failures} failed${src.rateLimited ? `, ${src.rateLimited} rate limited` : ''} since start`} />
            </button>
          ))}
        </StatGrid>
      </Card>
      {clear.isSuccess && <p className="text-xs font-semibold text-up">Caches cleared ({clear.data.cleared} entries). The next request reads fresh data.</p>}
      {test.isError && <Notice tone="error" title="The self-test could not run">{errText(test.error)}</Notice>}

      {result && (
        <Card title={result.ok ? 'Self-test passed' : 'Self-test found problems'} hint={`Run ${ago(result.at)}. Each line is a real request, not a guess. Skipped lines are things that are switched off or not set up.`}>
          <ul className="divide-y divide-line/60 rounded-2xl border border-line">
            {result.checks.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                <span className="flex items-center gap-2 font-semibold">
                  {c.skipped ? <CircleSlash className="h-4 w-4 text-mute" aria-hidden="true" /> : c.ok ? <CheckCircle2 className="h-4 w-4 text-up" aria-hidden="true" /> : <AlertTriangle className="h-4 w-4 text-down" aria-hidden="true" />}
                  {c.name}
                </span>
                <span className={clsx('text-xs', c.ok ? 'text-mute' : 'font-semibold text-down')}>
                  {c.detail}
                  {!c.skipped && <span className="num ml-2">{fmtMs(c.ms)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <StatGrid cols={6}>
        <Stat label="Requests" value={o.http.requests.toLocaleString()} sub={`${o.http.rateLimited} rate limited`} />
        <Stat label="Upstream errors" value={o.http.upstreamErrors} tone={o.http.upstreamErrors > 0 ? 'warn' : undefined} sub="model, quote, speech" />
        <Stat label="Memory" value={`${o.runtime.rssMb} MB`} sub={`heap ${o.runtime.heapMb} MB`} />
        <Stat label="Event-loop delay" value={`${o.runtime.lagMs} ms`} tone={o.runtime.lagMaxMs > 250 ? 'warn' : undefined} sub={`worst this minute ${o.runtime.lagMaxMs} ms`} />
        <Stat label="Open streams" value={o.streams.active} sub="live chat answers" />
        <Stat label="Model queue" value={`${o.llm.gate.running} / ${o.llm.gate.max}`} sub={`${o.llm.gate.queued} waiting`} />
      </StatGrid>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Agent" actions={<Button variant="ghost" className="min-h-[34px] px-3 text-xs" onClick={() => go('agent')}>Open</Button>}>
          <Fact label="Chat model"><Pill tone={o.llm.enabled ? 'up' : 'mute'}>{o.llm.enabled ? (o.llm.mode === 'fallback' ? 'On, with fallback' : 'On') : 'Off (rules only)'}</Pill></Fact>
          <Fact label="First choice">{o.llm.primary ? <span className="break-all text-xs">{o.llm.primary.model}</span> : '-'}</Fact>
          <Fact label="Model calls today">{calls} <span className="text-xs font-normal text-mute">({fails} failed)</span></Fact>
          <Fact label="Calls left today">{o.llm.budgetLeft}</Fact>
          <Fact label="Conversations">{o.chat ? `${o.chat.wallets} wallets, ${o.chat.messages.toLocaleString()} messages` : 'n/a'}</Fact>
          <Fact label="Messages today">{o.chat ? o.chat.today : 'n/a'}</Fact>
        </Card>
        <Card title="Voice" actions={<Button variant="ghost" className="min-h-[34px] px-3 text-xs" onClick={() => go('voice')}>Open</Button>}>
          <Fact label="Speech to text"><Pill tone={o.voice.enabled ? 'up' : o.voice.keyPresent ? 'warn' : 'mute'}>{o.voice.enabled ? 'On' : o.voice.keyPresent ? 'Switched off' : 'No key'}</Pill></Fact>
          <Fact label="Provider">{o.voice.provider ? `${o.voice.provider}` : '-'}</Fact>
          <Fact label="Model">{o.voice.model ?? '-'}</Fact>
          <Fact label="Clips, last 24 hours">{o.voice.last24h ? `${o.voice.last24h.total} (${o.voice.last24h.failed} failed)` : '0'}</Fact>
          <Fact label="Average time">{fmtMs(o.voice.last24h?.avgMs)}</Fact>
          <Fact label="Clips left today">{o.voice.dailyLeft}</Fact>
        </Card>
        <Card title="Infrastructure" actions={<Button variant="ghost" className="min-h-[34px] px-3 text-xs" onClick={() => go('workers')}>Workers</Button>}>
          <Fact label="Mode">{o.system.distributed ? 'Separate workers' : 'Single process'}</Fact>
          <Fact label="Database">{o.system.database ? <Pill tone={o.system.database.ok ? 'up' : 'down'}>{o.system.database.kind}{o.system.database.ok ? '' : ' down'}</Pill> : 'n/a'}</Fact>
          <Fact label="Redis">{o.system.redis ? <Pill tone={!o.system.redis.configured ? 'mute' : o.system.redis.ok ? 'up' : 'down'}>{!o.system.redis.configured ? 'Not used' : o.system.redis.ok ? 'Connected' : 'Not answering'}</Pill> : 'n/a'}</Fact>
          <Fact label="Server log">{o.logs.size} lines, {o.logs.counts.error} errors</Fact>
          {o.system.gateway.map((g) => (
            <Fact key={g.id} label={`Quotes: ${g.id}`}><Pill tone={!g.configured ? 'mute' : g.breaker === 'open' ? 'down' : 'up'}>{!g.configured ? 'No key' : g.breaker === 'open' ? 'Breaker open' : 'OK'}</Pill></Fact>
          ))}
        </Card>
      </div>

      <Card title="Workers" hint="The keeper executes orders and the indexer writes the history. Restart, pause and resume are under Workers." actions={<Button variant="ghost" className="min-h-[34px] px-3 text-xs" onClick={() => go('workers')}>Manage</Button>}>
        {nets.length === 0 ? (
          <p className="text-sm text-mute">No network is served by this backend.</p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {nets.map(([key, n]) => {
              const k = workerState(n.keeper, o.system.distributed)
              const i = workerState(n.indexer, o.system.distributed)
              return (
                <div key={key} className="rounded-2xl border border-line p-3.5">
                  <div className="mb-1 text-sm font-semibold">{n.label}</div>
                  <Fact label="Keeper"><Pill tone={k.tone}>{k.label}</Pill></Fact>
                  <Fact label="Keeper wallet">{typeof n.keeper?.balanceUsdc === 'number' && n.keeper.balanceUsdc >= 0 ? `${n.keeper.balanceUsdc.toFixed(2)} USDC` : '-'}</Fact>
                  <Fact label="Queue (orders / DCA)">{`${n.keeper?.openOrders ?? 0} / ${n.keeper?.openDcas ?? 0}`}</Fact>
                  <Fact label="Executed">{n.keeper?.executed ?? 0}</Fact>
                  <Fact label="Indexer"><Pill tone={i.tone}>{i.label}</Pill></Fact>
                  <Fact label="Behind the chain">{typeof n.indexer?.lagBlocks === 'number' ? `${n.indexer.lagBlocks} blocks` : '-'}</Fact>
                  {(n.keeper?.lastError || n.indexer?.lastError) && <p className="mt-1 text-[11px] text-warn">{n.keeper?.lastError ?? n.indexer?.lastError}</p>}
                </div>
              )
            })}
          </div>
        )}
      </Card>

      {rpcEndpoints.length > 0 && (
        <Card title="Chain connections" hint={`How the backend reaches the chain: requests per endpoint, and the ones that refused (rate limit). ${o.rpc.reduce((n, p) => n + p.failovers, 0)} failovers so far.`}>
          <div className="thin-scroll overflow-x-auto rounded-2xl border border-line">
            <table className="w-full min-w-[480px] text-left text-xs">
              <thead className="bg-raised text-mute">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Endpoint</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Requests</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Refused</th>
                  <th className="px-3 py-2.5 font-semibold">State</th>
                </tr>
              </thead>
              <tbody>
                {rpcEndpoints.map((e, idx) => (
                  <tr key={`${e.url}-${idx}`} className="border-t border-line/70">
                    <td className="num break-all px-3 py-2.5">{e.url.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}</td>
                    <td className="num px-3 py-2.5 text-right">{e.requests.toLocaleString()}</td>
                    <td className="num px-3 py-2.5 text-right">{e.limited}</td>
                    <td className="px-3 py-2.5"><Pill tone={e.resting ? 'warn' : 'up'}>{e.resting ? 'Resting' : 'In use'}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}
