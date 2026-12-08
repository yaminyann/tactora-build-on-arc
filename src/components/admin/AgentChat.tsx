import { useState } from 'react'
import { Lock } from 'lucide-react'
import { ago, fmtMs, fmtTokens, useAdminGet, type EventDto, type OverviewDto, type Paged, type ThreadDto } from '@/trading/adminApi'
import { fmtDateTime, shortAddr } from '@/trading/format'
import { Notice } from '../ui'
import { Card, errText, PagedTable, Pill, SearchBox, Select, Stat, StatGrid, type Column, type Tone } from './ui'

const tone = (e: EventDto): Tone => (e.ok ? 'up' : 'down')
const KIND_LABEL: Record<EventDto['kind'], string> = { chat: 'Chat model', voice: 'Voice', test: 'Test', admin: 'Admin action', error: 'Error', wallet: 'Wallet' }

/** The Agent event log: model calls, voice clips, tests and admin actions, one row each. Paged on the server. */
export function EventLog({ token, kinds, title, hint, defaultKind }: { token: string; kinds?: EventDto['kind'][]; title: string; hint?: string; defaultKind?: EventDto['kind'] | 'all' }) {
  const [kind, setKind] = useState<EventDto['kind'] | 'all'>(defaultKind ?? 'all')
  const [ok, setOk] = useState<'all' | '1' | '0'>('all')
  const [wallet, setWallet] = useState('')
  const [page, setPage] = useState(1)
  const params = new URLSearchParams({ page: String(page), limit: '20' })
  if (kind !== 'all') params.set('kind', kind)
  if (ok !== 'all') params.set('ok', ok)
  if (wallet) params.set('wallet', wallet)
  const q = useAdminGet<Paged<EventDto>>(token, `/admin/events?${params.toString()}`, { refetchMs: 15_000 })
  const allowed = kinds ?? (['chat', 'voice', 'test', 'admin', 'error', 'wallet'] as EventDto['kind'][])

  const columns: Column<EventDto>[] = [
    { head: 'When', cell: (e) => <span title={fmtDateTime(Math.floor(e.at / 1000))}>{ago(e.at)}</span> },
    { head: 'What', cell: (e) => KIND_LABEL[e.kind] },
    { head: 'Result', cell: (e) => <Pill tone={tone(e)}>{e.ok ? 'OK' : 'Failed'}</Pill> },
    { head: 'Wallet', cell: (e) => (e.wallet ? <span className="num" title={e.wallet}>{shortAddr(e.wallet)}</span> : <span className="text-mute">none</span>) },
    { head: 'Model', cell: (e) => (e.model ? <span className="num break-all">{e.model}</span> : <span className="text-mute">-</span>) },
    { head: 'Time', num: true, cell: (e) => fmtMs(e.ms) },
    { head: 'Tokens', num: true, cell: (e) => (e.tokensIn !== null || e.tokensOut !== null ? fmtTokens((e.tokensIn ?? 0) + (e.tokensOut ?? 0)) : '-') },
    { head: 'Mode', cell: (e) => (e.kind === 'chat' ? (e.stream ? 'Streamed' : 'Plain') : '-') },
    { head: 'Language', cell: (e) => e.lang ?? '-' },
    { head: 'Note', className: 'min-w-[200px] text-mute', cell: (e) => e.detail ?? '' },
  ]

  return (
    <Card title={title} hint={hint}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {allowed.length > 1 && (
          <Select label="What" value={kind} onChange={(v) => { setKind(v); setPage(1) }} options={[{ id: 'all', label: 'Everything' }, ...allowed.map((k) => ({ id: k, label: KIND_LABEL[k] }))]} />
        )}
        <Select label="Result" value={ok} onChange={(v) => { setOk(v); setPage(1) }} options={[{ id: 'all', label: 'Any result' }, { id: '1', label: 'Worked' }, { id: '0', label: 'Failed' }]} />
        <SearchBox label="Search by wallet" placeholder="Wallet address" value={wallet} onChange={(v) => { setWallet(v); setPage(1) }} />
      </div>
      <PagedTable
        columns={columns}
        rows={q.data?.rows}
        page={q.data?.page ?? page}
        pages={q.data?.pages ?? 1}
        total={q.data?.total ?? 0}
        onPage={setPage}
        loading={q.isLoading}
        busy={q.isFetching}
        error={q.isError ? errText(q.error) : null}
        empty="Nothing logged yet for this filter."
        rowKey={(e) => e.id}
      />
    </Card>
  )
}

/** Conversations as counts and times per wallet. What anyone wrote is private to that wallet and is not shown or even sent to this page. */
export function Conversations({ token }: { token: string }) {
  const [wallet, setWallet] = useState('')
  const [page, setPage] = useState(1)
  const params = new URLSearchParams({ page: String(page), limit: '20' })
  if (wallet) params.set('q', wallet)
  const q = useAdminGet<Paged<ThreadDto>>(token, `/admin/chat/threads?${params.toString()}`, { refetchMs: 20_000 })
  const columns: Column<ThreadDto>[] = [
    { head: 'Wallet', cell: (t) => <span className="num break-all" title={t.wallet}>{t.wallet}</span> },
    { head: 'Messages', num: true, cell: (t) => t.messages.toLocaleString() },
    { head: 'Spoken', num: true, cell: (t) => t.voice },
    { head: 'Started', cell: (t) => fmtDateTime(Math.floor(t.firstAt / 1000)) },
    { head: 'Last message', cell: (t) => <span title={fmtDateTime(Math.floor(t.lastAt / 1000))}>{ago(t.lastAt)}</span> },
  ]
  return (
    <Card title="Conversations" hint="One continuous conversation per wallet. This list shows how much each wallet talks to the Agent and when, never what was said.">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox label="Search by wallet" placeholder="Wallet address" value={wallet} onChange={(v) => { setWallet(v); setPage(1) }} />
        <span className="inline-flex items-center gap-1.5 text-[11px] text-mute">
          <Lock className="h-3 w-3" aria-hidden="true" /> Message text is private to each wallet and is not readable from the admin.
        </span>
      </div>
      <PagedTable
        columns={columns}
        rows={q.data?.rows}
        page={q.data?.page ?? page}
        pages={q.data?.pages ?? 1}
        total={q.data?.total ?? 0}
        onPage={setPage}
        loading={q.isLoading}
        busy={q.isFetching}
        error={q.isError ? errText(q.error) : null}
        empty="No conversations yet."
        rowKey={(t) => t.wallet}
      />
    </Card>
  )
}

export function AgentChatTab({ token }: { token: string }) {
  const o = useAdminGet<OverviewDto>(token, '/admin/overview', { refetchMs: 10_000 })
  const d = o.data
  const chatEvents = d?.events?.byKind.chat
  return (
    <div className="space-y-4">
      {o.isError && <Notice tone="error" title="Could not load the totals">{errText(o.error)}</Notice>}
      <StatGrid cols={6}>
        <Stat label="Conversations" value={d?.chat ? d.chat.wallets.toLocaleString() : '-'} sub="wallets that have chatted" />
        <Stat label="Messages" value={d?.chat ? d.chat.messages.toLocaleString() : '-'} sub={d?.chat ? `${d.chat.today} today` : undefined} />
        <Stat label="Spoken messages" value={d?.chat ? d.chat.voice.toLocaleString() : '-'} sub="sent from the microphone" />
        <Stat label="Model calls (24 h)" value={chatEvents?.total ?? 0} sub={`${chatEvents?.failed ?? 0} failed`} tone={(chatEvents?.failed ?? 0) > 0 ? 'warn' : undefined} />
        <Stat label="Average answer" value={fmtMs(chatEvents?.avgMs)} sub="model call, whole" />
        <Stat label="Active wallets (24 h)" value={d?.events?.wallets ?? 0} sub="asked the model" />
      </StatGrid>
      <Conversations token={token} />
      <EventLog token={token} kinds={['chat', 'error']} defaultKind="chat" title="Model calls" hint="Every time the Agent asked a language model: who (the wallet, if signed in), which model, how long it took, tokens used, and why it failed. No message text is stored." />
    </div>
  )
}
