import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { fmtNum, fmtUsd, priceFmt } from '@/trading/format'
import { changeText } from '@/trading/markets'
import { adminCall } from '@/trading/platform'
import { Badge, Button, Notice, Skeleton } from '../ui'
import { Card, errText, Fact, PagedTable, SearchBox, Stat, StatGrid, type Column } from './ui'

interface Source {
  id: 'dexscreener' | 'geckoterminal'
  calls: number
  failures: number
  rateLimited: number
  lastOkAt: number | null
  lastErrorAt: number | null
  lastError: string | null
  lastMs: number | null
  avgMs: number | null
}

interface Market {
  token: string
  symbol: string
  name: string
  logoURI: string | null
  priceUsd: number
  change24hPct: number | null
  volume24hUsd: number
  liquidityUsd: number
  dex: string
  url: string | null
}

export interface MarketsDto {
  chainId: number
  generatedAt: number
  listed: number
  withPool: number
  withoutPool: { symbol: string; name: string; address: string }[]
  board: { source: string; totalVolume24hUsd: number; totalLiquidityUsd: number; markets: Market[] } | null
  activity: { source: string; coverage: string; totalVolume24hUsd: number; totalLiquidityUsd: number; trackedMarkets: number; trackedVolume24hUsd: number; pools: number } | null
  health: { sources: Source[]; gecko: { perMinute: number; usedLastMinute: number }; caches: { pools: number; markets: number; networkPools: number; candles: number } }
  errors: string[]
}

interface ProbeDto {
  at: number
  results: { id: string; label: string; ok: boolean; status: number | null; ms: number; detail: string }[]
}

const SOURCE_NAME: Record<string, string> = { dexscreener: 'DexScreener', geckoterminal: 'GeckoTerminal' }
const PAGE = 12
const ago = (at: number | null) => {
  if (at === null) return 'never'
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}

/** The columns of the pools table. Prices keep their significant digits; a change with no data is a dash, never a zero. */
const COLUMNS: Column<Market>[] = [
  { head: 'Coin', cell: (m) => <span className="font-semibold">{m.symbol} <span className="font-normal text-mute">{m.name !== m.symbol ? m.name : ''}</span></span> },
  { head: 'Price', num: true, cell: (m) => `$${priceFmt(m.priceUsd)}` },
  { head: '24h', num: true, cell: (m) => (m.change24hPct === null ? '-' : <span className={m.change24hPct >= 0 ? 'text-up' : 'text-down'}>{changeText(m.change24hPct)}</span>) },
  { head: 'Volume 24h', num: true, cell: (m) => fmtUsd(m.volume24hUsd, 0) },
  { head: 'Liquidity', num: true, cell: (m) => fmtUsd(m.liquidityUsd, 0) },
  {
    head: 'Pool',
    cell: (m) =>
      m.url ? (
        <a href={m.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
          {m.dex} <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      ) : (
        m.dex
      ),
  },
]

/** Coin data: what the app lists, which coins have a real pool, what the pools say, how the two free services are doing and a live check of each. */
export function MarketsTab({ token }: { token: string }) {
  const q = useQuery({ queryKey: ['admin-markets', token], queryFn: () => adminCall<MarketsDto>(token, '/admin/markets'), refetchInterval: 30_000, retry: false })
  const probe = useMutation({ mutationFn: () => adminCall<ProbeDto>(token, '/admin/markets/probe', { method: 'POST' }) })
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const d = q.data
  const needle = search.trim().toLowerCase()
  const rows = d?.board?.markets.filter((m) => !needle || m.symbol.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle) || m.token.includes(needle)) ?? []
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE)

  return (
    <div className="space-y-3">
      <Notice tone="info" title="Real pools exist on Arc Mainnet only">
        This screen shows Mainnet coin data, which is what the Markets page shows. Testnet coins are test tokens that follow reference prices (Coinbase), so they have no pools to read here.
      </Notice>

      {q.isLoading && <Skeleton className="h-72" />}
      {q.isError && (
        <Notice tone="error" title="Could not load coin data">
          {errText(q.error)}
        </Notice>
      )}
      {d?.errors.map((e) => (
        <Notice key={e} tone="warn" title="Part of the data could not be read">
          {e}
        </Notice>
      ))}

      {d && (
        <>
          <StatGrid cols={5}>
            <Stat label="Coins listed" value={fmtNum(d.listed, 0)} sub="in the token registry" />
            <Stat label="With a pool" value={fmtNum(d.withPool, 0)} sub="at least $1,000 liquidity" />
            <Stat label="Without a pool" value={fmtNum(d.withoutPool.length, 0)} sub="swap quote only, no chart" tone={d.withoutPool.length > d.withPool ? 'warn' : undefined} />
            <Stat label="Chain volume 24h" value={d.activity ? fmtUsd(d.activity.totalVolume24hUsd, 0) : '-'} sub={d.activity ? `${d.activity.pools} pools, ${d.activity.source}, ${d.activity.coverage}` : 'not available'} />
            <Stat label="Chain liquidity" value={d.activity ? fmtUsd(d.activity.totalLiquidityUsd, 0) : '-'} sub={d.board ? `table: ${fmtUsd(d.board.totalLiquidityUsd, 0)}` : undefined} />
          </StatGrid>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card title="Data services" hint="Counted since the server started. The coin pages fall back from DexScreener to GeckoTerminal and to cached answers.">
              {d.health.sources.map((s) => (
                <div key={s.id} className="border-b border-line/60 py-2 last:border-b-0">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-semibold">{SOURCE_NAME[s.id]}</span>
                    <Badge tone={s.calls === 0 ? 'mute' : s.lastErrorAt !== null && (s.lastOkAt === null || s.lastErrorAt > s.lastOkAt) ? 'warn' : 'up'}>
                      {s.calls === 0 ? 'Not used yet' : s.lastErrorAt !== null && (s.lastOkAt === null || s.lastErrorAt > s.lastOkAt) ? 'Last call failed' : 'Answering'}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-mute">
                    {fmtNum(s.calls, 0)} calls, {fmtNum(s.failures, 0)} failed{s.rateLimited > 0 ? ` (${s.rateLimited} rate limited)` : ''}, average {s.avgMs ?? '-'} ms, last ok {ago(s.lastOkAt)}
                    {s.lastError ? `, last error "${s.lastError}" ${ago(s.lastErrorAt)}` : ''}
                  </p>
                </div>
              ))}
              <div className="pt-2">
                <Fact label="GeckoTerminal calls this minute">
                  {d.health.gecko.usedLastMinute} / {d.health.gecko.perMinute}
                </Fact>
                <Fact label="Cached">
                  {d.health.caches.pools} pools, {d.health.caches.candles} charts, {d.health.caches.networkPools} network lists
                </Fact>
              </div>
            </Card>

            <Card
              title="Check every source now"
              hint="Asks each service one small question and times it, from this server."
              actions={
                <Button variant="primary" onClick={() => probe.mutate()} loading={probe.isPending} disabled={probe.isPending}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Run check
                </Button>
              }
            >
              {probe.isError && (
                <Notice tone="error" title="The check did not run">
                  {errText(probe.error)}
                </Notice>
              )}
              {!probe.data && !probe.isPending && !probe.isError && <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">Press Run check to test DexScreener, GeckoTerminal, Coinbase, the token registry and Circle's passkey service.</p>}
              {probe.data && (
                <ul className="space-y-1.5" aria-live="polite">
                  {probe.data.results.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-raised px-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="font-semibold">{r.label}</span>
                        <span className="block text-xs text-mute">{r.detail}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="num text-xs text-mute">{r.ms} ms</span>
                        <Badge tone={r.ok ? 'up' : 'down'}>{r.ok ? 'OK' : 'Failed'}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card
            title="Coins with a pool"
            hint={d.board ? `${rows.length} of ${d.board.markets.length} shown, busiest first. Source: ${d.board.source}.` : undefined}
            actions={<SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1) }} placeholder="Search a coin" label="Search coins" />}
          >
            <PagedTable columns={COLUMNS} rows={shown} page={Math.min(page, pages)} pages={pages} total={rows.length} onPage={setPage} empty={d.board ? 'No coin matches.' : 'No pool data right now.'} rowKey={(m) => m.token} />
          </Card>

          {d.withoutPool.length > 0 && (
            <Card title="Listed coins without a market" hint="They can still be swapped (the form shows a live quote), but there is no chart and no price history, on purpose.">
              <div className="flex flex-wrap gap-1.5">
                {d.withoutPool.map((t) => (
                  <span key={t.address} title={`${t.name} ${t.address}`} className="rounded-full bg-raised px-2.5 py-1 text-xs font-semibold">
                    {t.symbol}
                  </span>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
