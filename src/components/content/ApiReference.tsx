import { clsx } from 'clsx'
import { API_BASE, ENDPOINTS, ERROR_CODES, OTHER_ROUTES, RATE_LIMITS, type Endpoint, type Param } from '@/content/api'
import { Notice, Panel } from '../ui'
import { CopyButton } from '../brandkit/parts'
import { ContentPage } from './ContentLayout'
import { Code, DocText, Table } from './DocText'

const GROUPS = ['Status', 'Quotes', 'Market data', 'Agent'] as const

const go = (id: string) => document.getElementById(`api-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })

function ParamTable({ title, rows }: { title: string; rows: Param[] }) {
  return (
    <>
      <h4 className="mt-5 text-sm font-semibold">{title}</h4>
      <Table head={['Name', 'Type', 'Required', 'Notes']} rows={rows.map((p) => [`\`${p.name}\``, p.type, p.required ? 'Yes' : 'No', p.note])} />
    </>
  )
}

function EndpointCard({ e }: { e: Endpoint }) {
  return (
    <Panel className="scroll-mt-32 p-5 sm:p-7">
      <div id={`api-${e.id}`} className="scroll-mt-32" />
      <div className="flex flex-wrap items-center gap-3">
        <span className={clsx('rounded-lg px-2.5 py-1 font-mono text-xs font-semibold', e.method === 'GET' ? 'bg-pill-up text-up' : 'bg-[rgb(255_236_190)] text-[rgb(120_80_0)]')}>{e.method}</span>
        <code className="min-w-0 break-all font-mono text-lg font-semibold">{e.path}</code>
        <CopyButton value={`${API_BASE}${e.path}`} label="the URL" className="ml-auto" />
      </div>
      <p className="mt-2 text-mute">{e.summary}</p>
      {e.params && <ParamTable title="Query parameters" rows={e.params} />}
      {e.body && <ParamTable title="JSON body" rows={e.body} />}
      <h4 className="mt-5 text-sm font-semibold">Request</h4>
      <Code code={e.request} lang="bash" className="!my-2" />
      <h4 className="mt-5 text-sm font-semibold">
        Response <span className="ml-1 font-normal text-mute">(shortened, sample values)</span>
      </h4>
      <Code code={e.response} lang="json" className="!my-2" />
      {e.notes && <DocText text={e.notes.map((n) => `- ${n}`).join('\n')} className="mt-3 text-sm" />}
    </Panel>
  )
}

export function ApiReferencePage() {
  return (
    <ContentPage
      wide
      title="API reference"
      intro="The HTTP API behind the app: quotes, tokens and market data. Requests and limits are real. Response bodies are shortened and use sample values."
      badge={{ label: 'Sample responses', tone: 'mute' }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="min-w-0 lg:sticky lg:top-[calc(var(--header-h)+env(safe-area-inset-top)+1rem)] lg:max-h-[calc(100dvh-5.5rem)] lg:self-start lg:overflow-y-auto">
          <nav aria-label="Endpoints" className="hidden space-y-5 lg:block">
            <button type="button" onClick={() => go('overview')} className="block w-full rounded-full px-4 py-2 text-left text-sm font-semibold text-mute hover:bg-panel hover:text-ink">
              Overview
            </button>
            {GROUPS.map((g) => (
              <div key={g}>
                <p className="px-4 pb-1.5 text-sm font-semibold text-mute">{g}</p>
                <ul className="space-y-0.5">
                  {ENDPOINTS.filter((e) => e.group === g).map((e) => (
                    <li key={e.id}>
                      <button type="button" onClick={() => go(e.id)} className="flex w-full items-center gap-2 rounded-full px-4 py-2 text-left text-sm font-medium text-mute hover:bg-panel/70 hover:text-ink">
                        <span className="w-9 shrink-0 font-mono text-[10px] font-semibold">{e.method}</span>
                        <span className="min-w-0 truncate font-mono text-[13px]">{e.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <button type="button" onClick={() => go('more')} className="block w-full rounded-full px-4 py-2 text-left text-sm font-semibold text-mute hover:bg-panel hover:text-ink">
              More routes
            </button>
            <button type="button" onClick={() => go('errors')} className="block w-full rounded-full px-4 py-2 text-left text-sm font-semibold text-mute hover:bg-panel hover:text-ink">
              Limits and errors
            </button>
          </nav>
          <nav aria-label="Endpoints" className="thin-scroll -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 lg:hidden">
            {ENDPOINTS.map((e) => (
              <button key={e.id} type="button" onClick={() => go(e.id)} className="shrink-0 rounded-full bg-panel px-4 py-2.5 font-mono text-[13px] font-semibold text-mute shadow-card">
                {e.path}
              </button>
            ))}
          </nav>
        </aside>

        <div className="min-w-0 space-y-5">
          <Panel className="p-5 sm:p-7">
            <div id="api-overview" className="scroll-mt-32" />
            <h2 className="text-2xl font-semibold tracking-tight">Overview</h2>
            <dl className="mt-4 divide-y divide-line text-sm">
              <div className="flex items-center gap-3 py-2.5">
                <dt className="w-28 shrink-0 text-mute">Base URL</dt>
                <dd className="min-w-0 flex-1 break-all font-mono">{API_BASE}</dd>
                <CopyButton value={API_BASE} label="the base URL" />
              </div>
              <div className="flex gap-3 py-2.5">
                <dt className="w-28 shrink-0 text-mute">Format</dt>
                <dd>JSON over HTTPS. Read routes are GET. Errors are {'{ "error": { "code", "message" } }'}.</dd>
              </div>
              <div className="flex gap-3 py-2.5">
                <dt className="w-28 shrink-0 text-mute">Access</dt>
                <dd>No key. Routes are built for the Tactora app: they are rate limited per client, and the quote routes can be limited to the app&apos;s own origin.</dd>
              </div>
            </dl>
            <div className="mt-4">
              <Notice tone="info" title="Not a trading API">
                Nothing here moves funds or signs for you. A quote returns a transaction for your wallet to sign, and your wallet decides.
              </Notice>
            </div>
          </Panel>

          {ENDPOINTS.map((e) => (
            <EndpointCard key={e.id} e={e} />
          ))}

          <Panel className="p-5 sm:p-7">
            <div id="api-more" className="scroll-mt-32" />
            <h2 className="text-2xl font-semibold tracking-tight">More routes</h2>
            <p className="mt-1 text-mute">Used by the app and described in the repository docs. Some need a wallet sign-in.</p>
            <Table head={['Method', 'Path', 'What it does']} rows={OTHER_ROUTES.map((r) => [r.method, `\`${r.path}\``, r.note])} />
          </Panel>

          <Panel className="p-5 sm:p-7">
            <div id="api-errors" className="scroll-mt-32" />
            <h2 className="text-2xl font-semibold tracking-tight">Limits and errors</h2>
            <h3 className="mt-4 text-sm font-semibold">Requests per minute, per client</h3>
            <Table head={['Bucket', 'Default']} rows={RATE_LIMITS.map(([a, b]) => [a === 'Everything else' ? a : `\`${a}\``, b])} />
            <p className="text-sm text-mute">Over the limit the server answers 429 with a retry-after header in seconds. The limits can be scaled by the operator.</p>
            <h3 className="mt-6 text-sm font-semibold">Error codes</h3>
            <Table head={['Code', 'HTTP', 'Meaning']} rows={ERROR_CODES.map(([c, h, m]) => [`\`${c}\``, h, m])} />
          </Panel>
        </div>
      </div>
    </ContentPage>
  )
}
