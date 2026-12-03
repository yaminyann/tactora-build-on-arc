import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { clsx } from 'clsx'
import { useAdminGet, type LogDto, type LogPageDto } from '@/trading/adminApi'
import { Button, Segmented } from '../ui'
import { Card, errText, PagedTable, SearchBox, Select, Pill, type Column } from './ui'
import { EventLog } from './AgentChat'

const LEVEL_TONE = { info: 'mute', warn: 'warn', error: 'down' } as const
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

/**
 * Follows the server log as it is written. A fetch with the admin token (a browser EventSource cannot send one) reads the stream; the newest
 * line is at the top, the last 300 are kept, and a dropped connection reconnects from the last line seen.
 */
function useLiveLog(token: string, on: boolean) {
  const [lines, setLines] = useState<LogDto[]>([])
  const [state, setState] = useState<'off' | 'connecting' | 'live' | 'reconnecting'>('off')
  const last = useRef(0)
  useEffect(() => {
    if (!on || !token) return
    const ctl = new AbortController()
    const flag = { stop: false }
    const run = async () => {
      while (!flag.stop) {
        setState(last.current ? 'reconnecting' : 'connecting')
        try {
          const res = await fetch(`/api/admin/logs/stream?after=${last.current}`, { headers: { authorization: `Bearer ${token}` }, signal: ctl.signal })
          if (!res.ok || !res.body) throw new Error('stream refused')
          setState('live')
          const reader = res.body.getReader()
          const dec = new TextDecoder()
          let buf = ''
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buf += dec.decode(value, { stream: true })
            let at: number
            const fresh: LogDto[] = []
            while ((at = buf.indexOf('\n\n')) >= 0) {
              const block = buf.slice(0, at)
              buf = buf.slice(at + 2)
              const data = block.split('\n').find((l) => l.startsWith('data:'))
              if (!data) continue
              try {
                const e = JSON.parse(data.slice(5)) as LogDto
                if (e.id > last.current) {
                  last.current = e.id
                  fresh.push(e)
                }
              } catch {
                /* a partial line: the next read completes it */
              }
            }
            if (fresh.length) setLines((prev) => [...fresh.reverse(), ...prev].slice(0, 300))
          }
        } catch {
          if (ctl.signal.aborted) return
        }
        if (!flag.stop) await new Promise((r) => setTimeout(r, 2_000))
      }
    }
    void run()
    return () => {
      flag.stop = true
      ctl.abort()
    }
  }, [token, on])
  return { lines, state: on ? state : ('off' as const), clear: () => setLines([]) }
}

function LogLine({ e }: { e: LogDto }) {
  return (
    <div className={clsx('flex gap-2 border-b border-line/50 px-3 py-1.5 text-xs last:border-b-0', e.level === 'error' && 'bg-down/5', e.level === 'warn' && 'bg-warn/5')}>
      <span className="num shrink-0 text-mute">{time(e.at)}</span>
      <Pill tone={LEVEL_TONE[e.level]}>{e.level}</Pill>
      <span className="num shrink-0 text-mute">{e.source}</span>
      <span className="num min-w-0 break-words">{e.message}</span>
    </div>
  )
}

function ServerLog({ token }: { token: string }) {
  const [live, setLive] = useState(true)
  const [level, setLevel] = useState<'' | 'warn' | 'error'>('')
  const [source, setSource] = useState('')
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)
  const feed = useLiveLog(token, live)
  const params = new URLSearchParams({ page: String(page), limit: '50' })
  if (level) params.set('level', level)
  if (source) params.set('source', source)
  if (text) params.set('q', text)
  const q = useAdminGet<LogPageDto>(token, `/admin/logs?${params.toString()}`, { refetchMs: live ? undefined : 15_000 })
  const shown = feed.lines.filter((e) => (!level || (level === 'error' ? e.level === 'error' : e.level !== 'info')) && (!source || e.source === source) && (!text || e.message.toLowerCase().includes(text.toLowerCase())))

  const columns: Column<LogDto>[] = [
    { head: 'Time', cell: (e) => <span className="num whitespace-nowrap">{new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</span> },
    { head: 'Level', cell: (e) => <Pill tone={LEVEL_TONE[e.level]}>{e.level}</Pill> },
    { head: 'Source', cell: (e) => <span className="num">{e.source}</span> },
    { head: 'Message', className: 'min-w-[320px]', cell: (e) => <span className="num break-words">{e.message}</span> },
  ]

  return (
    <Card
      title="Server log"
      hint={`What the API, keeper, indexer and gateway printed. Keys and tokens are removed before a line is kept. The last ${q.data?.buffered ?? 2000} lines are held in memory; a restart empties them (the event log keeps what must last).`}
      actions={
        <>
          {q.data && (
            <span className="text-xs text-mute">
              {q.data.counts.error} errors, {q.data.counts.warn} warnings
            </span>
          )}
          <Button variant={live ? 'primary' : 'ghost'} className="min-h-[36px] px-3 text-xs" onClick={() => setLive(!live)}>
            {live ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
            {live ? `Live (${feed.state})` : 'Follow live'}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select label="Level" value={level} onChange={(v) => { setLevel(v); setPage(1) }} options={[{ id: '', label: 'All levels' }, { id: 'warn', label: 'Warnings and errors' }, { id: 'error', label: 'Errors only' }]} />
        <Select label="Source" value={source} onChange={(v) => { setSource(v); setPage(1) }} options={[{ id: '', label: 'All sources' }, ...(q.data?.sources ?? []).map((s) => ({ id: s, label: s }))]} />
        <SearchBox label="Search the log" placeholder="Search text" value={text} onChange={(v) => { setText(v); setPage(1) }} />
        {live && feed.lines.length > 0 && (
          <button className="text-xs font-semibold underline underline-offset-2" onClick={feed.clear}>
            Clear the live view
          </button>
        )}
      </div>

      {live ? (
        <div className="thin-scroll max-h-[520px] overflow-y-auto rounded-2xl border border-line" role="log" aria-live="off" aria-label="Live server log">
          {shown.length === 0 ? <p className="px-4 py-8 text-center text-sm text-mute">{feed.state === 'live' ? 'Waiting for the next line. Lines that already happened are in the list below when you stop following.' : 'Connecting...'}</p> : shown.map((e) => <LogLine key={e.id} e={e} />)}
        </div>
      ) : (
        <PagedTable columns={columns} rows={q.data?.rows} page={q.data?.page ?? page} pages={q.data?.pages ?? 1} total={q.data?.total ?? 0} onPage={setPage} loading={q.isLoading} busy={q.isFetching} error={q.isError ? errText(q.error) : null} empty="No log lines match." rowKey={(e) => String(e.id)} />
      )}
    </Card>
  )
}

export function LogsTab({ token }: { token: string }) {
  const [view, setView] = useState<'server' | 'audit' | 'events'>('server')
  return (
    <div className="space-y-4">
      <Segmented value={view} onChange={setView} options={[{ id: 'server', label: 'Server log' }, { id: 'events', label: 'Agent events' }, { id: 'audit', label: 'Admin actions' }]} />
      {view === 'server' && <ServerLog token={token} />}
      {view === 'events' && <EventLog token={token} title="Agent events" hint="Model calls, voice clips, tests and errors. Saved in the database for 30 days." />}
      {view === 'audit' && <EventLog token={token} kinds={['admin']} defaultKind="admin" title="Admin actions" hint="Who changed what: model choice, keys saved or removed, workers restarted or paused, voice switched, caches cleared. Kept 30 days. Key values are never recorded, only that a key was saved." />}
    </div>
  )
}

