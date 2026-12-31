/*
 * The HTTP API, one route at a time: a list to search on the left, what the route takes in the middle, and on the right the
 * request with a Send button that calls this site and shows the real answer. POST routes are not sent from here (they can
 * cost the operator money); their sample answer stays on screen.
 */
import { useEffect, useMemo, useState } from 'react'
import { Loader2, Play, Search } from 'lucide-react'
import { clsx } from 'clsx'
import { API_BASE, ENDPOINTS, ERROR_CODES, OTHER_ROUTES, RATE_LIMITS, type Endpoint } from '@/content/api'
import { pagePath } from '@/lib/route'
import { rowsFromBoard, sortRows, useMainnetBoard } from '@/trading/markets'
import { NETWORKS } from '@/trading/networks'
import { Notice, Segmented } from '../ui'
import { CopyButton } from '../brandkit/parts'
import { Code, DocText, Table } from './DocText'

const GROUPS = ['Status', 'Quotes', 'Market data', 'Agent'] as const
/** An address nobody holds the key of (and above 0x...ffff, which 0x requires): the quote routes need one, and a reader can type their own. */
const PLACEHOLDER_TAKER = '0x000000000000000000000000000000000001DEAd'
const SHOWN_CHARS = 8000

type Lang = 'curl' | 'js'
type Result = { ok: boolean; status: number; ms: number; body: string; cut: boolean }

const methodTone = (m: Endpoint['method']) => (m === 'GET' ? 'bg-pill-up text-up' : 'bg-[rgb(255_236_190)] text-[rgb(120_80_0)]')
const limitOf = (path: string) => RATE_LIMITS.find(([p]) => p === path)?.[1] ?? RATE_LIMITS[RATE_LIMITS.length - 1][1]
const sectionFromHash = () => {
  const id = typeof location === 'undefined' ? '' : location.hash.slice(1)
  return ENDPOINTS.some((e) => e.id === id) || id === 'more' || id === 'errors' ? id : 'overview'
}

/** What a route's parameters start with: real addresses where one is known, so Send works at once. */
function defaultsFor(token: string): Record<string, string> {
  return { chainId: String(NETWORKS.arc.chainId), sellToken: NETWORKS.arc.quote.address, buyToken: token, sellAmount: '1000000', taker: PLACEHOLDER_TAKER, slippageBps: '', token, tf: '1h' }
}

const queryOf = (e: Endpoint, values: Record<string, string>) =>
  (e.params ?? [])
    .filter((p) => (values[p.name] ?? '').trim() !== '')
    .map((p) => `${p.name}=${encodeURIComponent(values[p.name].trim())}`)
    .join('&')

function requestText(e: Endpoint, values: Record<string, string>, lang: Lang): string {
  if (e.method === 'POST') {
    if (lang === 'curl') return e.request
    const body = /-d '(.*)'/s.exec(e.request)?.[1] ?? '{}'
    return `const res = await fetch('${API_BASE}${e.path}', {\n  method: 'POST',\n  headers: { 'content-type': 'application/json' },\n  body: JSON.stringify(${body}),\n})\nconst data = await res.json()`
  }
  const qs = queryOf(e, values)
  const url = `${API_BASE}${e.path}${qs ? `?${qs}` : ''}`
  return lang === 'curl' ? `curl "${url}"` : `const res = await fetch('${url}')\nconst data = await res.json()`
}

export function ApiReferencePage() {
  const board = useMainnetBoard()
  // The busiest token is a sensible thing to quote and chart.
  const token = useMemo(() => sortRows(rowsFromBoard(board.data), { key: 'volume', dir: 'desc' })[0]?.address ?? '', [board.data])

  const [section, setSection] = useState(sectionFromHash)
  const [query, setQuery] = useState('')
  const [lang, setLang] = useState<Lang>('curl')
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({})
  const [results, setResults] = useState<Record<string, Result>>({})
  const [sending, setSending] = useState<string | null>(null)

  // A link to another route of this page only changes the fragment, so follow it.
  useEffect(() => {
    const onHash = () => setSection(sectionFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const endpoint = ENDPOINTS.find((e) => e.id === section)
  const values = endpoint ? { ...defaultsFor(token), ...edits[endpoint.id] } : {}

  const show = (id: string) => {
    setSection(id)
    history.replaceState(history.state, '', `${location.pathname}${id === 'overview' ? '' : `#${id}`}`)
    window.scrollTo({ top: 0 })
  }

  const send = async (e: Endpoint) => {
    setSending(e.id)
    const started = performance.now()
    try {
      const qs = queryOf(e, values)
      const res = await fetch(`/api${e.path}${qs ? `?${qs}` : ''}`)
      const text = await res.text()
      let body: string
      try {
        body = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        body = text || '(empty answer)'
      }
      setResults((r) => ({ ...r, [e.id]: { ok: res.ok, status: res.status, ms: Math.round(performance.now() - started), body: body.slice(0, SHOWN_CHARS), cut: body.length > SHOWN_CHARS } }))
    } catch {
      setResults((r) => ({ ...r, [e.id]: { ok: false, status: 0, ms: Math.round(performance.now() - started), body: 'The request could not be sent. Check your connection and try again.', cut: false } }))
    } finally {
      setSending(null)
    }
  }

  const needle = query.trim().toLowerCase()
  const matches = (e: Endpoint) => !needle || `${e.path} ${e.summary} ${e.group}`.toLowerCase().includes(needle)
  const navItem = (active: boolean) => clsx('flex w-full items-center gap-2 rounded-2xl px-3 py-2 text-left text-[13px] font-medium', active ? 'bg-raised text-ink' : 'text-mute hover:bg-raised/60 hover:text-ink')
  const tab = (active: boolean) => clsx('rounded-full px-3.5 py-1.5 text-[13px] font-semibold', active ? 'bg-panel text-ink shadow-card' : 'text-mute hover:text-ink')

  return (
    <div className="mx-auto w-full max-w-[1500px] pb-10">
      <header className="flex flex-wrap items-end justify-between gap-3 px-1 pb-4 pt-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">API</h1>
          <p className="mt-1 max-w-2xl text-sm text-mute">The HTTP API behind the app: quotes, tokens and market data. Sample answers use example values; Send shows the real one.</p>
        </div>
        <nav aria-label="Developer pages" className="flex items-center gap-1 rounded-full bg-raised/80 p-1">
          <a href={pagePath('docs')} className={tab(false)}>
            Docs
          </a>
          <a href={pagePath('api')} aria-current="page" className={tab(true)}>
            API
          </a>
          <a href={pagePath('changelog')} className={tab(false)}>
            Changelog
          </a>
        </nav>
      </header>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[250px_minmax(0,1fr)] xl:grid-cols-[250px_minmax(0,1fr)_minmax(0,440px)]">
        {/* The list of routes: a column from lg, a picker on a phone. */}
        <aside className="min-w-0 lg:sticky lg:top-[calc(var(--header-h)+env(safe-area-inset-top)+0.75rem)] lg:row-span-2 lg:max-h-[calc(100dvh-var(--header-h)-1.5rem)] lg:overflow-y-auto xl:row-span-1">
          <div className="lg:hidden">
            <label className="block">
              <span className="sr-only">Route</span>
              <select value={section} onChange={(ev) => show(ev.target.value)} className="h-11 w-full rounded-full border border-line bg-panel px-4 text-sm font-semibold">
                <option value="overview">Overview</option>
                {ENDPOINTS.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.method} {e.path}
                  </option>
                ))}
                <option value="more">More routes</option>
                <option value="errors">Limits and errors</option>
              </select>
            </label>
          </div>
          <div className="hidden rounded-[24px] bg-panel p-3 shadow-card lg:block">
            <label className="relative block">
              <span className="sr-only">Search routes</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-mute" aria-hidden="true" />
              <input value={query} onChange={(ev) => setQuery(ev.target.value)} placeholder="Search routes" className="h-9 w-full rounded-full bg-raised pl-9 pr-3 text-[13px] outline-none placeholder:text-mute focus-visible:ring-2 focus-visible:ring-ink" />
            </label>
            <nav aria-label="Routes" className="mt-2 space-y-3">
              {!needle && (
                <button type="button" onClick={() => show('overview')} aria-current={section === 'overview' ? 'page' : undefined} className={navItem(section === 'overview')}>
                  Overview
                </button>
              )}
              {GROUPS.map((g) => {
                const list = ENDPOINTS.filter((e) => e.group === g && matches(e))
                if (list.length === 0) return null
                return (
                  <div key={g}>
                    <p className="px-3 pb-1 text-xs font-semibold text-mute">{g}</p>
                    <ul>
                      {list.map((e) => (
                        <li key={e.id}>
                          <button type="button" onClick={() => show(e.id)} aria-current={section === e.id ? 'page' : undefined} className={navItem(section === e.id)}>
                            <span className={clsx('w-10 shrink-0 rounded-md py-0.5 text-center font-mono text-[10px] font-semibold', methodTone(e.method))}>{e.method}</span>
                            <span className="min-w-0 truncate font-mono">{e.path}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })}
              {needle && !ENDPOINTS.some(matches) && <p className="px-3 py-4 text-center text-xs text-mute">No route matches.</p>}
              {!needle && (
                <div className="border-t border-line pt-2">
                  <button type="button" onClick={() => show('more')} aria-current={section === 'more' ? 'page' : undefined} className={navItem(section === 'more')}>
                    More routes
                  </button>
                  <button type="button" onClick={() => show('errors')} aria-current={section === 'errors' ? 'page' : undefined} className={navItem(section === 'errors')}>
                    Limits and errors
                  </button>
                </div>
              )}
            </nav>
          </div>
        </aside>

        <section className={clsx('min-w-0 rounded-[24px] bg-panel p-5 shadow-card sm:p-7', !endpoint && section !== 'overview' && 'xl:col-span-2')} aria-live="polite">
          {section === 'overview' && <Overview />}
          {endpoint && (
            <>
              <h2 className="break-all font-mono text-xl font-semibold">{endpoint.path}</h2>
              <p className="mt-2 text-sm text-mute">{endpoint.summary}</p>
              <dl className="mt-5 divide-y divide-line border-y border-line text-sm">
                <Line label="Method">
                  <span className={clsx('rounded-md px-2 py-0.5 font-mono text-xs font-semibold', methodTone(endpoint.method))}>{endpoint.method}</span>
                </Line>
                <Line label="URL">
                  <span className="flex min-w-0 items-center gap-1">
                    <code className="min-w-0 truncate font-mono text-[13px]">{`${API_BASE}${endpoint.path}`}</code>
                    <CopyButton value={`${API_BASE}${endpoint.path}`} label="the URL" className="h-8 w-8" />
                  </span>
                </Line>
                <Line label="Limit">{limitOf(endpoint.path)} requests a minute per client</Line>
                <Line label="Key">None</Line>
              </dl>
              {endpoint.params && (
                <>
                  <h3 className="mt-6 text-sm font-semibold">Query parameters</h3>
                  <ul className="mt-2 divide-y divide-line">
                    {endpoint.params.map((p) => (
                      <li key={p.name} className="grid gap-x-4 gap-y-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
                        <div className="min-w-0">
                          <p className="text-sm">
                            <code className="font-mono font-semibold">{p.name}</code>
                            <span className="ml-2 text-xs text-mute">{p.type}</span>
                            {p.required ? <span className="ml-2 text-xs font-medium text-down">required</span> : <span className="ml-2 text-xs text-mute">optional</span>}
                          </p>
                          <p className="mt-0.5 text-xs text-mute">{p.note}</p>
                        </div>
                        <input
                          aria-label={p.name}
                          value={values[p.name] ?? ''}
                          onChange={(ev) => setEdits((all) => ({ ...all, [endpoint.id]: { ...all[endpoint.id], [p.name]: ev.target.value } }))}
                          placeholder={p.type === 'address' ? '0x...' : ''}
                          spellCheck={false}
                          className="h-9 w-full min-w-0 self-center rounded-xl border border-line bg-raised px-3 font-mono text-xs outline-none placeholder:text-mute focus-visible:ring-2 focus-visible:ring-ink"
                        />
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {endpoint.body && (
                <>
                  <h3 className="mt-6 text-sm font-semibold">JSON body</h3>
                  <Table head={['Name', 'Type', 'Required', 'Notes']} rows={endpoint.body.map((p) => [`\`${p.name}\``, p.type, p.required ? 'Yes' : 'No', p.note])} />
                </>
              )}
              {endpoint.notes && <DocText text={endpoint.notes.map((n) => `- ${n}`).join('\n')} className="mt-3 text-sm" />}
            </>
          )}
          {section === 'more' && (
            <>
              <h2 className="text-xl font-semibold tracking-tight">More routes</h2>
              <p className="mt-1 text-sm text-mute">Used by the app and described in the repository docs. Some need a wallet sign-in.</p>
              <Table head={['Method', 'Path', 'What it does']} rows={OTHER_ROUTES.map((r) => [r.method, `\`${r.path}\``, r.note])} />
            </>
          )}
          {section === 'errors' && (
            <>
              <h2 className="text-xl font-semibold tracking-tight">Limits and errors</h2>
              <h3 className="mt-4 text-sm font-semibold">Requests per minute, per client</h3>
              <Table head={['Bucket', 'Default']} rows={RATE_LIMITS.map(([a, b]) => [a === 'Everything else' ? a : `\`${a}\``, b])} />
              <p className="text-sm text-mute">Over the limit the server answers 429 with a retry-after header in seconds. The limits can be scaled by the operator.</p>
              <h3 className="mt-6 text-sm font-semibold">Error codes</h3>
              <Table head={['Code', 'HTTP', 'Meaning']} rows={ERROR_CODES.map(([c, h, m]) => [`\`${c}\``, h, m])} />
            </>
          )}
        </section>

        {(endpoint || section === 'overview') && (
          <aside className="min-w-0 space-y-4 lg:col-start-2 xl:sticky xl:top-[calc(var(--header-h)+env(safe-area-inset-top)+0.75rem)] xl:col-start-3">
            <TryPanel
              endpoint={endpoint ?? ENDPOINTS[0]}
              values={endpoint ? values : {}}
              lang={lang}
              onLang={setLang}
              sending={sending}
              result={results[(endpoint ?? ENDPOINTS[0]).id]}
              onSend={(e) => void send(e)}
            />
          </aside>
        )}
      </div>
    </div>
  )
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 py-2.5">
      <dt className="w-20 shrink-0 text-mute">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  )
}

/** The request as code, the Send button, and the answer: a live one after Send, the sample before. */
function TryPanel({ endpoint, values, lang, onLang, sending, result, onSend }: { endpoint: Endpoint; values: Record<string, string>; lang: Lang; onLang: (l: Lang) => void; sending: string | null; result: Result | undefined; onSend: (e: Endpoint) => void }) {
  const busy = sending === endpoint.id
  return (
    <>
      <div className="rounded-[24px] bg-panel p-3 shadow-card">
        <div className="flex items-center justify-between gap-2 px-1 pb-1">
          <Segmented value={lang} onChange={onLang} options={[{ id: 'curl', label: 'cURL' }, { id: 'js', label: 'JavaScript' }]} className="[&_button]:min-h-[30px] [&_button]:px-3 [&_button]:text-xs" />
          {endpoint.method === 'GET' ? (
            <button type="button" onClick={() => onSend(endpoint)} disabled={busy} className="press inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-xs font-semibold text-accent-ink hover:opacity-90 disabled:opacity-60">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
              Send
            </button>
          ) : (
            <span className="text-xs text-mute">Not sent from this page</span>
          )}
        </div>
        <Code code={requestText(endpoint, values, lang)} lang={lang === 'curl' ? 'bash' : 'javascript'} className="!mb-0 !mt-2 [&_pre]:whitespace-pre-wrap [&_pre]:break-all" />
      </div>
      <div className="rounded-[24px] bg-panel p-3 shadow-card">
        <p className="flex flex-wrap items-center gap-2 px-1 text-sm font-semibold">
          {result ? 'Answer' : 'Sample answer'}
          {result ? (
            <>
              <span className={clsx('num rounded-md px-1.5 py-0.5 text-[11px]', result.ok ? 'bg-pill-up text-up' : 'bg-pill-down text-down')}>{result.status || 'failed'}</span>
              <span className="num text-xs font-normal text-mute">{result.ms} ms</span>
            </>
          ) : (
            <span className="text-xs font-normal text-mute">example values</span>
          )}
        </p>
        <Code code={result ? result.body : endpoint.response} lang="json" className="!mb-0 !mt-2 [&_pre]:max-h-[46vh]" />
        {result?.cut && <p className="px-1 pt-2 text-xs text-mute">Shortened here; the full answer is longer.</p>}
      </div>
    </>
  )
}

function Overview() {
  return (
    <>
      <h2 className="text-xl font-semibold tracking-tight">Overview</h2>
      <dl className="mt-4 divide-y divide-line border-y border-line text-sm">
        <Line label="Base URL">
          <span className="flex min-w-0 items-center gap-1">
            <code className="min-w-0 truncate font-mono">{API_BASE}</code>
            <CopyButton value={API_BASE} label="the base URL" className="h-8 w-8" />
          </span>
        </Line>
        <Line label="Format">JSON over HTTPS. Read routes are GET. Errors are {'{ "error": { "code", "message" } }'}.</Line>
        <Line label="Access">No key. Routes are built for the app: rate limited per client, and the quote routes can be limited to its own origin.</Line>
      </dl>
      <div className="mt-4">
        <Notice tone="info" title="Not a trading API">
          Nothing here moves funds or signs for you. A quote returns a transaction for your wallet to sign, and your wallet decides.
        </Notice>
      </div>
      <p className="mt-4 text-sm text-mute">Pick a route on the left to see its parameters and try it.</p>
    </>
  )
}
