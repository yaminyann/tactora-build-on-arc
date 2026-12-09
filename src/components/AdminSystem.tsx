import { useState } from 'react'
import { usePublicClient } from 'wagmi'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { erc20Abi, type Address } from 'viem'
import { NETWORKS, type NetworkConfig, type NetworkKey } from '@/trading/networks'
import { adminCall } from '@/trading/platform'
import { formatToken } from '@/trading/math'
import { fmtDateTime } from '@/trading/format'
import { Badge, Button, Notice, Row, Segmented, Skeleton } from './ui'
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
  attention?: { item: string; fails: number; retryInSec: number }[]
  startError?: string | null
  loopRestarts?: number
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
  defaultNetwork: NetworkKey
  networks: Partial<Record<NetworkKey, { label: string; chainId: number; contract: string | null; keeper: KeeperInfo; indexer: IndexerInfo }>>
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

function Controls({ net, component, token, w }: { net: NetworkKey; component: Component; token: string; w: Worker }) {
  const qc = useQueryClient()
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const act = useMutation({
    mutationFn: (action: 'restart' | 'pause' | 'resume') => adminCall<{ message: string }>(token, `/admin/system/${net}/${component}/${action}`, { method: 'POST' }),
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

/**
 * Live status of the keeper, the indexer and what they run on, with restart, pause and resume. Testnet and mainnet each
 * have their own keeper wallet, keeper and indexer; the switch picks which pair is shown. Nothing done to one touches the other.
 */
export function SystemSection({ network: current, token }: { network: NetworkConfig; token: string }) {
  const [sel, setSel] = useState<NetworkKey>(current.key)
  const network = NETWORKS[sel]
  const sys = useQuery({
    queryKey: ['admin-system', token],
    refetchInterval: 5_000,
    retry: false,
    queryFn: () => adminCall<SystemResponse>(token, '/admin/system'),
  })
  const s = sys.data
  const view = s?.networks[sel]
  const balance = useUsdcBalance(network, (view?.keeper.keeperAddress ?? null) as Address | null)
  const low = balance.data !== undefined && balance.data < 1_000_000n

  if (sys.isError) return <Notice tone="error" title="Could not load the system status">The API did not answer. Check that it is running and that your admin session is still valid.</Notice>
  if (!s) return <Skeleton className="h-64" />
  const keys = Object.keys(s.networks) as NetworkKey[]
  if (!view) {
    return (
      <Notice tone="info" title={`${network.label} is not served by this backend`}>
        The API lists these networks: {keys.map((n) => NETWORKS[n].label).join(', ') || 'none'}. Set API_NETWORKS to include it.
      </Notice>
    )
  }
  const k = state(view.keeper, s.distributed)
  const ix = state(view.indexer, s.distributed)
  const sk = view.keeper
  const si = view.indexer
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented value={sel} onChange={setSel} options={keys.map((n) => ({ id: n, label: n === 'arc' ? 'Mainnet workers' : 'Testnet workers' }))} />
        <p className="text-xs text-mute">{view.contract ? <>Order contract <AddressLink network={network} address={view.contract} /></> : 'No order contract is set for this network yet.'}</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Keeper" hint="Sends the executions for orders and DCA plans and earns the keeper fee. Only the leader works; a standby takes over if it stops.">
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            <Row label="State" value={<Badge tone={k.tone}>{k.label}</Badge>} />
            <Row label="Network" value={sk.network} />
            <Row label="Wallet" value={sk.keeperAddress ? <AddressLink network={network} address={sk.keeperAddress} /> : '-'} />
            <Row label="Gas balance" value={balance.data === undefined ? '-' : <span className={low ? 'text-warn' : ''}>{`${formatToken(balance.data, network.quote.decimals, 4)} ${network.quote.symbol}`}</span>} />
            <Row label="Executions" value={String(sk.executed)} />
            <Row label="Queue: open orders / DCA / backed off" value={`${sk.openOrders} / ${sk.openDcas} / ${sk.backedOff}`} />
            <Row label="Last tick" value={ago(sk.lastTick, s.now)} />
            {s.distributed && <Row label="Worker heartbeat" value={sk.heartbeatAgeSec === null ? 'None' : `${sk.heartbeatAgeSec}s ago`} />}
          </div>
          {low && <p className="mt-2 text-[11px] text-warn">The keeper wallet is low on {network.quote.symbol}. Top it up so executions keep running.</p>}
          {sk.lastError && <p className="mt-2 text-[11px] text-warn">{sk.lastError}</p>}
          {sk.startError && !sk.running && <p className="mt-2 text-[11px] text-warn">Not running: {sk.startError}. It tries again by itself.</p>}
          {(sk.attention ?? []).length > 0 && (
            <div className="mt-2 rounded-xl bg-raised px-3 py-2 text-[11px]" role="status">
              <div className="font-semibold text-warn">Attention needed</div>
              <ul className="mt-1 space-y-0.5">
                {(sk.attention ?? []).map((a) => (
                  <li key={a.item}>{a.item}: failed {a.fails} times, next try in {a.retryInSec} s. Other orders are not affected.</li>
                ))}
              </ul>
            </div>
          )}
          {(sk.notes ?? []).map((n) => (
            <p key={n} className="mt-1 text-[11px] text-mute">{n}</p>
          ))}
          <Controls net={sel} component="keeper" token={token} w={sk} />
        </Section>

        <Section title="Indexer" hint="Writes the contract's events to the database. History, statistics and this admin page read from it.">
          <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
            <Row label="State" value={<Badge tone={ix.tone}>{ix.label}</Badge>} />
            <Row label="Contract" value={si.contract ? <AddressLink network={network} address={si.contract} /> : '-'} />
            <Row label="Synced block / chain head" value={`${si.cursor ?? '-'} / ${si.head ?? '-'}`} />
            <Row label="Lag (blocks)" value={si.lagBlocks === null ? '-' : String(si.lagBlocks)} />
            <Row label="Events stored this run" value={String(si.indexedEvents)} />
            <Row label="Last run" value={si.lastRunAt ? fmtDateTime(Math.floor(si.lastRunAt / 1000)) : '-'} />
            {s.distributed && <Row label="Worker heartbeat" value={si.heartbeatAgeSec === null ? 'None' : `${si.heartbeatAgeSec}s ago`} />}
          </div>
          {si.lastError && <p className="mt-2 text-[11px] text-warn">{si.lastError}</p>}
          <Controls net={sel} component="indexer" token={token} w={si} />
        </Section>
      </div>
    </div>
  )
}
