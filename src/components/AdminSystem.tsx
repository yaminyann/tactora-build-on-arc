import { useState } from 'react'
import { usePublicClient } from 'wagmi'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { erc20Abi, type Address } from 'viem'
import type { NetworkConfig } from '@/trading/networks'
import { adminCall } from '@/trading/platform'
import { formatToken } from '@/trading/math'
import { fmtDateTime } from '@/trading/format'
import { Badge, Button, Notice, Row, Skeleton } from './ui'
import { AddressLink, Section } from './AdminParts'

interface Worker {
  enabled: boolean
  running: boolean
  leader: boolean
  paused: boolean
  worker: boolean
  heartbeatAgeSec: number | null
  lastError: string | null
  notes?: string[]
}
interface KeeperInfo extends Worker {
  network: string
  keeperAddress: string | null
  role?: string
  lastTick: number | null
  executed: number
  openOrders: number
  openDcas: number
  backedOff: number
  balanceUsdc?: number
  instance?: string
}
interface IndexerInfo extends Worker {
  chainId: number | null
  contract: string | null
  cursor: string | null
  head: string | null
  lagBlocks: number | null
  indexedEvents: number
  lastRunAt: number | null
  instance?: string
}
interface SystemResponse {
  role: string
  distributed: boolean
  redis: { configured: boolean; ok: boolean; error: string | null }
  database: { kind: string; ok: boolean; error: string | null }
  keeper: KeeperInfo
  indexer: IndexerInfo
  gateway: { id: string; configured: boolean; breaker: string; consecutiveFailures: number }[]
  uptimeSeconds: number
  now: number
}

type Component = 'keeper' | 'indexer'

function state(w: Worker, hasWorker: boolean): { label: string; tone: 'up' | 'down' | 'warn' | 'mute' } {
  if (w.paused) return { label: 'Paused by an operator', tone: 'warn' }
  if (hasWorker && !w.worker) return { label: 'No worker reporting', tone: 'down' }
  if (w.running) return { label: 'Running', tone: 'up' }
  if (w.worker && !w.leader) return { label: 'Standby', tone: 'mute' }
  if (!w.enabled) return { label: 'Off', tone: 'mute' }
  return { label: 'Stopped', tone: 'down' }
}

function useUsdcBalance(network: NetworkConfig, address: Address | null) {
  const client = usePublicClient({ chainId: network.chainId })
  return useQuery({
    queryKey: ['keeper-usdc', network.key, address],
    enabled: Boolean(client && address),
    refetchInterval: 20_000,
    // One USDC balance, in the 6-decimal view. On Arc it is also the gas balance, so it is never added to a native figure.
    queryFn: () => client!.readContract({ address: network.quote.address, abi: erc20Abi, functionName: 'balanceOf', args: [address!] }),
  })
}

function Controls({ component, token, w }: { component: Component; token: string; w: Worker }) {
  const qc = useQueryClient()
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const act = useMutation({
    mutationFn: (action: 'restart' | 'pause' | 'resume') => adminCall<{ message: string }>(token, `/admin/system/${component}/${action}`, { method: 'POST' }),
    onSuccess: (r) => {
      setMessage({ tone: 'info', text: r.message })
      void qc.invalidateQueries({ queryKey: ['admin-system'] })
    },
    onError: (e) => setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'The command failed.' }),
  })
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" className="min-h-[40px]" disabled={act.isPending || w.paused} onClick={() => act.mutate('restart')}>
          Restart
        </Button>
        {w.paused ? (
          <Button variant="primary" className="min-h-[40px]" disabled={act.isPending} onClick={() => act.mutate('resume')}>
            Resume
          </Button>
        ) : (
          <Button variant="danger" className="min-h-[40px]" disabled={act.isPending} onClick={() => act.mutate('pause')}>
            Pause
          </Button>
        )}
      </div>
      {message && <p className={message.tone === 'error' ? 'text-[11px] font-semibold text-down' : 'text-[11px] text-mute'}>{message.text}</p>}
    </div>
  )
}

const ago = (ms: number | null, now: number) => (ms ? `${Math.max(0, Math.round((now - ms) / 1000))}s ago` : '-')

/** Live status of the keeper, the indexer and what they run on, with restart, pause and resume. */
export function SystemSection({ network, token }: { network: NetworkConfig; token: string }) {
  const sys = useQuery({
    queryKey: ['admin-system', token],
    refetchInterval: 5_000,
    retry: false,
    queryFn: () => adminCall<SystemResponse>(token, '/admin/system'),
  })
  const s = sys.data
  const balance = useUsdcBalance(network, (s?.keeper.keeperAddress ?? null) as Address | null)
  const low = balance.data !== undefined && balance.data < 1_000_000n

  if (sys.isError) return <Notice tone="error" title="Could not load the system status">The API did not answer. Check that it is running and that your admin session is still valid.</Notice>
  if (!s) return <Skeleton className="h-64" />

  const k = state(s.keeper, s.distributed)
  const ix = state(s.indexer, s.distributed)
  return (
    <div className="space-y-4">
      <Section title="Infrastructure" hint={s.distributed ? 'The API, the keeper and the indexer run as separate containers and report here through Redis.' : 'This process serves the API and also runs the keeper and the indexer.'}>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            <Row label="Mode" value={s.distributed ? 'Separate workers' : 'Single process'} />
            <Row label="API uptime" value={`${Math.floor(s.uptimeSeconds / 3600)}h ${Math.floor((s.uptimeSeconds % 3600) / 60)}m`} />
          </div>
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            <Row label="Redis" value={<Badge tone={!s.redis.configured ? 'mute' : s.redis.ok ? 'up' : 'down'}>{!s.redis.configured ? 'Not configured' : s.redis.ok ? 'Connected' : 'Not answering'}</Badge>} />
            <Row label="Database" value={<Badge tone={s.database.ok ? 'up' : 'down'}>{`${s.database.kind}${s.database.ok ? '' : ': not reachable'}`}</Badge>} />
          </div>
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            {s.gateway.map((p) => (
              <Row key={p.id} label={`Quotes: ${p.id}`} value={<Badge tone={!p.configured ? 'mute' : p.breaker === 'open' ? 'down' : 'up'}>{!p.configured ? 'No key' : p.breaker === 'open' ? 'Breaker open' : 'OK'}</Badge>} />
            ))}
          </div>
        </div>
        {s.redis.error && <p className="mt-2 text-[11px] text-warn">{s.redis.error}</p>}
        {s.database.error && <p className="mt-2 text-[11px] text-warn">{s.database.error}</p>}
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Keeper" hint="Sends the executions for orders and DCA plans and earns the keeper fee. Only the leader works; a standby takes over if it stops.">
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            <Row label="State" value={<Badge tone={k.tone}>{k.label}</Badge>} />
            <Row label="Network" value={s.keeper.network} />
            <Row label="Wallet" value={s.keeper.keeperAddress ? <AddressLink network={network} address={s.keeper.keeperAddress} /> : '-'} />
            <Row label="Gas balance" value={balance.data === undefined ? '-' : <span className={low ? 'text-warn' : ''}>{`${formatToken(balance.data, network.quote.decimals, 4)} ${network.quote.symbol}`}</span>} />
            <Row label="Executions" value={String(s.keeper.executed)} />
            <Row label="Queue: open orders / DCA / backed off" value={`${s.keeper.openOrders} / ${s.keeper.openDcas} / ${s.keeper.backedOff}`} />
            <Row label="Last tick" value={ago(s.keeper.lastTick, s.now)} />
            {s.distributed && <Row label="Worker heartbeat" value={s.keeper.heartbeatAgeSec === null ? 'None' : `${s.keeper.heartbeatAgeSec}s ago`} />}
          </div>
          {low && <p className="mt-2 text-[11px] text-warn">The keeper wallet is low on {network.quote.symbol}. Top it up so executions keep running.</p>}
          {s.keeper.lastError && <p className="mt-2 text-[11px] text-warn">{s.keeper.lastError}</p>}
          {(s.keeper.notes ?? []).map((n) => (
            <p key={n} className="mt-1 text-[11px] text-mute">{n}</p>
          ))}
          <Controls component="keeper" token={token} w={s.keeper} />
        </Section>

        <Section title="Indexer" hint="Writes the contract's events to the database. History, statistics and this admin page read from it.">
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            <Row label="State" value={<Badge tone={ix.tone}>{ix.label}</Badge>} />
            <Row label="Contract" value={s.indexer.contract ? <AddressLink network={network} address={s.indexer.contract} /> : '-'} />
            <Row label="Synced block / chain head" value={`${s.indexer.cursor ?? '-'} / ${s.indexer.head ?? '-'}`} />
            <Row label="Lag (blocks)" value={s.indexer.lagBlocks === null ? '-' : String(s.indexer.lagBlocks)} />
            <Row label="Events stored this run" value={String(s.indexer.indexedEvents)} />
            <Row label="Last run" value={s.indexer.lastRunAt ? fmtDateTime(Math.floor(s.indexer.lastRunAt / 1000)) : '-'} />
            {s.distributed && <Row label="Worker heartbeat" value={s.indexer.heartbeatAgeSec === null ? 'None' : `${s.indexer.heartbeatAgeSec}s ago`} />}
          </div>
          {s.indexer.lastError && <p className="mt-2 text-[11px] text-warn">{s.indexer.lastError}</p>}
          <Controls component="indexer" token={token} w={s.indexer} />
        </Section>
      </div>
    </div>
  )
}
