import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check as CheckIcon, ExternalLink, FlaskConical, Sparkles } from 'lucide-react'
import { clsx } from 'clsx'
import { adminCall } from '@/trading/platform'
import { ago, fmtCost, fmtMs, fmtTokens, useAdminGet, type CatalogDto, type CatalogModelDto, type EventStatsDto, type ModelTestDto, type PresetsDto } from '@/trading/adminApi'
import { Button, Notice, Segmented, Skeleton, Switch } from '../ui'
import { Card, Check, errText, Pill, SearchBox, Select, Stat, StatGrid, PagedTable, type Column } from './ui'

type ProviderId = 'openrouter' | 'openai' | 'gemini' | 'custom'
interface Slot {
  provider: ProviderId
  model: string
}
interface LlmConfig {
  enabled: boolean
  primary: Slot | null
  fallback: Slot | null
  updatedAt: number
}
interface ProviderInfo {
  id: ProviderId
  label: string
  ready: boolean
  keyEnv: string
  keyless: boolean
  keySet: boolean
  signup: string
  note: string
}
interface LlmState {
  config: LlmConfig
  providers: ProviderInfo[]
  dailyBudgetLeft: number
}

const same = (a: LlmConfig, b: LlmConfig) => JSON.stringify({ ...a, updatedAt: 0 }) === JSON.stringify({ ...b, updatedAt: 0 })
const key = (s: Slot) => `${s.provider}/${s.model}`

/** What one chosen model costs and how it behaves, looked up in the catalog by its exact id. */
function SlotCard({ title, slot, token, onRemove, test, onTest, running }: { title: string; slot: Slot | null; token: string; onRemove?: () => void; test?: ModelTestDto; onTest: () => void; running: boolean }) {
  const lookup = useAdminGet<CatalogDto | PresetsDto>(token, `/admin/agent-llm/catalog?provider=${slot?.provider ?? 'openrouter'}&q=${encodeURIComponent(slot?.model ?? '')}&limit=5`, { enabled: Boolean(slot) })
  const exact = lookup.data?.kind === 'catalog' ? lookup.data.rows.find((m) => m.id === slot?.model) : undefined
  return (
    <div className="rounded-2xl border border-line p-3.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {slot && onRemove && (
          <button onClick={onRemove} className="min-h-[32px] text-xs font-semibold text-mute underline underline-offset-2">
            Remove
          </button>
        )}
      </div>
      {!slot ? (
        <p className="mt-2 text-xs text-mute">None. Pick one below.</p>
      ) : (
        <>
          <div className="mt-2 break-all text-sm font-semibold">{slot.model}</div>
          <div className="text-xs text-mute">{slot.provider}</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {exact ? (
              <>
                <Pill tone={exact.free ? 'up' : 'mute'}>{exact.free ? 'Free' : `${fmtCost(exact.per1000)} per 1,000 messages`}</Pill>
                {exact.json && <Pill tone="mute">JSON output</Pill>}
                {exact.reasoning && <Pill tone="warn">Reasoning (slower, dearer)</Pill>}
                {exact.context > 0 && <Pill tone="mute">{Math.round(exact.context / 1000)}k context</Pill>}
              </>
            ) : (
              <span className="text-xs text-mute">{slot.provider === 'openrouter' ? 'Not in the OpenRouter list: a typed name.' : 'Price not listed here.'}</span>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="ghost" className="min-h-[36px] px-3 text-xs" loading={running} disabled={running} onClick={onTest}>
              <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" /> Test
            </Button>
            {test && <TestResult t={test} />}
          </div>
        </>
      )}
    </div>
  )
}

function TestResult({ t }: { t: ModelTestDto }) {
  return (
    <span className="text-xs" role="status">
      {t.ok ? <Pill tone="up">Works</Pill> : <Pill tone="down">Failed</Pill>}{' '}
      {t.ok ? (
        <span className="text-mute">
          first word {fmtMs(t.firstWordMs)}, total {fmtMs(t.ms)}
          {t.tokensIn !== null ? `, ${fmtTokens((t.tokensIn ?? 0) + (t.tokensOut ?? 0))} tokens` : ''}
        </span>
      ) : (
        <span className="text-down">{t.error}</span>
      )}
    </span>
  )
}

export function ModelsTab({ token, goKeys }: { token: string; goKeys: () => void }) {
  const qc = useQueryClient()
  const cfgQ = useAdminGet<LlmState>(token, '/admin/agent-llm', { refetchMs: 20_000 })
  const [edit, setEdit] = useState<LlmConfig | null>(null)
  const [provider, setProvider] = useState<ProviderId>('openrouter')
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<'cost' | 'context' | 'name'>('cost')
  const [onlyFree, setOnlyFree] = useState(false)
  const [onlyJson, setOnlyJson] = useState(false)
  const [noReasoning, setNoReasoning] = useState(true)
  const [page, setPage] = useState(1)
  const [hours, setHours] = useState<24 | 168 | 720>(24)
  const [tests, setTests] = useState<Record<string, ModelTestDto | 'running'>>({})

  const state = cfgQ.data
  const draft = edit ?? state?.config ?? null
  const dirty = Boolean(state && draft && !same(draft, state.config))

  const params = new URLSearchParams({ provider, sort, page: String(page), limit: '15' })
  if (q) params.set('q', q)
  if (onlyFree) params.set('free', '1')
  if (onlyJson) params.set('json', '1')
  if (noReasoning) params.set('noreasoning', '1')
  const catalog = useAdminGet<CatalogDto | PresetsDto>(token, `/admin/agent-llm/catalog?${params.toString()}`)
  const stats = useAdminGet<EventStatsDto>(token, `/admin/events/stats?hours=${hours}`, { refetchMs: 30_000 })

  const save = useMutation({
    mutationFn: (c: LlmConfig) => adminCall<{ config: LlmConfig }>(token, '/admin/agent-llm', { method: 'PUT', body: JSON.stringify(c) }),
    onSuccess: () => {
      setEdit(null)
      void qc.invalidateQueries({ queryKey: ['admin'] })
      void qc.invalidateQueries({ queryKey: ['backend-health'] })
    },
  })

  const runTest = async (s: Slot) => {
    setTests((t) => ({ ...t, [key(s)]: 'running' }))
    try {
      const r = await adminCall<ModelTestDto>(token, '/admin/agent-llm/test', { method: 'POST', body: JSON.stringify(s) })
      setTests((t) => ({ ...t, [key(s)]: r }))
    } catch (e) {
      setTests((t) => ({ ...t, [key(s)]: { ok: false, ms: 0, firstWordMs: null, error: errText(e), command: null, reply: null, tokensIn: null, tokensOut: null } }))
    }
    void qc.invalidateQueries({ queryKey: ['admin'] })
  }

  const choose = (as: 'primary' | 'fallback', s: Slot) => {
    if (!draft) return
    setEdit(as === 'primary' ? { ...draft, enabled: true, primary: s } : { ...draft, fallback: s })
  }

  const providers = state?.providers ?? []
  const info = providers.find((p) => p.id === provider)
  const testOf = (s: Slot | null) => (s ? tests[key(s)] : undefined)

  const modelColumns: Column<CatalogModelDto>[] = [
    {
      head: 'Model',
      cell: (m) => (
        <div className="min-w-[200px]">
          <div className="font-semibold">{m.name}</div>
          <div className="num break-all text-[11px] text-mute">{m.id}</div>
        </div>
      ),
    },
    { head: 'Cost per 1,000 messages', num: true, cell: (m) => (m.free ? <Pill tone="up">Free</Pill> : fmtCost(m.per1000)) },
    { head: 'In / out per million', num: true, cell: (m) => (m.free ? '-' : `$${m.inPerM} / $${m.outPerM}`) },
    { head: 'Context', num: true, cell: (m) => (m.context ? `${Math.round(m.context / 1000)}k` : '-') },
    {
      head: 'Notes',
      cell: (m) => (
        <div className="flex flex-wrap gap-1">
          {m.json && <Pill tone="mute">JSON</Pill>}
          {m.reasoning && <Pill tone="warn">Reasoning</Pill>}
        </div>
      ),
    },
    {
      head: 'Use',
      cell: (m) => {
        const s: Slot = { provider: 'openrouter', model: m.id }
        const isFirst = draft?.primary && key(draft.primary) === key(s)
        const isFallback = draft?.fallback && key(draft.fallback) === key(s)
        const t = tests[key(s)]
        return (
          <div className="flex min-w-[210px] flex-wrap items-center gap-1.5">
            <Button variant={isFirst ? 'primary' : 'ghost'} className="min-h-[32px] px-2.5 text-[11px]" onClick={() => choose('primary', s)}>
              {isFirst ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : null} First
            </Button>
            <Button variant={isFallback ? 'primary' : 'ghost'} className="min-h-[32px] px-2.5 text-[11px]" onClick={() => choose('fallback', s)}>
              {isFallback ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : null} Fallback
            </Button>
            <Button variant="ghost" className="min-h-[32px] px-2.5 text-[11px]" loading={t === 'running'} disabled={t === 'running'} onClick={() => void runTest(s)}>
              Test
            </Button>
            {t && t !== 'running' && <TestResult t={t} />}
          </div>
        )
      },
    },
  ]

  if (cfgQ.isError) return <Notice tone="error" title="Could not load the model settings">{errText(cfgQ.error)}</Notice>
  if (!state || !draft) return <Skeleton className="h-96" />

  const cat = catalog.data?.kind === 'catalog' ? catalog.data : null
  const presets = catalog.data?.kind === 'presets' ? catalog.data : null
  const keyMissing = info && !info.ready

  return (
    <div className="space-y-4">
      <Card
        title="Chat model"
        hint="Typed commands and plain trade requests are read by free built-in rules. Questions go to a model with live page and market data. The model suggests at most one command from the fixed grammar; the trader still reads it back, confirms and signs."
        actions={<Switch checked={draft.enabled} onChange={(on) => setEdit({ ...draft, enabled: on, primary: draft.primary ?? { provider: 'openrouter', model: cat?.suggested[0]?.model.id ?? '' } })} label="Chat model" compact />}
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <SlotCard title="First choice" slot={draft.primary} token={token} test={testOf(draft.primary) === 'running' ? undefined : (testOf(draft.primary) as ModelTestDto | undefined)} running={testOf(draft.primary) === 'running'} onTest={() => draft.primary && void runTest(draft.primary)} />
          <SlotCard title="Fallback (answers only if the first fails)" slot={draft.fallback} token={token} onRemove={() => setEdit({ ...draft, fallback: null })} test={testOf(draft.fallback) === 'running' ? undefined : (testOf(draft.fallback) as ModelTestDto | undefined)} running={testOf(draft.fallback) === 'running'} onTest={() => draft.fallback && void runTest(draft.fallback)} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={!dirty || save.isPending || (draft.enabled && !draft.primary?.model)} loading={save.isPending} onClick={() => save.mutate(draft)}>
            Save choice
          </Button>
          {dirty && (
            <>
              <span className="text-xs font-semibold text-warn">Unsaved changes</span>
              <button className="text-xs font-semibold underline underline-offset-2" onClick={() => setEdit(null)}>
                Discard
              </button>
            </>
          )}
          {save.isError && <span className="text-xs font-semibold text-down">{errText(save.error)}</span>}
          {save.isSuccess && !dirty && <span className="text-xs font-semibold text-up">Saved. It applies to the next chat message.</span>}
        </div>
      </Card>

      {provider === 'openrouter' && cat && cat.suggested.length > 0 && (
        <Card title="Suggested for the Agent" hint="Cheap, fast, not a reasoning model, at least 16k context, and listing JSON output where possible. Free ones are rate limited, so a paid fallback is a good pair.">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {cat.suggested.map((s) => {
              const slot: Slot = { provider: 'openrouter', model: s.model.id }
              const t = tests[key(slot)]
              const isFirst = draft.primary && key(draft.primary) === key(slot)
              const isFallback = draft.fallback && key(draft.fallback) === key(slot)
              return (
                <div key={s.model.id} className={clsx('flex flex-col rounded-2xl border p-3.5', isFirst || isFallback ? 'border-ink' : 'border-line')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-sm font-semibold">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" /> <span className="truncate">{s.model.name}</span>
                      </div>
                      <div className="num break-all text-[11px] text-mute">{s.model.id}</div>
                    </div>
                    <Pill tone={s.model.free ? 'up' : 'mute'}>{s.model.free ? 'Free' : fmtCost(s.model.per1000)}</Pill>
                  </div>
                  <ul className="mt-2 flex-1 space-y-0.5 text-xs text-mute">
                    {s.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <Button variant={isFirst ? 'primary' : 'ghost'} className="min-h-[34px] px-3 text-xs" onClick={() => choose('primary', slot)}>
                      {isFirst ? 'First choice' : 'Use first'}
                    </Button>
                    <Button variant={isFallback ? 'primary' : 'ghost'} className="min-h-[34px] px-3 text-xs" onClick={() => choose('fallback', slot)}>
                      {isFallback ? 'Fallback' : 'Use fallback'}
                    </Button>
                    <Button variant="ghost" className="min-h-[34px] px-3 text-xs" loading={t === 'running'} disabled={t === 'running'} onClick={() => void runTest(slot)}>
                      Test
                    </Button>
                  </div>
                  {t && t !== 'running' && <div className="mt-2"><TestResult t={t} /></div>}
                </div>
              )
            })}
          </div>
        </Card>
      )}

      <Card
        title="Browse models"
        hint={cat ? `${cat.total} of ${cat.totalAll} OpenRouter models match. Cost is what 1,000 Agent messages would cost at the listed price (about 1,200 tokens in and 150 out each).` : info?.note}
        actions={
          <Segmented
            value={provider}
            onChange={(p) => {
              setProvider(p)
              setPage(1)
            }}
            options={providers.map((p) => ({ id: p.id, label: p.label.split(' ')[0] }))}
          />
        }
      >
        {keyMissing && (
          <Notice tone="warn" title={`${info.label} has no key on this server`}>
            {info.keyless ? 'Set AGENT_LLM_URL in the backend environment.' : `Add ${info.keyEnv} under Platform, API keys (or in the backend .env) and the model can be used.`}{' '}
            <button className="font-semibold underline underline-offset-2" onClick={goKeys}>
              Open API keys
            </button>{' '}
            <a className="inline-flex items-center gap-1 underline underline-offset-2" href={info.signup} target="_blank" rel="noopener noreferrer">
              Get a key <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </Notice>
        )}

        {provider === 'openrouter' ? (
          <div className={clsx(keyMissing && 'mt-3')}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <SearchBox label="Search models" placeholder="Search by name or id" value={q} onChange={(v) => { setQ(v); setPage(1) }} />
              <Select label="Sort" value={sort} onChange={(v) => { setSort(v); setPage(1) }} options={[{ id: 'cost', label: 'Cheapest first' }, { id: 'context', label: 'Largest context' }, { id: 'name', label: 'Name' }]} />
              <Check label="Free only" checked={onlyFree} onChange={(v) => { setOnlyFree(v); setPage(1) }} />
              <Check label="Lists JSON output" checked={onlyJson} onChange={(v) => { setOnlyJson(v); setPage(1) }} />
              <Check label="Hide reasoning models" checked={noReasoning} onChange={(v) => { setNoReasoning(v); setPage(1) }} />
            </div>
            <PagedTable
              columns={modelColumns}
              rows={cat?.rows}
              page={cat?.page ?? page}
              pages={cat?.pages ?? 1}
              total={cat?.total ?? 0}
              onPage={setPage}
              loading={catalog.isLoading}
              busy={catalog.isFetching}
              error={catalog.isError ? errText(catalog.error) : null}
              empty="No model matches. Clear a filter, or type a model name below."
              rowKey={(m) => m.id}
            />
            {cat?.fetchedAt && <p className="mt-2 text-[11px] text-mute">Model list from OpenRouter, fetched {ago(cat.fetchedAt)}. Prices are per million tokens in US dollars.</p>}
            <ManualModel onUse={(model, as) => choose(as, { provider: 'openrouter', model })} />
          </div>
        ) : presets ? (
          <ul className="mt-3 divide-y divide-line/70 rounded-2xl border border-line">
            {presets.presets.map((m) => {
              const s: Slot = { provider, model: m.id }
              const t = tests[key(s)]
              return (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{m.name}</div>
                    <div className="text-[11px] text-mute">
                      <span className="num">{m.id}</span> · {m.cost}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button variant="ghost" className="min-h-[32px] px-2.5 text-[11px]" onClick={() => choose('primary', s)}>First</Button>
                    <Button variant="ghost" className="min-h-[32px] px-2.5 text-[11px]" onClick={() => choose('fallback', s)}>Fallback</Button>
                    <Button variant="ghost" className="min-h-[32px] px-2.5 text-[11px]" loading={t === 'running'} disabled={t === 'running'} onClick={() => void runTest(s)}>Test</Button>
                    {t && t !== 'running' && <TestResult t={t} />}
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <Skeleton className="mt-3 h-40" />
        )}
      </Card>

      <Card
        title="Keys on this server"
        hint="A model can only be used when its provider has a key (or an endpoint). Keys are set under Platform, API keys, and are never shown again."
        actions={<Button variant="ghost" className="min-h-[36px] px-3 text-xs" onClick={goKeys}>Manage keys</Button>}
      >
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {providers.map((p) => (
            <div key={p.id} className="rounded-2xl bg-raised px-3.5 py-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{p.label}</span>
                <Pill tone={p.ready ? 'up' : 'mute'}>{p.ready ? 'Ready' : p.keyless ? 'No URL' : 'No key'}</Pill>
              </div>
              <div className="num mt-1 text-mute">{p.keyEnv}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card
        title="Use and cost"
        hint="From the event log: calls, failures, speed and tokens per model. The cost is worked out from the tokens the provider reported and the listed OpenRouter price; it is blank where either is missing."
        actions={<Segmented value={hours} onChange={setHours} options={[{ id: 24, label: '24 hours' }, { id: 168, label: '7 days' }, { id: 720, label: '30 days' }]} />}
      >
        {stats.data ? (
          <>
            <StatGrid cols={4}>
              <Stat label="Chat calls" value={stats.data.byKind.chat?.total ?? 0} sub={`${stats.data.byKind.chat?.failed ?? 0} failed`} tone={(stats.data.byKind.chat?.failed ?? 0) > 0 ? 'warn' : undefined} />
              <Stat label="Average time" value={fmtMs(stats.data.byKind.chat?.avgMs)} sub="whole answer" />
              <Stat label="Tokens" value={fmtTokens(stats.data.models.reduce((n, m) => n + m.tokensIn + m.tokensOut, 0))} sub="in plus out" />
              <Stat label="Estimated cost" value={fmtCost(stats.data.models.some((m) => m.costUsd !== null) ? stats.data.models.reduce((n, m) => n + (m.costUsd ?? 0), 0) : null)} sub={`Daily call limit left: ${state.dailyBudgetLeft}`} />
            </StatGrid>
            <div className="mt-3">
              <PagedTable
                columns={[
                  { head: 'Model', cell: (m) => <span className="num break-all">{m.provider}/{m.model}</span> },
                  { head: 'Calls', num: true, cell: (m) => m.calls },
                  { head: 'Failed', num: true, cell: (m) => (m.failures ? <span className="text-down">{m.failures}</span> : 0) },
                  { head: 'Average time', num: true, cell: (m) => fmtMs(m.avgMs) },
                  { head: 'Tokens in', num: true, cell: (m) => fmtTokens(m.tokensIn) },
                  { head: 'Tokens out', num: true, cell: (m) => fmtTokens(m.tokensOut) },
                  { head: 'Est. cost', num: true, cell: (m) => fmtCost(m.costUsd) },
                ]}
                rows={stats.data.models}
                page={1}
                pages={1}
                total={stats.data.models.length}
                onPage={() => undefined}
                empty="No model calls in this period."
                rowKey={(m) => `${m.provider}/${m.model}`}
              />
            </div>
          </>
        ) : (
          <Skeleton className="h-32" />
        )}
      </Card>
    </div>
  )
}

/** For a model that is not in the list yet: type its id and choose where it goes. */
function ManualModel({ onUse }: { onUse: (model: string, as: 'primary' | 'fallback') => void }) {
  const [text, setText] = useState('')
  const valid = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,120}$/.test(text)
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
      <label className="block">
        <span className="sr-only">Model id</span>
        <input value={text} onChange={(e) => setText(e.target.value.trim())} placeholder="vendor/model-name" className="num min-h-[40px] w-72 max-w-full rounded-full border border-line bg-panel px-4 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]" />
      </label>
      <Button variant="ghost" className="min-h-[40px] px-3 text-xs" disabled={!valid} onClick={() => onUse(text, 'primary')}>Use as first</Button>
      <Button variant="ghost" className="min-h-[40px] px-3 text-xs" disabled={!valid} onClick={() => onUse(text, 'fallback')}>Use as fallback</Button>
      <span className="text-[11px] text-mute">Type an id exactly as OpenRouter lists it. Test it before saving.</span>
    </div>
  )
}
