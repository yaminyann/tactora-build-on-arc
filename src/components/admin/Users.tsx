import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { buildAddressExplorerUrl, buildTxExplorerUrl } from '@/onchain-facts'
import { ago, useAdminGet, WALLET_LABEL, type ListedUserDto, type UserDetailDto, type UsersPageDto, type WalletKindDto } from '@/trading/adminApi'
import { ACTIVITY_PAGE_SIZE, activityTable, useActivity } from '@/trading/activity'
import { fmtDateTime, fmtNum, fmtUsd, shortAddr } from '@/trading/format'
import type { NetworkConfig } from '@/trading/networks'
import { unitsToNumber } from '@/trading/platform'
import { fetchPnl } from '@/trading/report'
import { useTokenList } from '@/trading/tokens'
import type { Address } from 'viem'
import { Notice, Skeleton } from '../ui'
import { adminPath } from './route'
import { WalletStrategies } from './Strategies'
import { Card, errText, Fact, PagedTable, Pill, SearchBox, Select, Stat, StatGrid, type Column } from './ui'

const usd = (units: string) => fmtUsd(unitsToNumber(units), 2)

const SORTS = [
  { id: 'volume', label: 'Most volume' },
  { id: 'recent', label: 'Recently active' },
  { id: 'newest', label: 'Newest users' },
  { id: 'orders', label: 'Most orders and DCA' },
  { id: 'swaps', label: 'Most swaps' },
] as const
type Sort = (typeof SORTS)[number]['id']

const KINDS = Object.keys(WALLET_LABEL) as WalletKindDto[]
const KIND_OPTIONS: { id: WalletKindDto | ''; label: string }[] = [{ id: '', label: 'All wallet types' }, ...KINDS.map((id) => ({ id, label: WALLET_LABEL[id] }))]

const KIND: Record<UserDetailDto['stats']['recent'][number]['kind'], string> = {
  order_created: 'Order placed',
  order_filled: 'Order filled',
  dca_created: 'DCA started',
  dca_run: 'DCA buy',
  swap: 'Swap',
}

/** Every wallet that has used the platform or connected to it: counts, volume and last activity, sorted and searched on the server, with a page for each wallet. */
function UsersList({ token, network }: { token: string; network: NetworkConfig }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('volume')
  const [kind, setKind] = useState<WalletKindDto | ''>('')
  const [page, setPage] = useState(1)
  const res = useAdminGet<UsersPageDto>(token, `/admin/platform/users?network=${network.key}&page=${page}&limit=20&sort=${sort}&kind=${kind}&q=${encodeURIComponent(q)}`, { refetchMs: 30_000 })
  const d = res.data
  const w = d?.wallets
  const columns: Column<ListedUserDto>[] = [
    {
      head: 'Wallet',
      cell: (u) => (
        <a href={adminPath('users', u.address)} className="num font-semibold underline underline-offset-2" title={u.address}>
          {shortAddr(u.address)}
        </a>
      ),
    },
    { head: 'Wallet type', cell: (u) => <Pill tone={u.kind === 'passkey' ? 'accent' : 'mute'}>{WALLET_LABEL[u.kind]}</Pill> },
    { head: 'Orders (filled)', num: true, cell: (u) => `${u.orders} (${u.filled})` },
    { head: 'DCA plans', num: true, cell: (u) => `${u.dcaPlans} (${u.dcaRuns} buys)` },
    { head: 'Swaps', num: true, cell: (u) => u.swaps },
    { head: 'Volume', num: true, cell: (u) => <span className="font-semibold">{usd(u.volumeUnits)}</span> },
    { head: 'First seen', cell: (u) => <span className="text-mute">{fmtDateTime(u.firstSeen)}</span> },
    { head: 'Last active', cell: (u) => <span className="text-mute">{u.traded ? fmtDateTime(u.lastSeen) : `Connected ${fmtDateTime(u.lastSeen)}, no trades`}</span> },
  ]
  return (
    <div className="space-y-3">
      <StatGrid cols={5}>
        <Stat label="Users" value={d ? fmtNum(d.usersTotal, 0) : '-'} sub={`traded on ${network.label}`} />
        <Stat label="New, 7 days" value={d ? fmtNum(d.new7d, 0) : '-'} sub="first trade this week" />
        <Stat label="Active, 7 days" value={w ? fmtNum(w.active7d, 0) : '-'} sub={d ? `${d.active7d} of them traded` : 'traded or connected'} />
        <Stat label="Passkey wallets" value={w ? fmtNum(w.byKind.passkey.all, 0) : '-'} sub={w ? `${w.byKind.passkey.traded} traded` : 'loading'} />
        <Stat label="Not traded yet" value={w ? fmtNum(w.connectedOnly, 0) : '-'} sub="connected only" />
      </StatGrid>
      <Card title="By wallet type" hint="One wallet counts once. Connections are reported by the app and are not tied to a network; trades are read from the chain.">
        {w ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-mute">
                  <th className="py-1.5 font-semibold">Wallet type</th>
                  <th className="py-1.5 text-right font-semibold">Wallets</th>
                  <th className="py-1.5 text-right font-semibold">Traded</th>
                  <th className="py-1.5 text-right font-semibold">Active, 7 days</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {KINDS.filter((k) => w.byKind[k].all > 0).map((k) => (
                  <tr key={k}>
                    <td className="py-1.5 font-semibold">{WALLET_LABEL[k]}</td>
                    <td className="num py-1.5 text-right">{fmtNum(w.byKind[k].all, 0)}</td>
                    <td className="num py-1.5 text-right">{fmtNum(w.byKind[k].traded, 0)}</td>
                    <td className="num py-1.5 text-right">{fmtNum(w.byKind[k].active7d, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {w.all === 0 && <p className="py-3 text-center text-sm text-mute">No wallet has connected or traded yet.</p>}
          </div>
        ) : res.isError ? (
          <p className="text-xs text-mute">{errText(res.error)}</p>
        ) : (
          <Skeleton className="h-20" />
        )}
      </Card>
      <Card
        title="All users"
        hint="Open a wallet to see its orders, DCA, swaps, profit and loss and how it uses the agent."
        actions={
          <>
            <Select label="Wallet type" value={kind} onChange={(v) => { setKind(v); setPage(1) }} options={KIND_OPTIONS} />
            <Select label="Sort users" value={sort} onChange={(v) => { setSort(v); setPage(1) }} options={SORTS.map((s) => ({ id: s.id, label: s.label }))} />
            <SearchBox label="Search by address" placeholder="Search address" value={q} onChange={(v) => { setQ(v); setPage(1) }} />
          </>
        }
      >
        <PagedTable
          columns={columns}
          rows={d?.rows}
          page={d?.page ?? page}
          pages={d?.pages ?? 1}
          total={d?.total ?? 0}
          onPage={setPage}
          loading={res.isLoading}
          busy={res.isFetching}
          error={res.isError ? errText(res.error) : null}
          empty={q || kind ? 'No wallet matches.' : 'Wallets appear here after they connect, or after their first order, DCA plan or swap.'}
          rowKey={(u) => u.address}
        />
      </Card>
    </div>
  )
}

function UserDetail({ token, network, address }: { token: string; network: NetworkConfig; address: string }) {
  const [page, setPage] = useState(1)
  const detail = useAdminGet<UserDetailDto>(token, `/admin/user?network=${network.key}&address=${address}`, { refetchMs: 30_000 })
  const pnl = useQuery({ queryKey: ['admin-user-pnl', network.chainId, address], queryFn: () => fetchPnl(network.chainId, address), retry: false, staleTime: 15_000 })
  const trades = useActivity(network.chainId, address as Address, page)
  const tokens = useTokenList(network).tokens
  const d = detail.data

  const table = trades.data ? activityTable(trades.data.rows, tokens, network.quote, 'trades') : null
  const tradeColumns: Column<string[]>[] = (table?.head ?? []).map((head, i) => ({ head, cell: (r) => r[i] }))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <a href={adminPath('users')} className="press inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-xs font-semibold">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> All users
        </a>
        <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" className="num inline-flex items-center gap-1 break-all text-sm font-semibold underline underline-offset-2">
          {address}
          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
        </a>
      </div>

      {detail.isError && <Notice tone="error" title="Could not load this wallet">{errText(detail.error)}</Notice>}
      {!d && !detail.isError && <Skeleton className="h-40" />}
      {d && (
        <>
          <StatGrid cols={6}>
            <Stat label="Volume" value={usd(d.stats.volumeUnits.total)} sub={`orders ${usd(d.stats.volumeUnits.orders)}`} />
            <Stat label="Orders" value={fmtNum(d.stats.orders.created, 0)} sub={`${d.stats.orders.filled} filled, ${d.stats.orders.open} open`} />
            <Stat label="DCA plans" value={fmtNum(d.stats.dca.plans, 0)} sub={`${d.stats.dca.runs} buys, ${d.stats.dca.active} active`} />
            <Stat label="Swaps" value={fmtNum(d.stats.swaps.count, 0)} sub={`${usd(d.stats.volumeUnits.swaps)} valued`} />
            <Stat label="Realized PnL" value={pnl.data ? fmtUsd(unitsToNumber(pnl.data.realized), 2) : pnl.isError ? 'n/a' : '-'} tone={pnl.data ? (unitsToNumber(pnl.data.realized) > 0 ? 'up' : unitsToNumber(pnl.data.realized) < 0 ? 'down' : undefined) : undefined} sub={pnl.data ? (pnl.data.winRate === null ? 'no closed trades' : `win rate ${Math.round(pnl.data.winRate * 100)}%`) : 'from the trade log'} />
            <Stat label="Fees paid" value={pnl.data ? fmtUsd(unitsToNumber(pnl.data.fees.total), 2) : pnl.isError ? 'n/a' : '-'} sub="protocol, keeper and gas" />
          </StatGrid>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <Card title="Profile">
              <Fact label="Wallet type">{WALLET_LABEL[d.connection?.kind ?? 'unknown']}</Fact>
              <Fact label="Last connected">{d.connection ? fmtDateTime(d.connection.lastSeen) : '-'}</Fact>
              <Fact label="First seen">{d.profile ? fmtDateTime(d.profile.firstSeen) : '-'}</Fact>
              <Fact label="Last active">{d.profile ? fmtDateTime(d.profile.lastSeen) : '-'}</Fact>
              <Fact label="Cancelled orders">{d.stats.orders.cancelled}</Fact>
              <Fact label="Expired orders">{d.stats.orders.expired}</Fact>
              {Object.entries(d.stats.orders.byType)
                .sort((a, b) => b[1] - a[1])
                .map(([name, n]) => (
                  <Fact key={name} label={name}>
                    {n}
                  </Fact>
                ))}
            </Card>
            <Card title="Agent use" hint="Counts and times only. What this wallet wrote is private and is not readable here.">
              <Fact label="Messages saved">{d.chat ? fmtNum(d.chat.messages, 0) : '-'}</Fact>
              <Fact label="Spoken messages">{d.chat ? fmtNum(d.chat.voice, 0) : '-'}</Fact>
              <Fact label="First message">{d.chat?.firstAt ? ago(d.chat.firstAt) : '-'}</Fact>
              <Fact label="Last message">{d.chat?.lastAt ? ago(d.chat.lastAt) : '-'}</Fact>
              <Fact label="Model and voice calls, 30 days">{d.agent ? `${fmtNum(d.agent.total, 0)} (${d.agent.failed} failed)` : '-'}</Fact>
              <Fact label="Average answer time">{d.agent?.avgMs ? `${fmtNum(d.agent.avgMs, 0)} ms` : '-'}</Fact>
            </Card>
            <Card title="Latest activity">
              {d.stats.recent.length === 0 ? (
                <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">No activity indexed for this wallet.</p>
              ) : (
                <ul className="divide-y divide-line/60 text-sm">
                  {d.stats.recent.slice(0, 8).map((a) => (
                    <li key={`${a.txHash}-${a.kind}-${a.time}`} className="flex items-center justify-between gap-2 py-1.5">
                      <span className="font-semibold">{KIND[a.kind]}</span>
                      <span className="num text-xs">{a.usdcUnits ? usd(a.usdcUnits) : ''}</span>
                      <a href={buildTxExplorerUrl(d.chainId, a.txHash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-mute underline underline-offset-2">
                        {fmtDateTime(a.time)}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <WalletStrategies token={token} network={network} address={address} />

          <Card title="Trades" hint={`Newest first, ${ACTIVITY_PAGE_SIZE} a page, from the indexer.`}>
            <PagedTable
              columns={tradeColumns}
              rows={table?.rows}
              page={trades.data?.page ?? page}
              pages={trades.data?.pages ?? 1}
              total={trades.data?.total ?? 0}
              onPage={setPage}
              loading={trades.isLoading}
              busy={trades.isFetching}
              error={trades.isError ? errText(trades.error) : null}
              empty="No trades indexed for this wallet yet."
              rowKey={(r) => r.join('|')}
            />
          </Card>
        </>
      )}
    </div>
  )
}

export function UsersTab({ token, network, address }: { token: string; network: NetworkConfig; address: string | null }) {
  return address ? <UserDetail key={`${network.key}:${address}`} token={token} network={network} address={address} /> : <UsersList token={token} network={network} />
}
