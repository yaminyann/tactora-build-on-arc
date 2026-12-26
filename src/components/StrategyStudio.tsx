import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowDown, CheckCircle2, Copy, Loader2, Pause, Pencil, Play, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { clsx } from 'clsx'
import type { NetworkConfig } from '@/trading/networks'
import { Badge, Button } from './ui'
import {
  ACTION_LABEL,
  autoName,
  blankStrategy,
  compileStrategy,
  describeEntry,
  newStrategyId,
  normalizeDraft,
  previewStrategy,
  scheduleRuns,
  totalSpend,
  trimNum,
  validateStrategy,
  TEMPLATE_NAMES,
  type Entry,
  type FieldError,
  type Strategy,
  type StrategyAction,
  type StrategyStatus,
} from '@/trading/agent/strategy'
import { proposeStrategy, strategyLead, summarize, type NlContext } from '@/trading/agent/strategyNl'
import { blocksOf, checkStrategy, warningsOf, type Check } from '@/trading/agent/strategyChecks'
import { GROUPS, canActivate, canCancel, canEdit, canPause, canRemove, canResume, duplicate, progressOf, type StrategyStore } from '@/trading/agent/strategyStore'
import type { StrategyEnv } from '@/trading/agent/useStrategyEnv'
import type { useStrategyRunner } from '@/trading/agent/useStrategyRunner'
import type { Lang } from '@/trading/agent/lang'

type Runner = ReturnType<typeof useStrategyRunner>

// ---------------------------------------------------------------- templates

export interface Template {
  id: string
  name: string
  blurb: string
  build: (token: string, nl: { quote: string; slippagePct: number; expiryDays: number }) => Strategy
}

const make = (token: string, nl: { quote: string; slippagePct: number; expiryDays: number }, template: string, over: (s: Strategy) => void): Strategy => {
  const s = blankStrategy({ quote: nl.quote, token, slippagePct: nl.slippagePct, expiryDays: nl.expiryDays })
  s.name = TEMPLATE_NAMES[template]
  s.source = 'template'
  s.template = template
  over(s)
  s.summary = summarize(s)
  return normalizeDraft(s)
}

export const TEMPLATES: Template[] = [
  {
    id: 'dip-hunter',
    name: 'Dip Hunter',
    blurb: 'Buy after a 5% dip, then sell at +12% or cut at -4%.',
    build: (t, nl) =>
      make(t, nl, 'dip-hunter', (s) => {
        s.entryCondition = { type: 'pct_drop', pct: 5 }
        s.sizing = { unit: 'usdc', amount: 25, maxPerTrigger: null, maxTotalBudget: 25, buyAmount: null }
        s.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: 12, stopLossPct: 4 }
      }),
  },
  {
    id: 'smart-dca',
    name: 'Smart DCA',
    blurb: 'Buy a fixed amount every week for eight weeks.',
    build: (t, nl) =>
      make(t, nl, 'smart-dca', (s) => {
        s.action = 'dca'
        s.entryCondition = { type: 'schedule', every: 'weekly', days: 56, priceCeiling: null }
        s.sizing = { unit: 'usdc', amount: 10, maxPerTrigger: null, maxTotalBudget: 80, buyAmount: null }
      }),
  },
  {
    id: 'profit-lock',
    name: 'Breakout / Profit Lock',
    blurb: 'Protect half of your coins: sell at +15%, stop at -8%.',
    build: (t, nl) =>
      make(t, nl, 'profit-lock', (s) => {
        s.action = 'sell'
        s.pair = { tokenIn: t, tokenOut: nl.quote }
        s.sizing = { unit: 'percent', amount: 50, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }
        s.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: 15, stopLossPct: 8 }
      }),
  },
  {
    id: 'usdc-accumulator',
    name: 'USDC Accumulator',
    blurb: 'Sell 40% of your coins in four steps between +5% and +20%.',
    build: (t, nl) =>
      make(t, nl, 'usdc-accumulator', (s) => {
        s.action = 'sell'
        s.pair = { tokenIn: t, tokenOut: nl.quote }
        s.entryCondition = { type: 'ladder', fromPct: 5, toPct: 20, orders: 4 }
        s.sizing = { unit: 'percent', amount: 40, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }
      }),
  },
]

// ---------------------------------------------------------------- small pieces

const STATUS_TONE: Record<StrategyStatus, 'up' | 'warn' | 'mute' | 'down' | 'accent'> = { draft: 'mute', pending: 'warn', active: 'up', paused: 'warn', completed: 'accent', cancelled: 'down' }
const STATUS_LABEL: Record<StrategyStatus, string> = { draft: 'Draft', pending: 'Waiting for you', active: 'Active', paused: 'Paused', completed: 'Completed', cancelled: 'Cancelled' }

export const StatusBadge = ({ status }: { status: StrategyStatus }) => <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>

function Lines({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="divide-y divide-line/60 text-[13px]">
      {rows.map(([k, v], i) => (
        <div key={`${k}-${i}`} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="shrink-0 text-mute">{k}</dt>
          <dd className="num min-w-0 break-words text-right font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function CheckList({ checks, onFix }: { checks: Check[]; onFix?: (c: Check) => void }) {
  if (checks.length === 0) return null
  return (
    <ul className="space-y-1.5" aria-label="Checks before activation">
      {checks.map((c) => (
        <li key={c.code + c.message} className={clsx('flex items-start gap-2 rounded-xl px-3 py-2 text-xs', c.level === 'block' ? 'bg-pill-down text-down' : 'bg-[rgb(255_236_190)] text-[rgb(120_80_0)]')}>
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="font-semibold">{c.level === 'block' ? 'Fix first: ' : 'Note: '}</span>
            {c.message}
            {c.fix && onFix && (c.fix === 'permission' || c.fix === 'settings') && (
              <button onClick={() => onFix(c)} className="ml-1.5 font-semibold underline underline-offset-2">
                {c.fix === 'permission' ? 'Open permission' : 'Open Settings'}
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

const inputCls = 'num min-h-[40px] w-full min-w-0 rounded-xl border border-line bg-panel px-3 text-sm outline-none focus:border-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))] disabled:opacity-50'

function Labeled({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-mute">{label}</span>
      {children}
      {error ? <span className="mt-1 block text-[11px] font-medium text-down" role="alert">{error}</span> : hint ? <span className="mt-1 block text-[11px] text-mute">{hint}</span> : null}
    </label>
  )
}

function Block({ tag, title, children }: { tag: string; title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-raised/60 p-3.5" aria-label={title}>
      <div className="mb-2.5 flex items-center gap-2">
        <span className="rounded-full bg-accent px-2.5 py-1 text-[10px] font-bold tracking-wider text-accent-ink">{tag}</span>
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      {children}
    </section>
  )
}

const Connector = () => (
  <div className="grid place-items-center py-0.5 text-mute" aria-hidden="true">
    <ArrowDown className="h-4 w-4" />
  </div>
)

// ---------------------------------------------------------------- the card in the chat

export function StrategyCard({
  strategy,
  lang,
  phase,
  live,
  env,
  items,
  fees,
  slippagePct,
  busy,
  onActivate,
  onEdit,
  onShowActive,
  onPause,
  onCancel,
  onFix,
}: {
  strategy: Strategy
  lang: Lang
  phase: 'proposal' | 'created'
  /** The saved copy, when there is one: its status is the truth. */
  live: Strategy | undefined
  env: StrategyEnv
  items: Strategy[]
  fees: StrategyEnv['fees']
  slippagePct: number
  busy: boolean
  onActivate: () => void
  onEdit: () => void
  onShowActive: () => void
  onPause: () => void
  onCancel: () => void
  onFix: (c: Check) => void
}) {
  const s = live ?? strategy
  const [open, setOpen] = useState(phase === 'proposal')
  const preview = useMemo(() => previewStrategy(s, { fees, settingsSlippagePct: slippagePct }), [s, fees, slippagePct])
  const checks = useMemo(() => (phase === 'proposal' && (s.status === 'draft' || s.status === 'paused') ? checkStrategy(s, env.checkEnv(items)) : []), [s, env, items, phase])
  const blocks = blocksOf(checks)
  const orders = useMemo(() => {
    const r = compileStrategy(s, { prices: env.prices })
    return r.ok ? r.commands.map((c) => c.label) : []
  }, [s, env.prices])
  const progress = progressOf(s, env.chain)
  return (
    <div className="max-w-[min(100%,34rem)] rounded-2xl border border-line bg-panel p-4 shadow-card" data-strategy-card={s.id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="h-4 w-4 text-brand" aria-hidden="true" /> {phase === 'created' ? 'Strategy created' : 'Strategy proposal'}
          </div>
          <h4 className="mt-1 text-lg font-semibold leading-tight">{s.name}</h4>
        </div>
        <StatusBadge status={s.status} />
      </div>
      <p className="mt-2 text-sm text-mute">{phase === 'proposal' ? strategyLead(lang) : `"${s.name}" is ${STATUS_LABEL[s.status].toLowerCase()}. ${progress ? progress.label + '.' : ''}`}</p>
      <p className="mt-2 text-[13px] font-medium">{s.summary || summarize(s)}</p>
      {s.assumptions.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-mute">
          {s.assumptions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      <button onClick={() => setOpen(!open)} className="mt-2 text-xs font-semibold underline underline-offset-2" aria-expanded={open}>
        {open ? 'Hide the rules' : 'Show every rule'}
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <Lines rows={preview.lines} />
          {orders.length > 0 && (
            <div className="rounded-xl bg-raised px-3 py-2 text-xs">
              <div className="mb-1 font-semibold">What it will ask you to sign</div>
              <ul className="list-disc space-y-0.5 pl-4">
                {orders.map((o) => (
                  <li key={o}>{o}</li>
                ))}
              </ul>
            </div>
          )}
          <ul className="list-disc space-y-1 pl-4 text-xs text-mute">
            {preview.risks.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      {checks.length > 0 && (
        <div className="mt-3">
          <CheckList checks={checks} onFix={onFix} />
        </div>
      )}
      {s.lastError && s.status !== 'active' && <p className="mt-2 text-xs font-medium text-down">{s.lastError}</p>}
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Next steps">
        {(s.status === 'draft' || (s.status === 'paused' && s.pausedAs === 'orders')) && (
          <Button variant="primary" className="min-h-[40px] px-4" onClick={onActivate} loading={busy} disabled={busy || blocks.length > 0} title={blocks[0]?.message}>
            {s.status === 'paused' ? 'Activate again' : 'Activate'}
          </Button>
        )}
        {s.status === 'active' && (
          <>
            <Button className="min-h-[40px] px-4" onClick={onPause} disabled={busy}>
              Pause
            </Button>
            <Button variant="danger" className="min-h-[40px] px-4" onClick={onCancel} disabled={busy}>
              Cancel and refund
            </Button>
          </>
        )}
        {s.status === 'pending' && <span className="px-1 py-2 text-xs text-mute">Confirm the plan in the card above, in your wallet.</span>}
        {(s.status === 'draft' || s.status === 'paused') && (
          <Button className="min-h-[40px] px-4" onClick={onEdit}>
            Edit in builder
          </Button>
        )}
        {(s.status === 'active' || s.status === 'completed') && (
          <Button className="min-h-[40px] px-4" onClick={onShowActive}>
            View my strategies
          </Button>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- the studio

interface StudioProps {
  network: NetworkConfig
  env: StrategyEnv
  items: Strategy[]
  draft: Strategy | null
  setDraft: (s: Strategy | null) => void
  store: StrategyStore
  runner: Runner
  nl: NlContext
  toggle: ReactNode
  onFix: (c: Check) => void
  onShowChat: () => void
}

const parseNum = (raw: string): number => (raw.trim() === '' ? Number.NaN : Number(raw.replace(',', '.')))

const ENTRY_OPTIONS: Record<StrategyAction, { id: Entry['type']; label: string }[]> = {
  buy: [{ id: 'immediate', label: 'Now' }, { id: 'pct_drop', label: 'Price falls by %' }, { id: 'price_below', label: 'Price at or below' }, { id: 'ladder', label: 'Ladder below price' }],
  dca: [{ id: 'schedule', label: 'On a schedule' }],
  sell: [{ id: 'immediate', label: 'Now (with exits)' }, { id: 'pct_rise', label: 'Price rises by %' }, { id: 'price_above', label: 'Price at or above' }, { id: 'pct_drop', label: 'Price falls by % (stop)' }, { id: 'price_below', label: 'Price at or below (stop)' }, { id: 'ladder', label: 'Ladder above price' }],
  trim: [{ id: 'immediate', label: 'Now' }, { id: 'pct_rise', label: 'Price rises by %' }, { id: 'price_above', label: 'Price at or above' }, { id: 'pct_drop', label: 'Price falls by % (stop)' }, { id: 'ladder', label: 'Ladder above price' }],
  rebalance: [{ id: 'immediate', label: 'Now' }],
}

export function StrategyStudio({ network, env, items, draft, setDraft, store, runner, nl, toggle, onFix, onShowChat }: StudioProps) {
  const quote = network.quote.symbol
  const first = env.symbols.find((x) => x.toLowerCase() !== quote.toLowerCase()) ?? 'cirBTC'
  const [texts, setTexts] = useState<Record<string, string>>({})
  const [prompt, setPrompt] = useState('')
  const [promptMsg, setPromptMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null)
  const [mobileTab, setMobileTab] = useState<'build' | 'list'>('build')
  const [saved, setSaved] = useState(false)

  // A different strategy in the builder: its inputs show its own numbers again.
  const draftId = draft?.id
  const [shownId, setShownId] = useState(draftId)
  if (shownId !== draftId) {
    setShownId(draftId)
    setTexts({})
    setSaved(false)
  }

  const validation = useMemo(() => (draft ? validateStrategy({ ...draft, executionMode: undefined, name: draft.name || autoName(draft) }, { quote, tokens: env.symbols }) : null), [draft, quote, env.symbols])
  const errors: FieldError[] = validation && !validation.ok ? validation.errors : []
  const errOf = (field: string) => errors.find((e) => e.field === field)?.message
  const valid = validation?.ok ? validation.strategy : null
  const checks = useMemo(() => (valid ? checkStrategy(valid, env.checkEnv(items)) : []), [valid, env, items])
  const blocks = blocksOf(checks)
  const preview = useMemo(() => (valid ? previewStrategy(valid, { fees: env.fees, settingsSlippagePct: nl.slippagePct }) : null), [valid, env.fees, nl.slippagePct])
  const compiled = useMemo(() => (valid ? compileStrategy(valid, { prices: env.prices }) : null), [valid, env.prices])
  const isSaved = Boolean(draft && store.get(draft.id))

  // ----- editing helpers: every change goes through normalizeDraft and keeps an untouched budget in step with the size
  const patch = (fn: (s: Strategy) => Strategy) => {
    if (!draft) return
    const next = fn(draft)
    const prevTotal = totalSpend(draft)
    const total = totalSpend(next)
    if (next.sizing.maxTotalBudget !== null && next.sizing.maxTotalBudget === prevTotal && Number.isFinite(total) && total > 0) next.sizing = { ...next.sizing, maxTotalBudget: total }
    setSaved(false)
    setDraft(normalizeDraft(next))
  }
  const field = (path: string, value: number | null | undefined) => texts[path] ?? (value === null || value === undefined || !Number.isFinite(value) ? '' : String(value))
  const onNum = (path: string, apply: (s: Strategy, n: number) => Strategy, nullable = false) => (raw: string) => {
    setTexts((t) => ({ ...t, [path]: raw }))
    patch((s) => apply(s, nullable && raw.trim() === '' ? (null as unknown as number) : parseNum(raw)))
  }

  const token = draft ? (draft.action === 'buy' || draft.action === 'dca' ? draft.pair.tokenOut : draft.pair.tokenIn) : first
  const priceNow = env.prices[token]

  const setAction = (a: StrategyAction) =>
    patch((s) => {
      const t = s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn
      const other = env.symbols.find((x) => x.toLowerCase() !== t.toLowerCase() && x.toLowerCase() !== quote.toLowerCase()) ?? t
      const n: Strategy = { ...s, action: a }
      n.pair = a === 'buy' || a === 'dca' ? { tokenIn: quote, tokenOut: t } : a === 'rebalance' ? { tokenIn: t, tokenOut: other } : { tokenIn: t, tokenOut: quote }
      const spends = a === 'buy' || a === 'dca'
      if (spends) n.sizing = { unit: 'usdc', amount: s.sizing.unit === 'usdc' && Number.isFinite(s.sizing.amount) ? s.sizing.amount : 10, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }
      else n.sizing = { unit: 'percent', amount: s.sizing.unit === 'percent' && Number.isFinite(s.sizing.amount) ? s.sizing.amount : 50, maxPerTrigger: null, maxTotalBudget: a === 'rebalance' ? 10 : null, buyAmount: a === 'rebalance' ? 10 : null }
      if (a === 'dca') n.entryCondition = { type: 'schedule', every: 'weekly', days: 56, priceCeiling: null }
      else if (a === 'rebalance' || s.entryCondition.type === 'schedule') n.entryCondition = { type: 'immediate' }
      if (a === 'dca' || a === 'rebalance') n.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: null, stopLossPct: null }
      if (a === 'dca') n.sizing = { ...n.sizing, maxTotalBudget: n.sizing.amount * 8 }
      else if (a === 'buy') n.sizing = { ...n.sizing, maxTotalBudget: n.sizing.amount }
      return n
    })
  const setToken = (sym: string, which: 'main' | 'other' = 'main') =>
    patch((s) => {
      if (s.action === 'rebalance') return { ...s, pair: which === 'main' ? { ...s.pair, tokenIn: sym } : { ...s.pair, tokenOut: sym } }
      return { ...s, pair: s.action === 'buy' || s.action === 'dca' ? { tokenIn: quote, tokenOut: sym } : { tokenIn: sym, tokenOut: quote } }
    })
  const setEntryType = (type: Entry['type']) =>
    patch((s) => {
      const px = priceNow && Number.isFinite(priceNow) ? Number(priceNow.toPrecision(6)) : 1
      const e: Entry =
        type === 'immediate' ? { type } : type === 'pct_drop' ? { type, pct: 5 } : type === 'pct_rise' ? { type, pct: 10 } : type === 'price_below' ? { type, price: Number((px * (s.action === 'buy' ? 0.95 : 0.9)).toPrecision(6)) } : type === 'price_above' ? { type, price: Number((px * 1.1).toPrecision(6)) } : type === 'schedule' ? { type, every: 'weekly', days: 56, priceCeiling: null } : { type: 'ladder', fromPct: 2, toPct: 8, orders: 4 }
      const n: Strategy = { ...s, entryCondition: e }
      // a trigger that already is the exit leaves no room for separate exits
      if (type !== 'immediate' && (s.action === 'sell' || s.action === 'trim')) n.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: null, stopLossPct: null }
      if (type === 'ladder') n.exitAndRisk = { ...n.exitAndRisk, takeProfitPct: null, stopLossPct: null }
      return n
    })

  const start = (s: Strategy) => {
    setTexts({})
    setDraft(s)
    setMobileTab('build')
    setPromptMsg(null)
  }
  const fromTemplate = (t: Template) => start(t.build(first, { quote, slippagePct: nl.slippagePct, expiryDays: nl.expiryDays }))
  const blank = () => start(normalizeDraft({ ...blankStrategy({ quote, token: first, slippagePct: nl.slippagePct, expiryDays: nl.expiryDays }), name: '' }))

  const build = () => {
    const r = proposeStrategy(prompt, nl)
    if (r === null) return setPromptMsg({ tone: 'error', text: 'I could not read that as a strategy. Say what to buy or sell, when, and how much, for example: "Buy 20 USDC of ETH if it drops 5%, take profit at +12%, stop loss at -4%".' })
    if (r.kind === 'error') return setPromptMsg({ tone: 'error', text: r.message })
    // Typing a sentence while editing changes the strategy in the builder; it is the same strategy, with the same id.
    const keep = draft && (draft.status === 'draft' || draft.status === 'paused') ? { id: draft.id, status: draft.status } : null
    setTexts({})
    setSaved(false)
    setDraft(normalizeDraft({ ...r.strategy, ...(keep ?? {}), source: 'chat' }))
    setPromptMsg({ tone: 'ok', text: `Built "${r.strategy.name}". Check the rules on the left, change anything, then save or activate.` })
    setMobileTab('build')
  }

  const save = (): Strategy | null => {
    if (!valid) return null
    const known = store.get(draft!.id)
    // A saved copy's status is the truth (a confirmation may have ended since the builder opened).
    const s = { ...valid, name: valid.name || autoName(valid), summary: summarize(valid), status: known?.status ?? draft!.status, createdAt: draft!.createdAt, owner: known?.owner ?? null, linked: known?.linked ?? valid.linked, txHashes: known?.txHashes ?? [] }
    store.upsert(s)
    setSaved(true)
    return s
  }
  const activate = async () => {
    if (runner.busy.has(draft?.id ?? '')) return
    const s = save()
    if (!s) return
    await runner.activate(s.id)
    if (store.get(s.id)?.status === 'pending') {
      setDraft(null)
      onShowChat()
    }
  }

  const total = valid ? totalSpend(valid) : 0

  return (
    <section className="glass flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[28px]" aria-label="Strategy Builder">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/50 px-4 py-3 dark:border-white/10 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-panel shadow-card">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold leading-tight sm:text-2xl">Strategy Studio</h1>
            <p className="truncate text-xs text-mute">Build a rule, review every number, then approve it in your wallet.</p>
          </div>
        </div>
      </header>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/50 px-4 py-2 dark:border-white/10 sm:px-5">{toggle}</div>

      {/* Phones: one column at a time. */}
      <div className="flex shrink-0 gap-1 border-b border-white/50 px-3 py-2 dark:border-white/10 lg:hidden" role="tablist" aria-label="Studio sections">
        {(['build', 'list'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={mobileTab === t} onClick={() => setMobileTab(t)} className={clsx('min-h-[36px] flex-1 rounded-full text-xs font-semibold', mobileTab === t ? 'bg-accent text-accent-ink' : 'bg-raised text-mute')}>
            {t === 'build' ? 'Builder' : `My strategies (${items.length})`}
          </button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-3 thin-scroll sm:p-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:overflow-hidden">
        {/* ---------------- builder ---------------- */}
        <div className={clsx('thin-scroll min-h-0 space-y-3 lg:overflow-y-auto lg:pr-1', mobileTab !== 'build' && 'hidden lg:block')}>
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Start from a template</h2>
              <Button className="min-h-[34px] px-3 text-xs" onClick={blank}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Blank rule
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2" role="list" aria-label="Templates">
              {TEMPLATES.map((t) => (
                <button key={t.id} role="listitem" onClick={() => fromTemplate(t)} data-template={t.id} className="press rounded-xl border border-line bg-raised p-3 text-left hover:border-control">
                  <span className="block text-sm font-semibold">{t.name}</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-mute">{t.blurb}</span>
                </button>
              ))}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              build()
            }}
            className="rounded-2xl border border-line bg-panel p-3"
          >
            <label htmlFor="strategy-prompt" className="mb-1.5 block text-sm font-semibold">
              Or describe it in your own words
            </label>
            <div className="flex gap-2">
              <input id="strategy-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="English, Bangla, Banglish or Hindi" autoComplete="off" className={inputCls} />
              <Button type="submit" variant="primary" className="min-h-[40px] shrink-0 px-4" disabled={!prompt.trim()}>
                {draft ? 'Apply' : 'Build'}
              </Button>
            </div>
            {promptMsg && (
              <p className={clsx('mt-1.5 text-xs font-medium', promptMsg.tone === 'error' ? 'text-down' : 'text-up')} role={promptMsg.tone === 'error' ? 'alert' : 'status'}>
                {promptMsg.text}
              </p>
            )}
          </form>

          {!draft && (
            <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">Pick a template, start a blank rule or describe a strategy above. Nothing is saved or sent until you choose to.</p>
          )}

          {draft && (
            <>
              <div className="rounded-2xl bg-panel px-3.5 py-2.5 text-[13px]" aria-live="polite">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-mute">In words</span>
                <p className="mt-0.5 font-medium">{valid ? summarize(valid) : 'Fix the highlighted fields to read it back.'}</p>
              </div>

              <Labeled label="Name" error={errOf('name')}>
                <input name="name" aria-label="Strategy name" value={draft.name} onChange={(e) => patch((s) => ({ ...s, name: e.target.value.slice(0, 60) }))} placeholder={autoName(draft)} className={inputCls} />
              </Labeled>

              <Block tag="WHEN" title="Trigger">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <Labeled label="Condition">
                    <select aria-label="Trigger" name="entry.type" value={draft.entryCondition.type} onChange={(e) => setEntryType(e.target.value as Entry['type'])} className={inputCls}>
                      {ENTRY_OPTIONS[draft.action].map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </Labeled>
                  <EntryFields s={draft} field={field} onNum={onNum} errOf={errOf} patch={patch} priceNow={priceNow} token={token} />
                </div>
                {priceNow !== undefined && <p className="mt-1.5 text-[11px] text-mute">{token} oracle price now: {trimNum(priceNow, 6)} {quote}. Percentages are measured from the price when you activate.</p>}
              </Block>
              <Connector />
              <Block tag="THEN" title="Action">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <Labeled label="Action" error={errOf('action')}>
                    <select aria-label="Action" name="action" value={draft.action} onChange={(e) => setAction(e.target.value as StrategyAction)} className={inputCls}>
                      {(['buy', 'dca', 'sell', 'trim', 'rebalance'] as StrategyAction[]).map((a) => (
                        <option key={a} value={a}>
                          {ACTION_LABEL[a]}
                        </option>
                      ))}
                    </select>
                  </Labeled>
                  <Labeled label={draft.action === 'rebalance' ? 'Sell this token' : 'Token'} error={errOf('pair') ?? errOf('pair.tokenIn') ?? errOf('pair.tokenOut')}>
                    <select aria-label="Token" name="token" value={token} onChange={(e) => setToken(e.target.value)} className={inputCls}>
                      {env.symbols.filter((x) => x.toLowerCase() !== quote.toLowerCase()).map((x) => (
                        <option key={x} value={x}>
                          {x}
                        </option>
                      ))}
                    </select>
                  </Labeled>
                  {draft.action === 'rebalance' && (
                    <Labeled label="Buy this token">
                      <select aria-label="Token to buy" name="token2" value={draft.pair.tokenOut} onChange={(e) => setToken(e.target.value, 'other')} className={inputCls}>
                        {env.symbols.filter((x) => x.toLowerCase() !== quote.toLowerCase()).map((x) => (
                          <option key={x} value={x}>
                            {x}
                          </option>
                        ))}
                      </select>
                    </Labeled>
                  )}
                  <Labeled label={draft.sizing.unit === 'usdc' ? (draft.action === 'dca' ? `${quote} per buy` : `${quote} to spend`) : draft.sizing.unit === 'percent' ? '% of your holding' : `${token} amount`} error={errOf('sizing.amount') ?? errOf('sizing.unit')}>
                    <input aria-label="Amount" name="sizing.amount" inputMode="decimal" value={field('sizing.amount', draft.sizing.amount)} onChange={(e) => onNum('sizing.amount', (s, n) => ({ ...s, sizing: { ...s.sizing, amount: n } }))(e.target.value)} className={inputCls} />
                  </Labeled>
                  {draft.action === 'sell' && (
                    <Labeled label="Size is in">
                      <select aria-label="Size unit" name="sizing.unit" value={draft.sizing.unit} onChange={(e) => patch((s) => ({ ...s, sizing: { ...s.sizing, unit: e.target.value as 'percent' | 'token' } }))} className={inputCls}>
                        <option value="percent">% of holding</option>
                        <option value="token">{token}</option>
                      </select>
                    </Labeled>
                  )}
                  {draft.action === 'rebalance' && (
                    <Labeled label={`${quote} to buy with the proceeds`} error={errOf('sizing.buyAmount')}>
                      <input aria-label="Buy amount" name="sizing.buyAmount" inputMode="decimal" value={field('sizing.buyAmount', draft.sizing.buyAmount)} onChange={(e) => onNum('sizing.buyAmount', (s, n) => ({ ...s, sizing: { ...s.sizing, buyAmount: n } }))(e.target.value)} className={inputCls} />
                    </Labeled>
                  )}
                  {((draft.action === 'buy' && draft.entryCondition.type !== 'ladder') || ((draft.action === 'sell' || draft.action === 'trim') && draft.entryCondition.type === 'immediate')) && (
                    <>
                      <Labeled label={draft.action === 'buy' ? 'Take-profit (%)' : 'Take-profit (%) from now'} error={errOf('exitAndRisk.takeProfitPct') ?? (errOf('exitAndRisk') && draft.exitAndRisk.takeProfitPct !== null ? errOf('exitAndRisk') : undefined)}>
                        <input aria-label="Take-profit percent" name="exitAndRisk.takeProfitPct" inputMode="decimal" placeholder="none" value={field('exitAndRisk.takeProfitPct', draft.exitAndRisk.takeProfitPct)} onChange={(e) => onNum('exitAndRisk.takeProfitPct', (s, n) => ({ ...s, exitAndRisk: { ...s.exitAndRisk, takeProfitPct: n } }), true)(e.target.value)} className={inputCls} />
                      </Labeled>
                      <Labeled label={draft.action === 'buy' ? 'Stop-loss (%)' : 'Stop-loss (%) from now'} error={errOf('exitAndRisk.stopLossPct') ?? (errOf('exitAndRisk') && draft.exitAndRisk.stopLossPct !== null ? errOf('exitAndRisk') : undefined)}>
                        <input aria-label="Stop-loss percent" name="exitAndRisk.stopLossPct" inputMode="decimal" placeholder="none" value={field('exitAndRisk.stopLossPct', draft.exitAndRisk.stopLossPct)} onChange={(e) => onNum('exitAndRisk.stopLossPct', (s, n) => ({ ...s, exitAndRisk: { ...s.exitAndRisk, stopLossPct: n } }), true)(e.target.value)} className={inputCls} />
                      </Labeled>
                    </>
                  )}
                </div>
                {errOf('exitAndRisk') && draft.exitAndRisk.takeProfitPct === null && draft.exitAndRisk.stopLossPct === null && <p className="mt-1.5 text-[11px] font-medium text-down" role="alert">{errOf('exitAndRisk')}</p>}
                {errOf('entryCondition') && <p className="mt-1.5 text-[11px] font-medium text-down" role="alert">{errOf('entryCondition')}</p>}
              </Block>
              <Connector />
              <Block tag="GUARDRAILS" title="Limits that always apply">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {(draft.action === 'buy' || draft.action === 'dca' || draft.action === 'rebalance') && (
                    <>
                      <Labeled label={`Max per execution (${quote})`} error={errOf('sizing.maxPerTrigger')} hint="Empty: the size above">
                        <input aria-label="Max per execution" name="sizing.maxPerTrigger" inputMode="decimal" placeholder="the size" value={field('sizing.maxPerTrigger', draft.sizing.maxPerTrigger)} onChange={(e) => onNum('sizing.maxPerTrigger', (s, n) => ({ ...s, sizing: { ...s.sizing, maxPerTrigger: n } }), true)(e.target.value)} className={inputCls} />
                      </Labeled>
                      <Labeled label={`Max total budget (${quote})`} error={errOf('sizing.maxTotalBudget')} hint={total > 0 ? `This strategy can spend up to ${trimNum(total, 2)}` : undefined}>
                        <input aria-label="Max total budget" name="sizing.maxTotalBudget" inputMode="decimal" value={field('sizing.maxTotalBudget', draft.sizing.maxTotalBudget)} onChange={(e) => onNum('sizing.maxTotalBudget', (s, n) => ({ ...s, sizing: { ...s.sizing, maxTotalBudget: n } }), true)(e.target.value)} className={inputCls} />
                      </Labeled>
                    </>
                  )}
                  <Labeled label="Max slippage (%)" error={errOf('exitAndRisk.maxSlippagePct')}>
                    <input aria-label="Max slippage" name="exitAndRisk.maxSlippagePct" inputMode="decimal" value={field('exitAndRisk.maxSlippagePct', draft.exitAndRisk.maxSlippagePct)} onChange={(e) => onNum('exitAndRisk.maxSlippagePct', (s, n) => ({ ...s, exitAndRisk: { ...s.exitAndRisk, maxSlippagePct: n } }))(e.target.value)} className={inputCls} />
                  </Labeled>
                  <Labeled label="Expiry (days)" error={errOf('exitAndRisk.expiryDays')} hint="Orders use your Settings expiry">
                    <input aria-label="Expiry days" name="exitAndRisk.expiryDays" inputMode="numeric" placeholder="none" value={field('exitAndRisk.expiryDays', draft.exitAndRisk.expiryDays)} onChange={(e) => onNum('exitAndRisk.expiryDays', (s, n) => ({ ...s, exitAndRisk: { ...s.exitAndRisk, expiryDays: n } }), true)(e.target.value)} className={inputCls} />
                  </Labeled>
                  {draft.entryCondition.type === 'schedule' && (
                    <Labeled label="Cooldown between buys (minutes)" error={errOf('guardrails.cooldownMinutes')}>
                      <input aria-label="Cooldown minutes" name="guardrails.cooldownMinutes" inputMode="numeric" placeholder="none" value={field('guardrails.cooldownMinutes', draft.guardrails.cooldownMinutes)} onChange={(e) => onNum('guardrails.cooldownMinutes', (s, n) => ({ ...s, guardrails: { cooldownMinutes: n } }), true)(e.target.value)} className={inputCls} />
                    </Labeled>
                  )}
                </div>
                {errOf('executionMode') && <p className="mt-1.5 text-[11px] font-medium text-down" role="alert">{errOf('executionMode')}</p>}
              </Block>

              {/* ---------------- preview ---------------- */}
              <section className="rounded-2xl border border-line bg-panel p-3.5" aria-label="Strategy preview" data-preview>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Preview before activation</h3>
                  {draft.status !== 'draft' && <StatusBadge status={draft.status} />}
                </div>
                {errors.length > 0 && (
                  <ul className="mb-2 space-y-1" aria-label="Problems">
                    {errors.slice(0, 5).map((e, i) => (
                      <li key={e.field + i} className="rounded-lg bg-pill-down px-2.5 py-1.5 text-xs font-medium text-down">
                        {e.message}
                      </li>
                    ))}
                  </ul>
                )}
                {preview && (
                  <>
                    <Lines rows={preview.lines} />
                    {compiled && (
                      <div className="mt-2 rounded-xl bg-raised px-3 py-2 text-xs">
                        <div className="mb-1 font-semibold">What it will ask you to sign</div>
                        {compiled.ok ? (
                          <ul className="list-disc space-y-0.5 pl-4">
                            {compiled.commands.map((c) => (
                              <li key={c.command}>{c.label}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-down">{compiled.error}</p>
                        )}
                      </div>
                    )}
                    <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-mute">
                      {preview.risks.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </>
                )}
                {valid && checks.length > 0 && (
                  <div className="mt-3">
                    <CheckList checks={checks} onFix={onFix} />
                  </div>
                )}
                {warningsOf(checks).length === 0 && valid && blocks.length === 0 && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-up">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> Every check passed.
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button className="min-h-[44px] px-5" onClick={() => save()} disabled={!valid || !(draft.status === 'draft' || draft.status === 'paused')} data-action="save">
                    {isSaved ? 'Save changes' : 'Save draft'}
                  </Button>
                  <Button
                    variant="primary"
                    className="min-h-[44px] px-5"
                    onClick={() => void activate()}
                    loading={runner.busy.has(draft.id)}
                    disabled={!valid || blocks.length > 0 || runner.busy.has(draft.id) || !canActivate(draft)}
                    title={blocks[0]?.message}
                    data-action="activate"
                  >
                    Activate
                  </Button>
                  <Button className="min-h-[44px] px-4" onClick={() => setDraft(null)}>
                    Close
                  </Button>
                  {saved && <span className="text-xs font-medium text-up" role="status">Saved. It is in your list.</span>}
                </div>
                {valid && blocks.length > 0 && <p className="mt-1.5 text-xs text-mute">Activate is off until the fixes above are done.</p>}
              </section>
            </>
          )}
        </div>

        {/* ---------------- active strategies ---------------- */}
        <ActiveList items={items} env={env} runner={runner} store={store} className={clsx(mobileTab !== 'list' && 'hidden lg:flex')} onEdit={(s) => start(s)} onShowChat={onShowChat} />
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- trigger fields

function EntryFields({
  s,
  field,
  onNum,
  errOf,
  patch,
  priceNow,
  token,
}: {
  s: Strategy
  field: (path: string, v: number | null | undefined) => string
  onNum: (path: string, apply: (s: Strategy, n: number) => Strategy, nullable?: boolean) => (raw: string) => void
  errOf: (f: string) => string | undefined
  patch: (fn: (s: Strategy) => Strategy) => void
  priceNow: number | undefined
  token: string
}) {
  const e = s.entryCondition
  const set = (path: string, fn: (e: Entry, n: number) => Entry, nullable = false) => onNum(`entry.${path}`, (st, n) => ({ ...st, entryCondition: fn(st.entryCondition, n) }), nullable)
  if (e.type === 'immediate') return <p className="self-end pb-2 text-xs text-mute">Runs as soon as you confirm.</p>
  if (e.type === 'pct_drop' || e.type === 'pct_rise')
    return (
      <Labeled label={e.type === 'pct_drop' ? 'Falls by (%)' : 'Rises by (%)'} error={errOf('entryCondition.pct')}>
        <input aria-label="Percent move" name="entry.pct" inputMode="decimal" value={field('entry.pct', e.pct)} onChange={(ev) => set('pct', (en, n) => ({ ...(en as Extract<Entry, { pct: number }>), pct: n }))(ev.target.value)} className={inputCls} />
      </Labeled>
    )
  if (e.type === 'price_below' || e.type === 'price_above')
    return (
      <Labeled label={e.type === 'price_below' ? `${token} at or below` : `${token} at or above`} error={errOf('entryCondition.price')} hint={priceNow !== undefined ? `Now ${trimNum(priceNow, 6)}` : undefined}>
        <input aria-label="Price level" name="entry.price" inputMode="decimal" value={field('entry.price', e.price)} onChange={(ev) => set('price', (en, n) => ({ ...(en as Extract<Entry, { price: number }>), price: n }))(ev.target.value)} className={inputCls} />
      </Labeled>
    )
  if (e.type === 'schedule')
    return (
      <>
        <Labeled label="How often">
          <select aria-label="Frequency" name="entry.every" value={e.every} onChange={(ev) => patch((st) => ({ ...st, entryCondition: { ...(st.entryCondition as Extract<Entry, { type: 'schedule' }>), every: ev.target.value as 'hourly' | 'daily' | 'weekly' | 'monthly' } }))} className={inputCls}>
            <option value="hourly">Every hour</option>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="monthly">Every month</option>
          </select>
        </Labeled>
        <Labeled label="For how many days" error={errOf('entryCondition.days')} hint={Number.isFinite(e.days) ? `${scheduleRuns(e.every, e.days)} buys` : undefined}>
          <input aria-label="Days" name="entry.days" inputMode="numeric" value={field('entry.days', e.days)} onChange={(ev) => set('days', (en, n) => ({ ...(en as Extract<Entry, { type: 'schedule' }>), days: n }))(ev.target.value)} className={inputCls} />
        </Labeled>
        <Labeled label={`Buy only while ${token} is at or below`} error={errOf('entryCondition.priceCeiling')} hint="Empty: no price ceiling">
          <input aria-label="Price ceiling" name="entry.priceCeiling" inputMode="decimal" placeholder="no ceiling" value={field('entry.priceCeiling', e.priceCeiling)} onChange={(ev) => set('priceCeiling', (en, n) => ({ ...(en as Extract<Entry, { type: 'schedule' }>), priceCeiling: n }), true)(ev.target.value)} className={inputCls} />
        </Labeled>
      </>
    )
  return (
    <>
      <Labeled label="From (% from price)" error={errOf('entryCondition.fromPct')}>
        <input aria-label="Ladder from" name="entry.fromPct" inputMode="decimal" value={field('entry.fromPct', e.fromPct)} onChange={(ev) => set('fromPct', (en, n) => ({ ...(en as Extract<Entry, { type: 'ladder' }>), fromPct: n }))(ev.target.value)} className={inputCls} />
      </Labeled>
      <Labeled label="To (% from price)" error={errOf('entryCondition.toPct')}>
        <input aria-label="Ladder to" name="entry.toPct" inputMode="decimal" value={field('entry.toPct', e.toPct)} onChange={(ev) => set('toPct', (en, n) => ({ ...(en as Extract<Entry, { type: 'ladder' }>), toPct: n }))(ev.target.value)} className={inputCls} />
      </Labeled>
      <Labeled label="Orders" error={errOf('entryCondition.orders')}>
        <input aria-label="Ladder orders" name="entry.orders" inputMode="numeric" value={field('entry.orders', e.orders)} onChange={(ev) => set('orders', (en, n) => ({ ...(en as Extract<Entry, { type: 'ladder' }>), orders: n }))(ev.target.value)} className={inputCls} />
      </Labeled>
    </>
  )
}

// ---------------------------------------------------------------- the list

function ActiveList({ items, env, runner, store, className, onEdit, onShowChat }: { items: Strategy[]; env: StrategyEnv; runner: Runner; store: StrategyStore; className?: string; onEdit: (s: Strategy) => void; onShowChat: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  return (
    <aside className={clsx('thin-scroll flex min-h-0 flex-col gap-3 lg:overflow-y-auto lg:pr-1', className)} aria-label="Active strategies" data-strategy-list>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Active strategies</h2>
        <Badge tone="mute">{items.length} saved</Badge>
      </div>
      {items.length === 0 && <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">No strategies yet. Build one on the left. It shows up here, grouped by status, with its progress and its controls.</p>}
      {GROUPS.map((g) => {
        const rows = items.filter((s) => g.statuses.includes(s.status))
        if (rows.length === 0) return null
        return (
          <section key={g.id} aria-label={g.label} data-group={g.id}>
            <h3 className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-mute">
              {g.label} <span className="num rounded-full bg-raised px-1.5 py-0.5 text-[10px]">{rows.length}</span>
            </h3>
            <ul className="space-y-2">
              {rows.map((s) => {
                const busy = runner.busy.has(s.id)
                const p = progressOf(s, env.chain)
                const total = totalSpend(s)
                return (
                  <li key={s.id} className="rounded-2xl border border-line bg-panel p-3.5" data-strategy={s.id} data-status={s.status}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold">{s.name}</div>
                        <div className="text-[11px] text-mute">{ACTION_LABEL[s.action]} {s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn}</div>
                      </div>
                      <StatusBadge status={s.status} />
                    </div>
                    <p className="mt-1.5 text-xs">{describeEntry(s)}</p>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                      <dt className="text-mute">Size</dt>
                      <dd className="num text-right font-medium">{s.sizing.unit === 'usdc' ? `${trimNum(s.sizing.amount, 2)} USDC` : s.sizing.unit === 'percent' ? `${trimNum(s.sizing.amount, 2)}%` : trimNum(s.sizing.amount, 6)}</dd>
                      <dt className="text-mute">Budget</dt>
                      <dd className="num text-right font-medium">{s.sizing.maxTotalBudget !== null ? `${trimNum(s.sizing.maxTotalBudget, 2)} USDC` : total > 0 ? `${trimNum(total, 2)} USDC` : 'Sells holdings'}</dd>
                      <dt className="text-mute">Executions</dt>
                      <dd className="num text-right font-medium">{p ? p.label : 'Not started'}</dd>
                      {(s.linked.orders.length > 0 || s.linked.dcas.length > 0) && (
                        <>
                          <dt className="text-mute">On chain</dt>
                          <dd className="num text-right font-medium">{[...s.linked.orders.map((i) => `order #${i}`), ...s.linked.dcas.map((i) => `DCA #${i}`)].join(', ')}</dd>
                        </>
                      )}
                    </dl>
                    {p && p.total > 1 && (
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label={p.label}>
                        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} />
                      </div>
                    )}
                    {s.status === 'paused' && s.pausedAs === 'orders' && <p className="mt-2 text-[11px] text-mute">Its orders were cancelled and the funds returned. The rules are saved: Activate again to place them for you to review.</p>}
                    {s.lastError && s.status !== 'active' && <p className="mt-2 text-[11px] font-medium text-down" role="alert">{s.lastError}</p>}
                    <div className="mt-2.5 flex flex-wrap gap-1.5" role="group" aria-label={`Controls for ${s.name}`}>
                      {canEdit(s) && (
                        <Btn onClick={() => onEdit(s)} label="Edit" icon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />} disabled={busy} />
                      )}
                      {s.status === 'draft' && <Btn primary onClick={() => void runner.activate(s.id).then(() => store.get(s.id)?.status === 'pending' && onShowChat())} label="Activate" icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />} busy={busy} disabled={busy} />}
                      {canPause(s) && <Btn onClick={() => void runner.stop(s.id, 'pause').then(() => store.get(s.id) && onShowChat())} label="Pause" icon={<Pause className="h-3.5 w-3.5" aria-hidden="true" />} busy={busy} disabled={busy} />}
                      {canResume(s) && <Btn primary onClick={() => void runner.resume(s.id).then(() => onShowChat())} label={s.pausedAs === 'dca' ? 'Resume' : 'Activate again'} icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />} busy={busy} disabled={busy} />}
                      {s.status === 'active' && <Btn onClick={() => onEdit(duplicate(s))} label="Edit a copy" icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />} disabled={busy} />}
                      {canCancel(s) && s.status !== 'draft' && (
                        <Btn danger onClick={() => void runner.stop(s.id, 'cancel').then(() => onShowChat())} label={s.status === 'pending' ? 'Cancel' : 'Cancel and refund'} icon={<X className="h-3.5 w-3.5" aria-hidden="true" />} busy={busy} disabled={busy} />
                      )}
                      {(s.status === 'completed' || s.status === 'cancelled') && <Btn onClick={() => onEdit(duplicate(s))} label="Duplicate" icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />} />}
                      {canRemove(s) &&
                        (confirmDelete === s.id ? (
                          <Btn danger onClick={() => { store.remove(s.id); setConfirmDelete(null) }} label="Delete for good" icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />} />
                        ) : (
                          <Btn onClick={() => setConfirmDelete(s.id)} label="Delete" icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />} />
                        ))}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </aside>
  )
}

function Btn({ onClick, label, icon, primary, danger, busy, disabled }: { onClick: () => void; label: string; icon?: ReactNode; primary?: boolean; danger?: boolean; busy?: boolean; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy || undefined}
      className={clsx('press inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40', primary ? 'bg-accent text-accent-ink' : danger ? 'bg-raised text-down' : 'bg-raised hover:bg-line/60')}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : icon}
      {label}
    </button>
  )
}

export { newStrategyId }
