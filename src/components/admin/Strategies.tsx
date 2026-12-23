import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { useAdminGet, WALLET_LABEL, type AdminStrategiesDto, type AdminStrategyEventDto, type AdminStrategyRowDto, type AdminStrategyWalletDto, type StrategyStatusDto } from '@/trading/adminApi'
import { fmtDateTime, fmtNum, shortAddr } from '@/trading/format'
import type { NetworkConfig } from '@/trading/networks'
import { Notice, Skeleton } from '../ui'
import { adminPath } from './route'
import { Card, errText, Fact, PagedTable, Pill, Select, Stat, StatGrid, type Column, type Tone } from './ui'

const STATUS: Record<StrategyStatusDto, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'mute' },
  pending: { label: 'Waiting for wallet', tone: 'warn' },
  active: { label: 'Active', tone: 'up' },
  paused: { label: 'Paused', tone: 'warn' },
  completed: { label: 'Completed', tone: 'accent' },
  cancelled: { label: 'Cancelled', tone: 'down' },
}
const STATUS_OPTIONS: { id: StrategyStatusDto | ''; label: string }[] = [{ id: '', label: 'Every status, deleted too' }, ...(Object.keys(STATUS) as StrategyStatusDto[]).map((id) => ({ id, label: STATUS[id].label }))]
const SOURCE: Record<string, string> = { chat: 'Written in chat', builder: 'Builder', template: 'Template', unknown: 'Unknown' }
const ACTION: Record<string, string> = { buy: 'Buy', sell: 'Sell', dca: 'DCA', trim: 'Trim', rebalance: 'Rebalance', unknown: 'Unknown' }
const EVENT: Record<string, string> = {
  created: 'Created',
  saved: 'Saved',
  activation_requested: 'Activation asked',
  activated: 'Activated',
  activation_failed: 'Activation failed',
  paused: 'Paused',
  resumed: 'Resumed',
  cancelled: 'Cancelled',
  completed: 'Completed',
  order_linked: 'Found on chain',
  execution: 'Executed',
  error: 'Error',
  note: 'Note',
}

const userLink = (wallet: string) => (
  <a href={adminPath('users', wallet)} className="num font-semibold underline underline-offset-2" title={wallet}>
    {shortAddr(wallet)}
  </a>
)

const txLinks = (chainId: number, hashes: string[]) =>
  hashes.length === 0 ? null : (
    <span className="flex flex-wrap gap-x-2">
      {hashes.map((h) => (
        <a key={h} href={buildTxExplorerUrl(chainId, h)} target="_blank" rel="noopener noreferrer" className="num inline-flex items-center gap-0.5 underline underline-offset-2">
          {h.slice(0, 8)}
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      ))}
    </span>
  )

const strategyColumns = (chainId: number, withWallet: boolean): Column<AdminStrategyRowDto>[] => [
  { head: 'Strategy', cell: (s) => <span className="block max-w-[320px]">{s.what}</span> },
  ...(withWallet ? [{ head: 'Wallet', cell: (s: AdminStrategyRowDto) => <>{userLink(s.wallet)} <span className="block text-mute">{WALLET_LABEL[s.walletKind]}</span></> }] : []),
  { head: 'Status', cell: (s) => <><Pill tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Pill>{s.deleted && <span className="mt-1 block text-mute">Deleted by the trader</span>}</> },
  { head: 'From', cell: (s) => <span>{SOURCE[s.source] ?? s.source}</span> },
  { head: 'Budget', num: true, cell: (s) => (s.budgetUsdc === null ? '-' : `${fmtNum(s.budgetUsdc, 2)} USDC`) },
  { head: 'On chain', cell: (s) => <>{s.orders + s.dcas > 0 && <span className="block">{s.orders} orders, {s.dcas} DCA</span>}{txLinks(chainId, s.txHashes) ?? (s.orders + s.dcas === 0 ? <span className="text-mute">Nothing yet</span> : null)}</> },
  { head: 'Changed', cell: (s) => <span className="text-mute">{fmtDateTime(Math.floor(s.updatedAt / 1000))}</span> },
]

const eventColumns = (chainId: number, withWallet: boolean): Column<AdminStrategyEventDto>[] => [
  { head: 'When', cell: (e) => <span className="text-mute">{fmtDateTime(Math.floor(e.at / 1000))}</span> },
  ...(withWallet ? [{ head: 'Wallet', cell: (e: AdminStrategyEventDto) => userLink(e.wallet) }] : []),
  { head: 'Event', cell: (e) => <span className="font-semibold">{EVENT[e.kind] ?? e.kind}</span> },
  { head: 'Strategy', cell: (e) => <span className="block max-w-[260px]">{e.what}</span> },
  { head: 'Detail', cell: (e) => <><span className="block max-w-[260px]">{e.message}</span>{txLinks(chainId, e.txHashes)}</> },
]

const strategiesUrl = (network: NetworkConfig, q: { wallet?: string; status?: string; page: number; logPage: number }) =>
  `/admin/strategies?chainId=${network.chainId}&page=${q.page}&logPage=${q.logPage}&status=${q.status ?? ''}&wallet=${q.wallet ?? ''}`

/** The strategies and history of one wallet, on its page under Users. */
export function WalletStrategies({ token, network, address }: { token: string; network: NetworkConfig; address: string }) {
  const [page, setPage] = useState(1)
  const [logPage, setLogPage] = useState(1)
  const res = useAdminGet<AdminStrategiesDto>(token, strategiesUrl(network, { wallet: address, page, logPage }), { refetchMs: 30_000 })
  const d = res.data
  return (
    <Card title="Strategies" hint="Strategy Builder rules this wallet saved while signed in, and what happened to them.">
      <PagedTable
        columns={strategyColumns(network.chainId, false)}
        rows={d?.list.rows}
        page={d?.list.page ?? page}
        pages={d?.list.pages ?? 1}
        total={d?.list.total ?? 0}
        onPage={setPage}
        loading={res.isLoading}
        busy={res.isFetching}
        error={res.isError ? errText(res.error) : null}
        empty="This wallet has saved no strategy on this network."
        rowKey={(s) => s.id}
      />
      {d && d.history.total > 0 && (
        <div className="mt-3">
          <h3 className="mb-2 text-xs font-semibold text-mute">History</h3>
          <PagedTable columns={eventColumns(network.chainId, false)} rows={d.history.rows} page={d.history.page} pages={d.history.pages} total={d.history.total} onPage={setLogPage} busy={res.isFetching} empty="No history yet." rowKey={(e) => e.id} />
        </div>
      )}
    </Card>
  )
}

/** Every strategy on one network: how many in each state, where they came from, who owns them and what happened. */
export function StrategiesTab({ token, network }: { token: string; network: NetworkConfig }) {
  const [status, setStatus] = useState<StrategyStatusDto | ''>('')
  const [wallet, setWallet] = useState('')
  const [page, setPage] = useState(1)
  const [logPage, setLogPage] = useState(1)
  const res = useAdminGet<AdminStrategiesDto>(token, strategiesUrl(network, { wallet, status, page, logPage }), { refetchMs: 30_000 })
  const d = res.data
  const show = (w: string) => {
    setWallet(w)
    setPage(1)
    setLogPage(1)
  }

  const walletColumns: Column<AdminStrategyWalletDto>[] = [
    { head: 'Wallet', cell: (w) => userLink(w.wallet) },
    { head: 'Type', cell: (w) => <Pill tone={w.walletKind === 'passkey' ? 'accent' : 'mute'}>{WALLET_LABEL[w.walletKind]}</Pill> },
    { head: 'Strategies', num: true, cell: (w) => w.total },
    { head: 'Active', num: true, cell: (w) => w.active },
    { head: 'Paused', num: true, cell: (w) => w.paused },
    { head: 'Completed', num: true, cell: (w) => w.completed },
    { head: 'Changed', cell: (w) => <span className="text-mute">{fmtDateTime(Math.floor(w.updatedAt / 1000))}</span> },
    {
      head: 'Filter',
      cell: (w) => (
        <button type="button" onClick={() => show(w.wallet)} className="press rounded-full border border-line px-3 py-1 text-xs font-semibold">
          Show only
        </button>
      ),
    },
  ]

  if (res.isError && !d) return <Notice tone="error" title="Could not load strategies">{errText(res.error)}</Notice>
  if (!d) return <Skeleton className="h-96" />
  return (
    <div className="space-y-3">
      <StatGrid cols={6}>
        <Stat label="Strategies" value={fmtNum(d.totals.strategies, 0)} sub={d.totals.deleted > 0 ? `${d.totals.deleted} more deleted` : `on ${network.label}`} />
        <Stat label="Wallets" value={fmtNum(d.totals.wallets, 0)} sub="with a saved strategy" />
        <Stat label="Active" value={fmtNum(d.byStatus.active, 0)} tone="up" sub={`${d.byStatus.pending} waiting for a wallet`} />
        <Stat label="Paused" value={fmtNum(d.byStatus.paused, 0)} sub={`${d.byStatus.draft} drafts`} />
        <Stat label="Completed" value={fmtNum(d.byStatus.completed, 0)} sub={`${d.byStatus.cancelled} cancelled`} />
        <Stat label="History lines" value={fmtNum(d.totals.logs, 0)} sub="every status change and fill" />
      </StatGrid>
      {d.totals.truncated && <Notice tone="info" title="The breakdowns cover the newest strategies">Status counts above are complete. Templates, sources and wallets are worked out from the newest ones only.</Notice>}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Card title="Templates used" hint="Strategies started from a ready-made one.">
          {d.byTemplate.length === 0 ? <p className="text-sm text-mute">None yet.</p> : d.byTemplate.map((t) => <Fact key={t.id} label={t.name}>{t.total} ({t.active} active)</Fact>)}
        </Card>
        <Card title="Made with" hint="Where the rules were written, and what they do.">
          {Object.keys(d.bySource).length === 0 && <p className="text-sm text-mute">None yet.</p>}
          {Object.entries(d.bySource).map(([k, n]) => <Fact key={k} label={SOURCE[k] ?? k}>{n}</Fact>)}
          {Object.entries(d.byAction).map(([k, n]) => <Fact key={`a-${k}`} label={`${ACTION[k] ?? k} strategies`}>{n}</Fact>)}
        </Card>
        <Card title="By wallet type" hint="Wallets with a saved strategy.">
          {d.byWalletKind.length === 0 ? <p className="text-sm text-mute">None yet.</p> : d.byWalletKind.map((k) => <Fact key={k.kind} label={WALLET_LABEL[k.kind]}>{k.wallets} {k.wallets === 1 ? 'wallet' : 'wallets'}, {k.strategies}</Fact>)}
        </Card>
      </div>

      <Card title="Wallets" hint="The wallets with the most recently changed strategies.">
        <PagedTable columns={walletColumns} rows={d.wallets} page={1} pages={1} total={d.wallets.length} onPage={() => undefined} empty="No wallet has saved a strategy on this network." rowKey={(w) => w.wallet} />
      </Card>

      <Card
        title="Strategies"
        hint={wallet ? `Only ${shortAddr(wallet)}.` : 'Newest change first. Written from the rules; names typed by traders are not shown.'}
        actions={
          <>
            {wallet && (
              <button type="button" onClick={() => show('')} className="press min-h-[40px] rounded-full border border-line px-3 text-sm font-semibold">
                All wallets
              </button>
            )}
            <Select label="Status" value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={STATUS_OPTIONS} />
          </>
        }
      >
        <PagedTable columns={strategyColumns(network.chainId, true)} rows={d.list.rows} page={d.list.page} pages={d.list.pages} total={d.list.total} onPage={setPage} busy={res.isFetching} empty={status || wallet ? 'No strategy matches.' : 'Strategies appear here once a trader signs in and saves one.'} rowKey={(s) => s.id} />
      </Card>

      <Card title="Execution history" hint="Activations, orders found on chain, pauses, completions and errors, newest first.">
        <PagedTable columns={eventColumns(network.chainId, true)} rows={d.history.rows} page={d.history.page} pages={d.history.pages} total={d.history.total} onPage={setLogPage} busy={res.isFetching} empty="Nothing has happened yet." rowKey={(e) => e.id} />
      </Card>
    </div>
  )
}
