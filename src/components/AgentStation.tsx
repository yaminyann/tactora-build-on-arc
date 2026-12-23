import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, ChevronRight, ExternalLink, Loader2, Mic, Pencil, RotateCcw, ShieldCheck, SlidersHorizontal, Square, TerminalSquare, Volume2, VolumeX, X } from 'lucide-react'
import { formatUnits } from 'viem'
import { clsx } from 'clsx'
import { buildTxExplorerUrl } from '@/onchain-facts'
import type { NetworkConfig } from '@/trading/networks'
import { useTokenList } from '@/trading/tokens'
import { useBackendHealth, useNowSeconds } from '@/trading/hooks'
import { useAccountSummary } from '@/trading/account'
import { DcaStatus, OrderType, Side, Status } from '@/trading/types'
import { useSettings } from '@/trading/settings'
import { navigate, pagePath } from '@/lib/route'
import { parseOnchainError } from '@/trading/tx'
import { isReadOnly, parseCommand, type Intent } from '@/trading/agent/parser'
import { describeIntent } from '@/trading/agent/summary'
import { takeAgentPrefill } from '@/trading/agent/prefill'
import { canonicalizeIntent, didYouMean, interpretChat, mergeFollowUp, refineStrict, startsWithCommandWord, type ChatContext, type Suggestion } from '@/trading/agent/chat'
import { askAgentModelStream } from '@/trading/agent/llm'
import { buildAccountSnapshot, useShareAccount } from '@/trading/agent/shareAccount'
import { useAgentEngine, type Plan } from '@/trading/agent/engine'
import { detectLanguage, readLookup, tr, type Lang } from '@/trading/agent/lang'
import { applyFormat, executionSteps, extractFormat, walletPrompt, type FormattableAnswer, type OutputFormat } from '@/trading/agent/formats'
import { readMarketLookup } from '@/trading/agent/marketIntent'
import { useMainnetBoard } from '@/trading/markets'
import { afterFor, chipsAfter, type After } from '@/trading/agent/chips'
import { pct } from '@/trading/agent/fees'
import type { Chip, Msg, TableData } from '@/trading/agent/messages'
import { useChat } from '@/trading/agent/chatStore'
import { exitCommand, forgetExit, loadExits } from '@/trading/agent/pendingExits'
import { toInputString } from '@/trading/math'
import { useBridgeDrawer } from './BridgeDrawer'
import { clock, speak, speechSupported, transcribeClip, useRecorder, useVoiceMute, voiceLanguageHint, type RecorderError } from '@/trading/agent/voice'
import {
  addSpent,
  DEFAULT_AGENT,
  DURATIONS,
  gateCommand,
  isGrantActive,
  loadSpentToday,
  SCOPE_LABEL,
  type AgentMode,
  type AgentPermission,
  type AgentScope,
} from '@/trading/agent-permission'
import { looksLikeStrategy, proposeStrategy, type NlContext, type Proposal } from '@/trading/agent/strategyNl'
import { validateStrategy, type Strategy } from '@/trading/agent/strategy'
import { canEdit, duplicate, useStrategies } from '@/trading/agent/strategyStore'
import { useStrategyEnv } from '@/trading/agent/useStrategyEnv'
import { useStrategyRunner } from '@/trading/agent/useStrategyRunner'
import type { Check } from '@/trading/agent/strategyChecks'
import { StrategyCard, StrategyStudio } from './StrategyStudio'
import { StrategyHistory } from './StrategyHistory'
import { safeText } from '@/lib/safeText'
import { ErrorBoundary } from './ErrorBoundary'
import { Badge, Button, Field, Modal, Segmented, Switch } from './ui'
import { Markdown, MarkdownTable } from './Markdown'
import { Pager } from './Pager'
import { ReportView } from './charts'
import type { ReportData } from '@/trading/report'

const YES = /^(y|yes|yep|yeah|confirm|confirmed|ok|okay|do it|go|go ahead|haan|ha|hya|hyan|haa|theek hai|हाँ|हां|जी|ठीक है|হ্যাঁ|হ্যা|হাঁ|ঠিক আছে)$/i
const NO = /^(n|no|nope|cancel|stop|abort|na|nah|nahin|nahi|না|नहीं|नही|रद्द)$/i
const STALE_MS = 60_000

type ConfirmMsg = Extract<Msg, { kind: 'confirm' }>

/** One-time permission form. It never touches keys: the wallet still signs every transaction. */
function GrantForm({ initial, onGrant }: { initial: AgentPermission; onGrant: (p: AgentPermission) => void }) {
  const [duration, setDuration] = useState<(typeof DURATIONS)[number]['id']>('24h')
  const [mode, setMode] = useState<AgentMode>(initial.mode)
  const [maxCmd, setMaxCmd] = useState(String(initial.maxPerCommand))
  const [daily, setDaily] = useState(String(initial.dailyLimit))
  const [scopes, setScopes] = useState(initial.scopes)
  const maxN = Number(maxCmd)
  const dayN = Number(daily)
  const valid = Number.isFinite(maxN) && maxN > 0 && Number.isFinite(dayN) && dayN >= maxN

  const grant = () => {
    const d = DURATIONS.find((x) => x.id === duration)!
    const now = Date.now()
    // "This tab only" is kept as a short grant that the page also drops when it closes.
    const expiresAt = d.ms === 0 ? null : d.ms === -1 ? now + 12 * 3_600_000 : now + d.ms
    onGrant({ granted: true, grantedAt: now, expiresAt, mode, maxPerCommand: maxN, dailyLimit: dayN, scopes })
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-1.5 text-xs font-semibold">How long</div>
        <div className="flex flex-wrap gap-2">
          {DURATIONS.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setDuration(d.id)}
              aria-pressed={duration === d.id}
              className={clsx('press min-h-[44px] rounded-lg border px-3 text-xs font-semibold', duration === d.id ? 'border-transparent bg-accent text-accent-ink' : 'border-control bg-panel hover:bg-raised')}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1.5 text-xs font-semibold">Before each command runs</div>
        <Segmented className="w-full" value={mode} onChange={setMode} options={[{ id: 'confirm', label: 'Ask "is this exact?"' }, { id: 'auto', label: 'Run inside limits' }]} />
        <p className="mt-1.5 text-xs text-mute">{mode === 'confirm' ? 'The agent reads every command back and waits for your yes.' : 'Commands inside the limits run right after the readback. Anything bigger, or anything it cannot price, still waits for your yes.'}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Largest command" value={maxCmd} onChange={(e) => setMaxCmd(e.target.value)} right="USDC" error={maxCmd !== '' && !(maxN > 0) ? 'Above 0' : null} />
        <Field label="Largest per day" value={daily} onChange={(e) => setDaily(e.target.value)} right="USDC" error={daily !== '' && !(dayN >= maxN) ? 'At least the per-command limit' : null} />
      </div>

      <div>
        <div className="mb-1 text-xs font-semibold">What it may do</div>
        <div className="divide-y divide-line rounded-lg border border-line px-3">
          {(Object.keys(SCOPE_LABEL) as AgentScope[]).map((k) => (
            <Switch key={k} checked={scopes[k]} onChange={(v) => setScopes({ ...scopes, [k]: v })} label={SCOPE_LABEL[k]} />
          ))}
        </div>
      </div>

      <Button variant="primary" className="w-full" disabled={!valid} onClick={grant}>
        Allow the agent
      </Button>
      <p className="text-xs text-mute">Your wallet still asks you to approve every transaction. You can change or revoke this at any time.</p>
    </div>
  )
}

/** One message. The agent's carries the Tactora mark, the user's sits on the right. */
function Bubble({ children, mine }: { children: ReactNode; mine?: boolean }) {
  if (mine) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[92%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-sm text-accent-ink sm:max-w-[78%]">{children}</div>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2">
      <img src="/tactora-mark-wide.png" alt="" aria-hidden="true" className="mt-1.5 hidden h-4 w-auto shrink-0 sm:block" />
      <div className="min-w-0 max-w-full flex-1 rounded-2xl rounded-tl-md border border-line bg-panel px-3.5 py-2.5 text-sm sm:max-w-[90%]">{children}</div>
    </div>
  )
}

/** Labelled values in a grid. Used for the interpreted strategy and for the exact terms. */
function Fields({ fields, dense }: { fields: [string, string][]; dense?: boolean }) {
  return (
    <dl className="flex flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line">
      {fields.map(([k, v], i) => (
        <div key={`${k}-${i}`} className={clsx('min-w-0 grow bg-raised px-2.5 py-1.5', dense ? 'basis-[7rem]' : 'basis-[8rem]')}>
          <dt className="text-[11px] text-mute">{k}</dt>
          <dd className="num mt-0.5 break-words text-[13px] font-semibold">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

const STATE_TAG: Record<ConfirmMsg['state'], { label: string; tone: 'accent' | 'warn' | 'up' | 'down' | 'mute' }> = {
  waiting: { label: 'Proposal', tone: 'accent' },
  running: { label: 'Waiting for wallet', tone: 'warn' },
  done: { label: 'Confirmed', tone: 'up' },
  failed: { label: 'Failed', tone: 'down' },
  cancelled: { label: 'Not sent', tone: 'mute' },
}

/** Plain-words prompts for the empty state. Each one goes through the real chat rules, so every card does something. */
function starters(sym: string): { title: string; text: string; run?: boolean }[] {
  return [
    { title: 'Buy a dip', text: `Buy $100 worth of ${sym} when the price drops 5%` },
    { title: 'Average in', text: `DCA $500 into ${sym} over the next 7 days` },
    { title: 'Protect a position', text: `Create an OCO order for ${sym}` },
    { title: 'Trade history and fees', text: 'What did I pay in fees?', run: true },
  ]
}

const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`

type AgentView = 'chat' | 'builder' | 'history' | 'options'
const VIEW_KEY = 'tactora-agent-view'
const DRAFT_KEY = 'tactora-strategy-draft'

const readView = (): AgentView => {
  try {
    const v = sessionStorage.getItem(VIEW_KEY)
    return v === 'builder' || v === 'history' || v === 'options' ? v : 'chat'
  } catch {
    return 'chat'
  }
}

/** The builder's unsaved draft survives a reload and a change of page, in this tab only. Only a draft that still validates is brought back. */
const readDraft = (chainId: number): Strategy | null => {
  try {
    const raw = sessionStorage.getItem(`${DRAFT_KEY}:${chainId}`)
    if (!raw) return null
    const v = validateStrategy(JSON.parse(raw), { quote: 'USDC', tokens: [] })
    return v.ok ? v.strategy : null
  } catch {
    return null
  }
}

/** What the strategy words of a message mean for the chat, apart from trades. */
type StrategyControl = 'list' | 'edit' | 'activate' | 'pause' | 'resume' | 'cancel'
const strategyControl = (t: string): StrategyControl | null => {
  const x = t.trim().toLowerCase().replace(/[.!?]+$/, '')
  if (/^(my |show |open |view |list |see )?(my |all |active )?(saved )?strateg(y|ies)( list| studio| builder)?$/.test(x)) return 'list'
  const m = /^(edit|activate|pause|resume|cancel)( the| this| my| that| last)?( last)? strategy$/.exec(x)
  return m ? (m[1] as StrategyControl) : null
}

const VIEW_TABS: { id: AgentView; label: string; short: string; className?: string }[] = [
  { id: 'chat', label: 'Agent Chat', short: 'Chat' },
  { id: 'builder', label: 'Strategy Builder', short: 'Builder' },
  { id: 'history', label: 'Strategy History', short: 'History' },
  // The permission and commands column sits beside the chat from lg up; on a phone it is its own tab.
  { id: 'options', label: 'Options', short: 'Options', className: 'lg:hidden' },
]

/** The four parts of the Agent page. One tab bar, scrollable sideways on a phone, so every part is one tap away. */
function ViewToggle({ view, onChange }: { view: AgentView; onChange: (v: AgentView) => void }) {
  return (
    <div className="thin-scroll -mx-1 max-w-full overflow-x-auto px-1">
      <div className="flex w-full gap-1 rounded-full bg-raised/80 p-1 sm:inline-flex sm:w-auto" role="tablist" aria-label="Agent sections">
        {VIEW_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={view === t.id}
            data-view={t.id}
            aria-label={t.label}
            onClick={() => onChange(t.id)}
            className={clsx('min-h-[38px] shrink-0 whitespace-nowrap rounded-full flex-1 px-2.5 text-xs font-semibold sm:flex-none sm:px-4 sm:text-[13px]', view === t.id ? 'bg-accent text-accent-ink shadow-hard-sm' : 'text-ink hover:bg-panel/60', t.className)}
          >
            <span className="sm:hidden" aria-hidden="true">{t.short}</span>
            <span className="hidden sm:inline" aria-hidden="true">{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function AgentStation({ network }: { network: NetworkConfig }) {
  const s = useSettings()
  const engine = useAgentEngine(network)
  const tokens = useTokenList(network).tokens
  const account = useAccountSummary(network)
  const health = useBackendHealth()
  const chat = useChat()
  const drawer = useBridgeDrawer()
  const modelOn = health.data?.agentChat?.enabled === true
  const [input, setInput] = useState(() => takeAgentPrefill())
  const [thinking, setThinking] = useState(false)
  const [spent, setSpent] = useState(() => loadSpentToday())
  const [panel, setPanel] = useState<null | 'permission' | 'commands'>(null)
  const [view, setViewState] = useState<AgentView>(readView)
  const [draft, setDraftState] = useState<Strategy | null>(() => readDraft(network.chainId))
  const [lastLang, setLastLang] = useState<Lang>('en')
  const setView = useCallback((v: AgentView) => {
    setViewState(v)
    try {
      sessionStorage.setItem(VIEW_KEY, v)
    } catch {
      /* private mode: the choice just is not remembered */
    }
  }, [])
  const setDraft = useCallback(
    (d: Strategy | null) => {
      setDraftState(d)
      try {
        if (d) sessionStorage.setItem(`${DRAFT_KEY}:${network.chainId}`, JSON.stringify(d))
        else sessionStorage.removeItem(`${DRAFT_KEY}:${network.chainId}`)
      } catch {
        /* the draft just is not remembered */
      }
    },
    [network.chainId],
  )
  // The model's reply as it is being written. Shown live, then replaced by the saved message when the answer is complete.
  const [streamText, setStreamText] = useState('')
  const [shareAccount, setShareAccount] = useShareAccount()
  const lastCommand = useRef<string | null>(null)
  const openOrderCount = useMemo(() => account.orders.filter((o) => o.status === Status.OPEN).length, [account.orders])
  const [muted, setMuted] = useVoiceMute()
  const mutedRef = useRef(muted)
  const langRef = useRef<Lang>('en')
  useEffect(() => {
    mutedRef.current = muted
  }, [muted])
  const plans = useRef(new Map<string, Plan>())
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const anchor = useRef<number | null>(null)
  const seen = useRef(0)
  const messages = chat.messages

  const sample = tokens[0]?.symbol ?? 'tBTC'
  // The prompt examples talk about ETH when the list has it, and about the first listed token otherwise.
  const example = tokens.find((t) => /^[wt]?eth$/i.test(t.symbol))?.symbol ?? sample

  // Opening the Agent loads this wallet's conversation (and asks for the sign-in once if there is none yet).
  const { open } = chat
  useEffect(() => {
    open()
  }, [open, chat.address])

  // What the chat layer may look at: symbols, oracle prices and what the wallet holds. It never leaves the browser
  // unless the operator's optional model is on, and then only the typed message and the symbol list are sent.
  const chatCtx = useMemo<ChatContext>(() => {
    const q = network.quote
    const symbolOf = new Map(account.rows.map((r) => [r.token.address.toLowerCase(), r.token.symbol]))
    const prices: Record<string, number> = {}
    for (const b of network.bases) {
      const o = account.prices[b.address.toLowerCase()]
      if (o?.status === 'ok') prices[b.symbol] = Number(formatUnits(o.price18, 18))
    }
    const holdings = account.rows
      .filter((r) => r.token.address !== q.address && r.available + r.locked > 0n)
      .map((r) => ({ symbol: r.token.symbol, amount: Number(formatUnits(r.available + r.locked, r.token.decimals)), price: prices[r.token.symbol] ?? null }))
    const stopTypes: number[] = [OrderType.STOP_LOSS, OrderType.STOP_LIMIT, OrderType.TRAILING_STOP, OrderType.OCO]
    const protectedSymbols = account.orders
      .filter((o) => o.status === Status.OPEN && o.side === Side.SELL && stopTypes.includes(o.orderType))
      .map((o) => symbolOf.get(o.base.toLowerCase()))
      .filter((x): x is string => Boolean(x))
    const quoteRow = account.rows.find((r) => r.token.address === q.address)
    return {
      tokens: tokens.map((t) => ({ symbol: t.symbol, name: t.name })),
      quote: q.symbol,
      connected: account.connected,
      unread: account.loading,
      holdings,
      prices,
      freeQuote: quoteRow ? Number(formatUnits(quoteRow.available, q.decimals)) : 0,
      protectedSymbols,
      activeDca: account.dcas.filter((d) => d.status === DcaStatus.ACTIVE).length,
    }
  }, [account, network, tokens])
  const symbols = useMemo(() => chatCtx.tokens.map((t) => t.symbol), [chatCtx.tokens])
  // Every market the Agent can talk about: this network's tokens and the Arc pools (Mainnet data). Used only to read market questions.
  const board = useMainnetBoard()
  const marketTokens = useMemo(() => {
    const seen = new Set(chatCtx.tokens.map((t) => t.symbol.toLowerCase()))
    return [...chatCtx.tokens, ...(board.data?.markets ?? []).filter((m) => !seen.has(m.symbol.toLowerCase())).map((m) => ({ symbol: m.symbol, name: m.name }))]
  }, [chatCtx.tokens, board.data])
  // The last read-only answer as the engine gave it, so "as json" or "make it a table" can show the same data another way.
  const lastAnswer = useRef<{ a: FormattableAnswer; intent: Intent } | null>(null)
  // The sentence that started a request the Agent asked a question about, so a short answer ("100 usdc", "half") continues it.
  const askedAbout = useRef<string | null>(null)

  // Strategies: saved rules (this browser, this network), the live data they are judged against, and the runner that turns them into the
  // same readback and wallet signature as any command.
  const strat = useStrategies(network.chainId, network.quote.symbol, chat.address ?? undefined)
  // The wallet signs in once for the chat; the same session then keeps the strategies and their log in the database.
  const { store: stratStore } = strat
  const { mode: chatMode, address: chatAddress, token: chatToken } = chat
  useEffect(() => {
    if (chatMode === 'cloud' && chatAddress) stratStore.connect({ wallet: chatAddress.toLowerCase(), token: chatToken })
    else stratStore.connect(null)
  }, [chatMode, chatAddress, chatToken, stratStore])
  const focus = useMemo(() => (draft ? [...strat.items, draft] : strat.items), [strat.items, draft])
  const stratEnv = useStrategyEnv(network, focus)
  const nlCtx = useMemo<NlContext>(() => ({ tokens: stratEnv.nlTokens, quote: network.quote.symbol, slippagePct: s.slippageBps / 100, expiryDays: s.expiryDays }), [stratEnv.nlTokens, network.quote.symbol, s.slippageBps, s.expiryDays])

  // A bracket's entry may fill while this page is closed. When it has, offer the take-profit and stop-loss as one OCO order for exactly
  // the coins it bought. Nothing is sent: the offer is a button that goes through the same readback and signature as any order.
  const { push: pushMessage } = chat
  useEffect(() => {
    if (!account.connected || account.orders.length === 0) return
    for (const e of loadExits()) {
      const o = account.orders.find((x) => x.id.toString() === e.orderId)
      if (!o || o.status === Status.OPEN) continue
      forgetExit(e.orderId)
      if (o.status !== Status.EXECUTED || o.amountOut <= 0n) continue // cancelled or expired: there is nothing to protect
      const t = tokens.find((x) => x.address.toLowerCase() === o.base.toLowerCase())
      if (!t) continue
      const bought = toInputString(o.amountOut, t.decimals)
      pushMessage({ role: 'agent', kind: 'text', text: `Your bracket entry #${e.orderId} filled: you bought ${bought} ${t.symbol}. Place the take-profit and the stop-loss now?`, chips: [{ label: 'Place the exits (OCO)', command: exitCommand(e, bought) }] })
    }
  }, [account.connected, account.orders, tokens, pushMessage])

  const COMMANDS = useMemo(
    () => [
      { group: 'Swap', items: [`buy 10 USDC of ${sample}`, `sell 50% of ${sample}`] },
      { group: 'Orders', items: [`limit buy ${sample} 5 USDC at 70000`, `stop loss 0.001 ${sample} at 80000`, `take profit 0.001 ${sample} at 100000`, `trailing stop 0.001 ${sample} 5%`, `oco 0.001 ${sample} sl 80000 tp 100000`] },
      { group: 'DCA', items: [`dca 1 USDC into ${sample} daily for 7 days`] },
      { group: 'Manage', items: ['cancel order 12', 'cancel all orders', 'pause dca 3', 'resume dca 3', 'cancel dca 3', 'cancel all dca'] },
      { group: 'Look up', items: [`price ${sample}`, `holding ${sample}`, `estimate buy 100 USDC of ${sample}`, 'balance', 'orders', 'order 12', 'why order 12', 'dcas', 'tokens', 'status', 'history', 'fees', 'help'] },
      { group: 'Arc markets', items: ['markets', 'top gainers', 'top losers', 'markets volume', `market ${sample}`, `compare ${sample} ${tokens[1]?.symbol ?? 'WETH'}`] },
      { group: 'Choose the format', items: ['markets as a table', 'balance as json', 'orders in bullet points', 'top gainers briefly', `buy 10 USDC of ${sample} step by step`, 'as json'] },
      { group: 'Analytics', items: ['pnl', 'volume', 'allocation'] },
      {
        group: 'Strategies',
        items: [`Buy 20 USDC of ${sample} every day for 30 days, only below 90000, budget 600 USDC`, 'my strategies', `Buy $5 ${sample} if it dips 4%, set take-profit at +12% and stop-loss at -3%`, `TWAP buy $4 ${sample} over 2 hours`, `Scale into $4 ${sample} between $80,000 and $85,000 across 4 limit orders`, `Close 50% of my ${sample} position and move stop-loss to 1500`, 'Bridge 1,000 USDC from Arbitrum'],
      },
    ],
    [sample, tokens],
  )

  const push = chat.push
  const say = useCallback(
    (text: string, extra: { lines?: [string, string][]; linesTitle?: string; tone?: 'error'; suggestions?: Suggestion[]; table?: TableData; report?: ReportData; note?: string; chips?: Chip[]; spoken?: string } = {}) => {
      const { spoken, ...rest } = extra
      const id = push({ role: 'agent', kind: 'text', text, ...rest })
      // Unmuted, the agent reads its reply aloud; a table is summed up in one sentence (`spoken`), never read row by row.
      if (!mutedRef.current) speak(spoken ?? text, langRef.current)
      return id
    },
    [push],
  )

  // Scrolling: a new message follows to the bottom; older messages added at the top keep the reader where they were.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (anchor.current !== null) {
      el.scrollTop += el.scrollHeight - anchor.current
      anchor.current = null
      seen.current = messages.length
      return
    }
    if (messages.length > seen.current || thinking) el.scrollTo({ top: el.scrollHeight, behavior: seen.current === 0 ? 'auto' : 'smooth' })
    seen.current = messages.length
  }, [messages, thinking])

  const loadOlder = async () => {
    const el = scroller.current
    if (el) anchor.current = el.scrollHeight
    const before = messages.length
    await chat.loadOlder()
    // Nothing arrived (the request failed): drop the anchor so the next new message scrolls normally.
    if (chat.snapshot().length === before) anchor.current = null
  }

  const run = useCallback(
    async (id: string, plan: Plan) => {
      chat.patch(id, { state: 'running', progress: 'Starting...' })
      try {
        const result = await plan.run((progress) => chat.patch(id, { progress }))
        if (plan.valueUsdc) setSpent(addSpent(plan.valueUsdc))
        chat.finish(id, { state: 'done', result: { summary: result.summary, hashes: result.hashes } })
      } catch (e) {
        const msg = e instanceof Error && e.message && !/^(Something|The transaction)/.test(parseOnchainError(e)) ? parseOnchainError(e) : safeText(e)
        chat.finish(id, { state: 'failed', error: msg })
      } finally {
        plans.current.delete(id)
      }
    },
    [chat],
  )

  const addProposal = useCallback(
    (intent: Intent, command: string, plan: Plan, auto: boolean, lang: Lang, note?: string) => {
      const id = push({ role: 'agent', kind: 'confirm', intent, command, plan, state: 'waiting', auto, lang, note })
      plans.current.set(id, plan)
      if (!mutedRef.current) speak(plan.fees ? tr(lang, 'spokenProposal', { title: plan.title, fees: plan.fees.total }) : tr(lang, 'spokenProposalNoFees', { title: plan.title }), lang)
      return id
    },
    [push],
  )

  const runner = useStrategyRunner({
    network,
    engine,
    chat,
    store: strat.store,
    owner: chat.address ?? undefined,
    env: stratEnv,
    agent: s.agent,
    items: strat.items,
    lang: () => langRef.current,
    say,
    addProposal,
    setThinking,
  })

  /** Opens a saved strategy in the builder. A strategy whose confirmation was just closed is a draft again, whatever the list says for a moment. */
  const openInBuilder = useCallback(
    (st: Strategy) => {
      setDraft(st.status === 'pending' ? { ...st, status: 'draft' } : st)
      setView('builder')
    },
    [setDraft, setView],
  )

  /** A strategy read from a sentence is saved as a draft at once (it shows in the list) and offered as a card; nothing is sent. */
  const offerStrategy = useCallback(
    (p: Extract<Proposal, { kind: 'proposal' }>) => {
      strat.store.upsert(p.strategy)
      push({ role: 'agent', kind: 'strategy', strategy: p.strategy, lang: p.lang, phase: 'proposal', quote: network.quote.symbol })
      if (!mutedRef.current) speak(`I read that as a strategy: ${p.strategy.name}. Check the rules on the card, then activate it.`, p.lang)
    },
    [strat.store, push, network.quote.symbol],
  )

  /** "my strategies", "pause strategy" ...: the newest strategy in the conversation is the one meant. */
  const controlStrategy = useCallback(
    async (what: StrategyControl, lang: Lang) => {
      if (what === 'list') {
        setView('builder')
        return
      }
      const latest = [...chat.snapshot()].reverse().find((m): m is Extract<Msg, { kind: 'strategy' }> => m.role === 'agent' && m.kind === 'strategy')
      const st = latest ? strat.store.get(latest.strategy.id) : undefined
      if (!st) return void say('There is no strategy in this conversation yet. Describe one, for example: "Buy 20 USDC of ETH if it drops 5%, take profit at +12%, stop loss at -4%", or open the Strategy Builder.', { chips: chipsAfter('idle', lang) })
      if (what === 'edit') {
        if (st.status !== 'draft' && st.status !== 'paused') return void say(`"${st.name}" is ${st.status}, so it cannot be edited. Open the builder to make an editable copy.`, { tone: 'error' })
        return openInBuilder(st)
      }
      if (what === 'activate') return void (await runner.activate(st.id))
      if (what === 'resume') return void (await runner.resume(st.id))
      return void (await runner.stop(st.id, what))
    },
    [chat, strat.store, say, setView, openInBuilder, runner],
  )

  const startAction = useCallback(
    async (text: string, intent: Intent, lang: Lang, skipGrantCheck = false, format: OutputFormat | null = null) => {
      if (!engine.connected) {
        // The strategy is still understood without a wallet, so show how it was read.
        const view = describeIntent(intent, symbols)
        say('Connect your wallet to turn this into a plan with live prices. Nothing has been prepared or sent.', { lines: view?.fields, linesTitle: view ? `Understood as: ${view.label}` : undefined })
        return
      }
      if (!skipGrantCheck && !isGrantActive(s.agent, Date.now())) {
        push({ role: 'agent', kind: 'grant', pending: text, open: true })
        return
      }
      setThinking(true)
      try {
        const built = await engine.buildPlan(intent)
        if (!built.ok) {
          say(built.error, { tone: 'error', chips: chipsAfter('error', lang) })
          return
        }
        const plan = built.plan
        const gate = gateCommand(s.agent, plan.scope, plan.valueUsdc, loadSpentToday(), Date.now(), plan.protective)
        if (!gate.allowed) {
          say(`${gate.reason} Change the limits in the permission panel if you want to allow it.`, { tone: 'error' })
          return
        }
        const id = addProposal(intent, text, plan, gate.autoRun, lang)
        // "step by step": the same proposal, with its life laid out in order next to the terms.
        if (format === 'steps' || format === 'bullets') say(executionSteps(plan).map((t, i) => (format === 'steps' ? `${i + 1}. ${t}` : `- ${t}`)).join('\n'))
        if (gate.autoRun) {
          setThinking(false)
          await run(id, plan)
        }
      } finally {
        setThinking(false)
      }
    },
    [engine, s.agent, say, push, run, addProposal, symbols],
  )

  const waitingProposal = () => [...chat.snapshot()].reverse().find((m): m is ConfirmMsg => m.role === 'agent' && m.kind === 'confirm' && m.state === 'waiting')

  const confirmLatest = useCallback(
    async (lang: Lang) => {
      const waiting = waitingProposal()
      const plan = waiting ? plans.current.get(waiting.id) : undefined
      if (!waiting || !plan) {
        say(tr(lang, 'nothingWaiting'))
        return
      }
      if (!isGrantActive(s.agent, Date.now())) {
        chat.finish(waiting.id, { state: 'cancelled' })
        push({ role: 'agent', kind: 'grant', pending: null, open: true })
        return
      }
      // A strategy's card is rebuilt from the saved rules, never from the one command the generic path would know.
      if (Date.now() - plan.builtAt > STALE_MS && runner.strategyOf(waiting.id)) {
        await runner.refresh(waiting.id)
        return
      }
      // A quote older than a minute may no longer be what the user read. Rebuild and ask again.
      if (Date.now() - plan.builtAt > STALE_MS) {
        chat.finish(waiting.id, { state: 'cancelled', note: 'Expired' })
        setThinking(true)
        try {
          const built = await engine.buildPlan(waiting.intent)
          if (!built.ok) return void say(built.error, { tone: 'error' })
          addProposal(waiting.intent, waiting.command, built.plan, false, lang, 'Prices may have moved while you were reading, so here is the fresh version. Confirm again if it is still right.')
        } finally {
          setThinking(false)
        }
        return
      }
      await run(waiting.id, plan)
    },
    // waitingProposal only reads the live snapshot, so it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engine, s.agent, say, push, chat, run, addProposal, runner],
  )

  const cancelLatest = useCallback(
    (lang: Lang) => {
      const waiting = waitingProposal()
      if (!waiting) return void say(tr(lang, 'nothingWaiting'))
      chat.finish(waiting.id, { state: 'cancelled' })
      plans.current.delete(waiting.id)
      say(tr(lang, 'cancelled'))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [say, chat],
  )

  /** Puts a strategy's command back in the composer so its numbers can be changed. A waiting proposal is dropped. */
  const edit = useCallback(
    (m: ConfirmMsg) => {
      const sid = runner.strategyOf(m.id)
      if (m.state === 'waiting') {
        chat.finish(m.id, { state: 'cancelled', note: 'Sent back for editing. Nothing was sent.' })
        plans.current.delete(m.id)
      }
      // The card of a strategy is edited in the builder, where every rule has its own field.
      const saved = sid ? strat.store.get(sid) : undefined
      if (saved) return openInBuilder(saved)
      setInput(m.command)
      setPanel(null)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [chat, runner, strat.store, openInBuilder],
  )

  /** Draws an answer in the format asked for (or its own default). The data is the engine's; a format only rearranges it. */
  const showAnswer = useCallback(
    (intent: Intent, answer: FormattableAnswer, lang: Lang, lead?: string, format: OutputFormat | null = null) => {
      const a = applyFormat(answer, format)
      const after: After = afterFor(intent)
      const table = a.table ? { head: a.table.head, rows: a.table.rows, page: a.table.page, pages: a.table.pages, total: a.table.total, kind: a.table.kind } : undefined
      const chips = chipsAfter(after, lang, { symbol: 'token' in intent ? intent.token : undefined, page: table?.page, pages: table?.pages })
      const spoken = a.spoken && !table ? a.spoken : table ? [tr(lang, 'spokenTable', { count: table.rows.length, total: table.total, page: table.page, pages: table.pages }), a.spoken].filter(Boolean).join(' ') : a.lines.length ? [a.text, ...a.lines.slice(0, 4).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('. ') : (format ? a.spoken : undefined)
      say([lead, a.text].filter(Boolean).join('\n'), { lines: a.lines.length ? a.lines : undefined, table, report: a.report, note: a.note, chips, spoken })
    },
    [say],
  )

  const answerReadOnly = useCallback(
    async (intent: Intent, lang: Lang, lead?: string, format: OutputFormat | null = null) => {
      setThinking(true)
      try {
        const a = await engine.answer(intent, lang)
        lastAnswer.current = { a, intent }
        showAnswer(intent, a, lang, lead, format)
      } finally {
        setThinking(false)
      }
    },
    [engine, showAnswer],
  )

  const submit = useCallback(
    async (raw: string, opts: { display?: string; voice?: boolean } = {}) => {
      const original = raw.trim()
      if (!original || thinking) return
      // "as a table", "in bullets", "as json", "briefly", "step by step": the wording is taken out, so the rest is read as an ordinary request,
      // and the answer is shown that way afterwards.
      const fx = extractFormat(original)
      const text = fx.text || original
      setInput('')
      if (inputRef.current) inputRef.current.style.height = ''
      const shown = (opts.display ?? original).trim()
      const lang = detectLanguage(shown)
      setLastLang(lang)
      langRef.current = lang
      push(opts.voice ? { role: 'user', text: shown, voice: true } : { role: 'user', text: shown })
      // Only the button signs. A "yes" that came from the microphone is explained, not obeyed.
      if (YES.test(text)) return void (opts.voice ? say(tr(lang, 'voiceConfirm')) : await confirmLatest(lang))
      if (NO.test(text)) return cancelLatest(lang)
      if (fx.reformatLast) {
        const last = lastAnswer.current
        if (!last) return void say('There is no earlier answer to show another way yet. Ask for something first, for example "markets" or "balance", then say "as a table" or "as json".', { chips: chipsAfter('idle', lang) })
        return void showAnswer(last.intent, last.a, lang, undefined, fx.format)
      }

      // Words about the saved strategies themselves: "my strategies", "pause strategy", "edit strategy".
      const control = strategyControl(text)
      if (control) return void (await controlStrategy(control, lang))

      // 1. The strict grammar. 2. A look-up in any supported language. 3. Plain wording, read by fixed rules (free).
      // 4. The operator's optional model. Every action ends in the same place: one command of the grammar, a readback, a wallet signature.
      let intent: Intent | null = null
      let source = text
      let lead: string | undefined
      let modelNote = ''
      const strict = parseCommand(text)
      const asked = askedAbout.current
      askedAbout.current = null
      if (asked) {
        const joined = mergeFollowUp(asked, text)
        const more = joined ? interpretChat(joined, chatCtx) : null
        if (joined && more?.kind === 'reply' && more.asks) {
          askedAbout.current = joined
          return void say(more.text, { suggestions: more.suggestions?.length ? more.suggestions : undefined, chips: chipsAfter('idle', lang) })
        }
        const parsed = more?.kind === 'command' ? parseCommand(more.command) : null
        if (more?.kind === 'command' && parsed?.ok) {
          say(more.note, understood(more.command, lang))
          await startAction(more.command, parsed.intent, lang, false, fx.format)
          return
        }
      }
      // A sentence with several rules ("buy if it dips 5%, take profit 12%, stop 4%", "every day for 30 days, only below 3000") is a strategy.
      // The strict grammar would read part of it as one plain order, so a strategy is tried first. Commands that are already multi-rule
      // (dca, bracket, twap, ladder, protective orders) stay with their own parsers.
      if ((!strict.ok || strict.intent.kind === 'swap' || strict.intent.kind === 'limit') && looksLikeStrategy(text)) {
        const prop = proposeStrategy(text, nlCtx)
        if (prop?.kind === 'proposal') return void offerStrategy(prop)
        if (prop?.kind === 'error' && !strict.ok) return void say(prop.message, { tone: 'error', chips: chipsAfter('error', lang) })
      }
      if (strict.ok) {
        // "sell all eth at 3500" or "buy 5 usdc of btc every day for 10 days" is a plain swap to the strict grammar, which drops the rest.
        // The fixed rules read the whole sentence: they give the limit, stop or DCA command, or ask for what is missing.
        const fuller = refineStrict(text, strict.intent, chatCtx)
        if (fuller?.kind === 'reply') askedAbout.current = fuller.asks ? text : null
        if (fuller?.kind === 'reply') return void say(fuller.text, { suggestions: fuller.suggestions?.length ? fuller.suggestions : undefined, chips: chipsAfter('idle', lang) })
        const fuller2 = fuller?.kind === 'command' ? parseCommand(fuller.command) : null
        if (fuller?.kind === 'command' && fuller2?.ok) {
          intent = fuller2.intent
          source = fuller.command
          say(fuller.note, understood(fuller.command, lang))
        } else intent = canonicalizeIntent(strict.intent, chatCtx.tokens)
      } else {
        const look = readMarketLookup(text, marketTokens) ?? readLookup(text, symbols)
        if (look) intent = look
        else {
          const rules = interpretChat(text, chatCtx)
          if (rules.kind === 'reply') {
            askedAbout.current = rules.asks ? text : null
            const body = lang !== 'en' && !modelOn ? `${rules.text}\n\n${tr(lang, 'modelOff')}` : rules.text
            return void say(body, { suggestions: rules.suggestions?.length ? rules.suggestions : undefined, chips: chipsAfter('idle', lang) })
          }
          if (rules.kind === 'command') {
            const p = parseCommand(rules.command)
            if (p.ok) {
              intent = p.intent
              source = rules.command
              say(rules.note, understood(rules.command, lang))
            }
          }
        }
        if (!intent) {
          // One known command word a letter or two off ("balnce") is answered at once, without the model.
          const guess = didYouMean(text)
          if (guess) return void say(tr(lang, 'missDidYouMean', { command: guess }), { chips: [{ label: guess, command: guess }, ...chipsAfter('error', lang)].slice(0, 4) })
        }
        if (!intent && modelOn) {
          setThinking(true)
          try {
            const out = await askAgentModelStream(shown, marketTokens.map((t) => t.symbol), chatCtx.quote, network.isTestnet ? 'arc-testnet' : 'arc', { language: lang, history: chat.context().slice(0, -1), token: chat.token(), account: buildAccountSnapshot(shareAccount, chatCtx.connected && !chatCtx.unread, chatCtx, openOrderCount, lastCommand.current) }, (piece) => setStreamText((t) => (t + piece).slice(0, 900)))
            const p = out.command ? parseCommand(out.command) : null
            const chips: Chip[] = out.suggestions.length ? out.suggestions : chipsAfter('idle', lang)
            if (p?.ok && out.command) {
              intent = p.intent
              source = out.command
              const readOnly = isReadOnly(p.intent)
              if (readOnly) lead = out.reply || undefined
              else say(`${out.reply ? out.reply + '\n' : ''}I read that as: ${out.command} (from the chat model, check the numbers below).`, understood(out.command, lang))
            } else {
              if (out.reply) {
                say(out.reply, { chips })
                return
              }
            }
          } catch (e) {
            void e
            modelNote = 'The language model did not answer just now, so I can only read the fixed commands and plain trading wording.'
          } finally {
            setStreamText('')
            setThinking(false)
          }
        }
        if (!intent) {
          if (startsWithCommandWord(text)) {
            // The user tried a command: its own error says exactly what is missing.
            say([modelNote, strict.error + (strict.example ? `\nExample: ${strict.example}` : '') + '\nYou can also write it in your own words, or ask "what should I do?".'].filter(Boolean).join('\n'), { tone: 'error', chips: chipsAfter('error', lang) })
            return
          }
          const guess = didYouMean(text)
          const miss = [modelNote, tr(lang, 'missLead'), guess ? tr(lang, 'missDidYouMean', { command: guess }) : ''].filter(Boolean).join('\n')
          say(miss, { chips: [...(guess ? [{ label: guess, command: guess }] : []), ...chipsAfter('error', lang)].slice(0, 4) })
          return
        }
      }

      // Bringing USDC in only opens the deposit panel; the burn is signed there, in the wallet, on the other chain.
      if (intent.kind === 'bridge') {
        drawer.open({ amount: intent.amount ?? undefined, source: intent.source ?? undefined })
        return void say(`${lead ? lead + '\n' : ''}I opened the deposit panel${intent.amount ? ` with ${intent.amount} USDC` : ''}${intent.source ? ` from ${intent.source}` : ''}. Check the amount and the amount that arrives, then confirm in your wallet. I never send it myself.`, { chips: chipsAfter('idle', lang) })
      }
      lastCommand.current = source.slice(0, 100)
      if (isReadOnly(intent)) return void (await answerReadOnly(intent, lang, lead, fx.format))

      // A new action replaces any readback still waiting, so a stray "yes" can only confirm the latest command.
      for (const m of chat.snapshot()) {
        if (m.role === 'agent' && m.kind === 'confirm' && m.state === 'waiting') {
          chat.finish(m.id, { state: 'cancelled', note: 'Replaced by a newer command' })
          plans.current.delete(m.id)
        }
      }
      await startAction(source, intent, lang, false, fx.format)
    },
    [thinking, push, confirmLatest, cancelLatest, say, chat, chatCtx, symbols, marketTokens, modelOn, shareAccount, openOrderCount, network.isTestnet, answerReadOnly, showAnswer, startAction, drawer, controlStrategy, nlCtx, offerStrategy],
  )

  // The microphone. The clip becomes text, and the text goes through submit() exactly like typing: same parser, same card, same buttons.
  const voiceFail = (e: RecorderError) => say(tr(langRef.current, e === 'denied' ? 'voiceDenied' : e === 'unsupported' ? 'voiceUnsupported' : 'voiceFailed'), { tone: 'error' })
  const recorder = useRecorder({
    maxSeconds: health.data?.agentVoice?.maxSeconds || 60,
    onError: voiceFail,
    onClip: async (clip) => {
      let heard = ''
      try {
        heard = (await transcribeClip(clip, symbols, voiceLanguageHint(langRef.current), undefined, chat.token())).text.trim()
      } catch (e) {
        say(`${tr(langRef.current, 'voiceFailed')}${e instanceof Error && e.message ? ` (${e.message})` : ''}`, { tone: 'error' })
        return
      }
      if (!heard) return void say(tr(langRef.current, 'voiceEmpty'), { tone: 'error' })
      // Busy with another answer: keep what was heard in the box instead of dropping it.
      if (thinking) return setInput(heard)
      await submit(heard, { voice: true })
    },
  })

  // After a grant, `s.agent` has not re-rendered yet; run the first command with the fresh permission.
  const startActionWith = async (p: AgentPermission, intent: Intent, command: string) => {
    if (!engine.connected) return say('Connect your wallet first, then send the command again.', { tone: 'error' })
    setThinking(true)
    try {
      const built = await engine.buildPlan(intent)
      if (!built.ok) return void say(built.error, { tone: 'error' })
      const gate = gateCommand(p, built.plan.scope, built.plan.valueUsdc, loadSpentToday(), Date.now(), built.plan.protective)
      if (!gate.allowed) return void say(gate.reason, { tone: 'error' })
      const id = addProposal(intent, command, built.plan, gate.autoRun, lastLang)
      if (gate.autoRun) {
        setThinking(false)
        await run(id, built.plan)
      }
    } finally {
      setThinking(false)
    }
  }

  const onGrant = (p: AgentPermission, pending: string | null, grantMsgId?: string) => {
    s.setAgent(p)
    if (grantMsgId !== undefined) chat.patch(grantMsgId, { open: false })
    say(`Permission granted${p.expiresAt ? ` until ${new Date(p.expiresAt).toLocaleString()}` : ' until you revoke it'}. Limits: ${p.maxPerCommand} USDC per command, ${p.dailyLimit} USDC per day.`)
    if (pending) {
      // Carry on with the command that asked for permission, using the grant that was just made.
      const parsed = parseCommand(pending)
      if (parsed.ok) void startActionWith(p, parsed.intent, pending)
    }
  }

  const onFix = useCallback((c: Check) => {
    if (c.fix === 'permission') setPanel('permission')
    else if (c.fix === 'settings') navigate(pagePath('settings'))
  }, [])

  // Coming back from the builder, the conversation is at its newest message again.
  useLayoutEffect(() => {
    if (view !== 'chat') return
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [view])

  const insert = (command: string) => {
    setInput(command)
    setPanel(null)
    if (view !== 'chat') setView('chat') // a command picked on the Options tab is typed into the chat
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`
    })
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit(input)
    }
  }

  // The follow-up buttons: those of the newest agent message, or sensible starters when the thread is empty or a proposal just ended.
  const last = messages[messages.length - 1]
  const chips: Chip[] = useMemo(() => {
    if (thinking) return []
    if (!last) return chipsAfter('idle', 'en', { symbol: example })
    if (last.role === 'agent' && last.kind === 'text') return last.chips ?? []
    if (last.role === 'agent' && last.kind === 'confirm') return last.state === 'done' ? chipsAfter('done', last.lang) : last.state === 'failed' || last.state === 'cancelled' ? chipsAfter('error', last.lang) : []
    if (last.role === 'agent' && last.kind === 'strategy') {
      const st = strat.all.find((x) => x.id === last.strategy.id) ?? last.strategy
      if (st.status === 'draft') return [{ label: 'Activate', command: 'activate strategy' }, { label: 'Edit in builder', command: 'edit strategy' }, { label: 'My strategies', command: 'my strategies' }]
      if (st.status === 'active') return [{ label: 'My strategies', command: 'my strategies' }, { label: 'Pause it', command: 'pause strategy' }, { label: 'Cancel it', command: 'cancel strategy' }]
      if (st.status === 'paused') return [{ label: 'Resume it', command: 'resume strategy' }, { label: 'Edit in builder', command: 'edit strategy' }, { label: 'My strategies', command: 'my strategies' }]
      return [{ label: 'My strategies', command: 'my strategies' }]
    }
    return []
  }, [last, thinking, example, strat.all])

  const statusBadge = thinking ? <Badge tone="warn">Working</Badge> : <Badge tone="up">Ready</Badge>
  const emptyThread = messages.length === 0 && chat.mode !== 'loading'
  const voiceOn = health.data?.agentVoice?.enabled === true
  const canSpeak = speechSupported()


  return (
    <div className="grid h-[calc(100dvh-11.5rem)] min-h-[480px] w-full grid-cols-[minmax(0,1fr)] gap-3 md:h-[calc(100dvh-7.25rem)] lg:grid-cols-[minmax(0,1fr)_372px]">
      {view === 'builder' ? (
        <ErrorBoundary widget="The Strategy Builder" resetKey={view}>
        <StrategyStudio
          network={network}
          env={stratEnv}
          items={strat.items}
          draft={draft}
          setDraft={setDraft}
          store={strat.store}
          runner={runner}
          nl={nlCtx}
          toggle={<ViewToggle view={view} onChange={setView} />}
          onFix={onFix}
          onShowChat={() => setView('chat')}
        />
        </ErrorBoundary>
      ) : view === 'history' ? (
        <ErrorBoundary widget="Strategy History" resetKey={view}>
          <StrategyHistory
            network={network}
            items={strat.items}
            chain={stratEnv.chain}
            store={strat.store}
            sync={strat.sync}
            signedIn={chat.mode === 'cloud'}
            canStore={Boolean(chat.address)}
            onSignIn={() => void chat.signIn()}
            onOpen={(st) => openInBuilder(canEdit(st) ? st : duplicate(st))}
            toggle={<ViewToggle view={view} onChange={setView} />}
          />
        </ErrorBoundary>
      ) : (
      <section className={clsx('glass flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[28px]', view === 'options' && 'hidden lg:flex')} aria-label="Agent chat">
        {/* Top bar: who and what state. No delete, no session list: the conversation is one thread per wallet. */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/50 px-4 py-3 dark:border-white/10 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-panel shadow-card">
              <img src="/tactora-mark.png" alt="" aria-hidden="true" className="h-6 w-auto" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-semibold leading-tight sm:text-2xl">Agent</h1>
                {statusBadge}
              </div>
              <p className="truncate text-xs text-mute">Describe a trade. Review it. Approve it in your wallet.</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="num hidden rounded-full border border-white/70 bg-panel/80 px-3 py-1.5 text-[11px] text-mute dark:border-white/10 md:inline" title={chat.address ?? undefined}>
              {chat.address ? short(chat.address) : 'No wallet'}
            </span>
            <button
              onClick={() => setMuted(!muted)}
              disabled={!canSpeak}
              aria-pressed={!muted}
              aria-label={muted ? 'Unmute: let the agent speak its replies' : 'Mute the agent voice'}
              title={!canSpeak ? 'This browser has no speech output' : muted ? 'Unmute: let the agent speak its replies' : 'Mute the agent voice'}
              className={clsx('press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold disabled:opacity-40', muted ? 'border-white/70 bg-panel/80 text-mute hover:bg-panel dark:border-white/10' : 'border-transparent bg-accent text-accent-ink')}
            >
              {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
              <span className="hidden sm:inline">{muted ? 'Muted' : 'Voice on'}</span>
            </button>
          </div>
        </header>
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/50 px-4 py-2 dark:border-white/10 sm:px-5">
          <ViewToggle view={view} onChange={setView} />
          {strat.items.length > 0 && (
            <button onClick={() => setView('builder')} className="min-h-[32px] text-xs font-semibold underline underline-offset-2">
              {strat.items.length} saved {strat.items.length === 1 ? 'strategy' : 'strategies'}
            </button>
          )}
        </div>

        {(chat.mode === 'local' || chat.mode === 'needs-sign-in') && chat.address && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/50 bg-panel/50 px-4 py-1.5 text-xs text-mute dark:border-white/10 sm:px-5" role="status">
            <span>
              {chat.reason === 'no-storage'
                ? 'This backend keeps no chat history, so the conversation stays on this page.'
                : chat.reason === 'offline'
                  ? 'The history service is not reachable. Messages stay here and are saved when it is back.'
                  : 'This conversation is not being saved yet.'}
            </span>
            {chat.reason !== 'no-storage' && (
              <button onClick={() => void chat.signIn()} className="min-h-[32px] font-semibold text-ink underline underline-offset-2">
                Sign in with your wallet to save it
              </button>
            )}
          </div>
        )}
        {!chat.address && (
          <div className="shrink-0 border-b border-white/50 bg-panel/50 px-4 py-1.5 text-xs text-mute dark:border-white/10 sm:px-5" role="status">
            Connect a wallet to turn a request into a plan and to keep this conversation.
          </div>
        )}

      <div ref={scroller} className="thin-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 sm:px-5" role="log" aria-live="polite" aria-label="Agent conversation">
        {chat.mode === 'loading' && messages.length === 0 && (
          <div className="space-y-2" role="status" aria-label="Loading your conversation">
            <div className="h-10 w-2/3 animate-pulse rounded-2xl bg-raised" />
            <div className="ml-auto h-8 w-1/3 animate-pulse rounded-2xl bg-raised" />
            <div className="h-14 w-3/4 animate-pulse rounded-2xl bg-raised" />
          </div>
        )}

        {chat.hasOlder && (
          <div className="flex justify-center">
            <button onClick={() => void loadOlder()} disabled={chat.loadingOlder} className="press inline-flex min-h-[36px] items-center gap-2 rounded-full border border-line bg-raised px-4 text-xs font-semibold hover:bg-panel disabled:opacity-60">
              {chat.loadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Load older messages
            </button>
          </div>
        )}

        {emptyThread && (
          <div className="mx-auto flex max-w-xl flex-col gap-4 py-4">
            <div>
              <h2 className="text-xl sm:text-2xl">What do you want to trade?</h2>
              <p className="mt-1.5 text-sm text-mute">Write it the way you would say it, in English, Bangla, Banglish or Hindi. Nothing is sent until you review the proposal and your wallet signs.</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {starters(example).map((c) => (
                <button key={c.title} onClick={() => (c.run ? void submit(c.text) : insert(c.text))} className="press rounded-xl border border-line bg-raised p-3 text-left hover:border-control">
                  <span className="block text-sm font-semibold">{c.title}</span>
                  <span className="mt-0.5 block text-[13px] leading-snug text-mute">{c.text}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-mute">
              {modelOn ? "Wording the built-in rules cannot read may go to the operator's language model, with your message, the token symbols, your last few messages and, unless you switch it off in the options, a small snapshot of what you hold (symbols and rounded amounts, order counts). Never your address or prices." : 'Messages are read by fixed rules on your device.'} Every proposal comes from a fixed set of commands, so it always matches what will run.
            </p>
          </div>
        )}

        {messages.map((m) => {
          if (m.role === 'user') return <Bubble key={m.id} mine>{m.text}</Bubble>
          if (m.kind === 'text') {
            return (
              <Bubble key={m.id}>
                {m.text && !(m.report && m.text === m.report.title) && (
                  <div className={clsx(m.tone === 'error' && 'font-semibold text-down')}>
                    <Markdown text={m.text} />
                  </div>
                )}
                {m.lines && (
                  <div className="mt-2">
                    {m.linesTitle && <div className="mb-1 text-xs font-semibold">{m.linesTitle}</div>}
                    <Fields fields={m.lines} />
                  </div>
                )}
                {m.table && (
                  <div className="mt-2">
                    <MarkdownTable head={m.table.head} rows={m.table.rows} />
                    <Pager
                      page={m.table.page}
                      pages={m.table.pages}
                      total={m.table.total}
                      busy={thinking}
                      className="mt-1 flex items-center justify-between gap-2 text-xs text-mute"
                      onPage={(p) => void submit(`${m.table!.kind} page ${p}`)}
                    />
                  </div>
                )}
                {m.report && <ReportView report={m.report} />}
                {m.note && <p className="mt-2 text-xs text-mute">{m.note}</p>}
                {m.suggestions && (
                  <ul className="mt-2 space-y-1.5">
                    {m.suggestions.map((sg) => (
                      <li key={sg.label + sg.command}>
                        <button
                          onClick={() => {
                            if (sg.mode === 'run') return void submit(sg.command)
                            // Editing a command that is already waiting for the button sends that card back, so a stray yes cannot confirm the old terms.
                            const waiting = waitingProposal()
                            if (waiting) {
                              chat.finish(waiting.id, { state: 'cancelled', note: 'Sent back for editing. Nothing was sent.' })
                              plans.current.delete(waiting.id)
                            }
                            insert(sg.command)
                          }}
                          disabled={thinking}
                          className="press w-full rounded-lg border border-control bg-raised px-3 py-2 text-left hover:bg-panel disabled:opacity-50"
                        >
                          <span className="block text-xs font-semibold">{sg.label}</span>
                          <span className="num mt-0.5 block break-words text-xs">{sg.command}</span>
                          <span className="mt-0.5 block text-xs text-mute">{sg.why}</span>
                          <span className="mt-0.5 block text-[11px] font-semibold text-brand">{sg.mode === 'run' ? 'Review the exact terms' : 'Put it in the box and edit'}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Bubble>
            )
          }
          if (m.kind === 'grant') {
            return (
              <Bubble key={m.id}>
                <div className="flex items-center gap-2 text-base font-semibold">
                  <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" /> Allow the agent to act for you?
                </div>
                <p className="mt-1 text-xs text-mute">You do this once. After that, commands inside your limits do not ask for permission again. Your wallet still signs every transaction.</p>
                {m.open ? (
                  <div className="mt-3">
                    <GrantForm initial={s.agent.granted ? s.agent : DEFAULT_AGENT} onGrant={(p) => onGrant(p, m.pending, m.id)} />
                  </div>
                ) : (
                  <p className="mt-2 text-xs font-semibold text-up">Granted.</p>
                )}
              </Bubble>
            )
          }
          if (m.kind === 'strategy') {
            const sid = m.strategy.id
            return (
              <div key={m.id} className="sm:pl-6">
                <ErrorBoundary widget="This strategy card">
                <StrategyCard
                  strategy={m.strategy}
                  lang={m.lang}
                  phase={m.phase}
                  live={strat.all.find((x) => x.id === sid)}
                  env={stratEnv}
                  items={strat.items}
                  fees={stratEnv.fees}
                  slippagePct={s.slippageBps / 100}
                  busy={runner.busy.has(sid)}
                  onActivate={() => {
                    // A card that outlived its saved copy (cleared storage, another browser) is saved again from the card first.
                    if (!strat.store.get(sid)) strat.store.upsert(m.strategy)
                    void runner.activate(sid)
                  }}
                  onEdit={() => openInBuilder(strat.store.get(sid) ?? m.strategy)}
                  onShowActive={() => setView('builder')}
                  onPause={() => void runner.stop(sid, 'pause')}
                  onCancel={() => void runner.stop(sid, 'cancel')}
                  onFix={onFix}
                />
                </ErrorBoundary>
              </div>
            )
          }
          return <ConfirmCard key={m.id} m={m} network={network} symbols={symbols} onConfirm={() => void confirmLatest(m.lang)} onCancel={() => cancelLatest(m.lang)} onEdit={() => edit(m)} />
        })}

        {thinking && (
          <Bubble>
            {streamText ? (
              <div aria-live="off">
                <Markdown text={streamText} />
                <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 bg-ink" aria-hidden="true" />
              </div>
            ) : (
              <div className="flex items-center gap-2 text-mute" role="status">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Checking live data...
              </div>
            )}
          </Bubble>
        )}
      </div>

        <div className="shrink-0 border-t border-white/50 px-3 pb-3 pt-2 dark:border-white/10 sm:px-4">
          {chips.length > 0 && recorder.state === 'idle' && (
            <div className="-mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Suggestions">
              {chips.map((c) => (
                <button key={c.label + c.command} onClick={() => void submit(c.command, { display: c.label })} disabled={thinking} className="press min-h-[36px] shrink-0 whitespace-nowrap rounded-full border border-white/70 bg-panel/90 px-3.5 text-xs font-semibold shadow-card hover:bg-panel disabled:opacity-50 dark:border-white/10">
                  {c.label}
                </button>
              ))}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit(input)
            }}
          >
            <label className="sr-only" htmlFor="agent-command">
              Describe a strategy or type a command
            </label>
            <div className="flex items-end gap-1.5 rounded-2xl border border-white/80 bg-panel p-1.5 shadow-card focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[rgb(var(--ring))] dark:border-white/10">
              {recorder.state === 'recording' ? (
                <div className="flex min-h-[40px] min-w-0 flex-1 items-center gap-3 px-2.5 text-sm" role="status">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-down" aria-hidden="true" />
                  <span className="num font-semibold">Listening {clock(recorder.seconds)}</span>
                  <span className="hidden truncate text-mute sm:inline">Tap the square to send, or X to discard</span>
                </div>
              ) : recorder.state === 'sending' ? (
                <div className="flex min-h-[40px] min-w-0 flex-1 items-center gap-2 px-2.5 text-sm text-mute" role="status">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Turning your voice into text...
                </div>
              ) : (
                <textarea
                  id="agent-command"
                  ref={inputRef}
                  rows={1}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value)
                    e.currentTarget.style.height = 'auto'
                    e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 128)}px`
                  }}
                  onKeyDown={onKey}
                  placeholder="Ask or describe a trade"
                  autoComplete="off"
                  className="max-h-32 min-h-[40px] min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2 text-sm text-ink outline-none placeholder:text-mute"
                />
              )}
              {recorder.state === 'recording' ? (
                <>
                  <button type="button" onClick={recorder.cancel} aria-label="Discard the recording" className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-raised hover:bg-raised/70">
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button type="button" onClick={recorder.stop} aria-label="Stop and send" className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-ink hover:brightness-110">
                    <Square className="h-4 w-4 fill-current" aria-hidden="true" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void recorder.start()}
                    disabled={!voiceOn || thinking || recorder.state === 'sending'}
                    aria-label="Speak your request"
                    title={voiceOn ? 'Speak your request' : 'Voice input is not set up on this backend'}
                    className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-raised hover:bg-raised/70 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Mic className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button type="submit" disabled={!input.trim() || thinking || recorder.state === 'sending'} aria-label="Send" className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40">
                    {thinking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="h-5 w-5" aria-hidden="true" />}
                  </button>
                </>
              )}
            </div>
            <p className="mt-1.5 hidden text-[11px] text-mute sm:block">Enter sends, Shift and Enter adds a line. A spoken request becomes text and is reviewed like a typed one.</p>
          </form>
        </div>
      </section>
      )}

      {/* Right column: one frosted card with two sections (permission and commands). Voice lives in the chat header. It fits the height of the chat, so it never scrolls. */}
      <aside className={clsx('min-h-0 min-w-0', view === 'options' ? 'block' : 'hidden lg:block')} aria-label="Permission and commands">
        <div className="glass thin-scroll flex h-full min-h-0 flex-col overflow-y-auto rounded-[28px]">
          {view === 'options' && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/50 px-4 py-2 dark:border-white/10 lg:hidden">
              <ViewToggle view={view} onChange={setView} />
            </div>
          )}
          <PermissionSummary spent={spent} onEdit={() => setPanel('permission')} onReset={() => setSpent(0)} />
          <CommandsCard groups={COMMANDS} onPick={insert} onAll={() => setPanel('commands')} />
          {modelOn && <ShareAccountToggle on={shareAccount} onChange={setShareAccount} />}
          <section className="shrink-0 border-t border-line/70 px-5 py-4" aria-label="How the agent stays safe">
            <h2 className="flex items-center gap-2.5 text-base font-semibold">
              <SideIcon>
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </SideIcon>
              Always in your hands
            </h2>
            <ul className="mt-2.5 space-y-1.5 text-xs leading-relaxed text-mute">
              <li>Your wallet signs every transaction. The agent never holds keys.</li>
              <li>Every action is read back with exact amounts, prices and fees first.</li>
              <li>Speech only becomes text: a trade still needs the card and your tap.</li>
            </ul>
          </section>
        </div>
      </aside>

      <Modal open={panel === 'permission'} onClose={() => setPanel(null)} title="Permission and limits">
        <PermissionPanel spent={spent} onReset={() => setSpent(0)} />
        <ul className="mt-4 space-y-1.5 text-xs text-mute">
          <li>Your wallet signs every transaction. The agent never holds keys.</li>
          <li>Every action is read back with exact amounts, prices and fees first.</li>
          <li>A plan older than a minute is rebuilt and shown again.</li>
          <li>It uses your slippage and expiry settings and the same checks as the order forms.</li>
        </ul>
      </Modal>
      <Modal open={panel === 'commands'} onClose={() => setPanel(null)} title="Commands">
        <p className="mb-3 text-xs text-mute">Tap one to put it in the box. Change the numbers, then send.</p>
        <CommandList groups={COMMANDS} onPick={insert} />
      </Modal>
    </div>
  )
}

/** The grouped command examples, as a list of groups. Used in the phone's Commands sheet. */
function CommandList({ groups, onPick }: { groups: { group: string; items: string[] }[]; onPick: (command: string) => void }) {
  return (
    <div className="divide-y divide-line overflow-hidden rounded-xl border border-line">
      {groups.map((g, i) => (
        <details key={g.group} open={i === 0} className="group">
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between px-3 text-sm font-semibold hover:bg-raised">
            {g.group}
            <span className="num text-xs font-normal text-mute group-open:hidden">{g.items.length}</span>
          </summary>
          <ul className="space-y-1.5 px-2 pb-2">
            {g.items.map((c) => (
              <li key={c}>
                <button onClick={() => onPick(c)} className="num min-h-[40px] w-full rounded-lg border border-line bg-raised px-2.5 text-left text-xs hover:border-control">
                  {c}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  )
}

/** A small rounded tile for a section's icon. */
function SideIcon({ children }: { children: ReactNode }) {
  return <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-raised text-ink">{children}</span>
}

/** The side column's command section: pick a group with one tap, tap a command to put it in the box. The full list opens in a sheet. */
const CHANGE_IT: Record<Lang, { label: string; why: string }> = {
  en: { label: 'Not quite? Change it', why: 'Put the command in the box and edit it' },
  bn: { label: 'ঠিক হয়নি? বদলান', why: 'কমান্ডটি বক্সে নিয়ে সম্পাদনা করুন' },
  banglish: { label: 'Thik hoyni? Bodlan', why: 'Command ta box e niye edit korun' },
  hi: { label: 'Sahi nahi? Badlein', why: 'Command ko box mein rakhkar badlein' },
  hinglish: { label: 'Sahi nahi? Badlein', why: 'Command ko box mein rakhkar badlein' },
}

/**
 * The correction offered with "I read that as: ...": one button that puts the understood command in the box, so a wrong number or
 * token is fixed by editing it, not by explaining again. The card below it still waits for the confirm button.
 */
function understood(command: string, lang: Lang): { suggestions: Suggestion[] } {
  const t = CHANGE_IT[lang] ?? CHANGE_IT.en
  return { suggestions: [{ label: t.label, command, why: t.why, mode: 'fill' }] }
}

/** One switch for the account snapshot the optional chat model may see. Shown only when the operator's model is on. */
function ShareAccountToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <section className="shrink-0 border-t border-line/70 px-5 py-4" aria-label="What the chat model may see">
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[rgb(var(--fg))]" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold">Let the chat model see my holdings</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-mute">Token symbols with rounded amounts, how many orders and DCA plans are open, and your last command. It helps with wording like "sell what I have". Never your address or prices, and only for messages the built-in rules cannot read.</span>
        </span>
      </label>
    </section>
  )
}

function CommandsCard({ groups, onPick, onAll }: { groups: { group: string; items: string[] }[]; onPick: (command: string) => void; onAll: () => void }) {
  const [open, setOpen] = useState(0)
  const g = groups[Math.min(open, groups.length - 1)]
  const total = groups.reduce((n, x) => n + x.items.length, 0)
  return (
    <section className="flex shrink-0 grow flex-col border-t border-line/70 px-5 py-4" aria-label="Commands">
      <h2 className="flex items-center gap-2.5 text-base font-semibold">
        <SideIcon>
          <TerminalSquare className="h-4 w-4" aria-hidden="true" />
        </SideIcon>
        Commands
      </h2>
      <p className="mb-2.5 mt-1.5 text-xs text-mute">Tap one to put it in the box, change the numbers, then send.</p>
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Command groups">
        {groups.map((x, i) => (
          <button
            key={x.group}
            role="tab"
            aria-selected={i === open}
            onClick={() => setOpen(i)}
            className={clsx('press min-h-[32px] rounded-full px-3 text-xs font-semibold', i === open ? 'bg-accent text-accent-ink' : 'bg-raised/80 text-ink hover:bg-raised')}
          >
            {x.group}
          </button>
        ))}
      </div>
      <ul className="mt-2.5 min-h-0 flex-1 space-y-1.5 overflow-hidden">
        {g.items.slice(0, 5).map((c, i) => (
          <li key={c} className={clsx(i >= 3 && '[@media(max-height:880px)]:hidden', i >= 4 && '[@media(max-height:980px)]:hidden')}>
            <button onClick={() => onPick(c)} title={c} className="press group flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl bg-raised/70 px-3 py-1.5 text-left hover:bg-raised">
              <span className="num line-clamp-2 text-xs leading-snug">{c}</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-mute group-hover:text-ink" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <button onClick={onAll} className="press mt-2 min-h-[36px] shrink-0 self-start rounded-full px-1 text-xs font-semibold underline underline-offset-2 hover:text-mute">
        All commands ({total})
      </button>
    </section>
  )
}

/** The side column's permission section: the grant at a glance, with Edit and Revoke. The full form opens in a sheet. */
function PermissionSummary({ spent, onEdit, onReset }: { spent: number; onEdit: () => void; onReset: () => void }) {
  const s = useSettings()
  const p = s.agent
  const active = isGrantActive(p, useNowSeconds(10_000) * 1000)
  const used = p.dailyLimit > 0 ? Math.min(100, (spent / p.dailyLimit) * 100) : 0
  const stat = (k: string, v: string) => (
    <div className="min-w-0 rounded-2xl bg-raised/60 px-3 py-2">
      <div className="text-[11px] text-mute">{k}</div>
      <div className="num truncate text-sm font-semibold" title={v}>
        {v}
      </div>
    </div>
  )
  return (
    <section className="shrink-0 px-5 py-4" aria-label="Permission">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2.5 text-base font-semibold">
          <SideIcon>
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </SideIcon>
          Permission
        </h2>
        <Badge tone={active ? 'up' : p.granted ? 'down' : 'mute'}>{active ? 'Granted' : p.granted ? 'Expired' : 'Not granted'}</Badge>
      </div>
      {active ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {stat('Largest command', `${p.maxPerCommand} USDC`)}
            {stat('Largest per day', `${p.dailyLimit} USDC`)}
            {stat('Before running', p.mode === 'auto' ? 'Inside limits' : 'Ask me first')}
            {stat('Until', p.expiresAt ? new Date(p.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'I revoke it')}
          </div>
          <div className="mt-3">
            <div className="mb-1 flex items-baseline justify-between text-xs">
              <span className="text-mute">Used today</span>
              <span className="num font-semibold">
                {spent.toLocaleString(undefined, { maximumFractionDigits: 2 })} of {p.dailyLimit} USDC
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-raised" role="img" aria-label={`${Math.round(used)} percent of today's limit used`}>
              <div className="h-full rounded-full bg-accent" style={{ width: `${used}%` }} />
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button className="min-h-[38px] flex-1 text-xs" onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
            </Button>
            <Button variant="danger" className="min-h-[38px] flex-1 text-xs" onClick={() => s.setAgent({ ...p, granted: false })}>
              Revoke
            </Button>
            <button
              aria-label="Reset today's usage"
              title="Reset today's usage"
              className="press grid h-[38px] w-[38px] shrink-0 place-items-center rounded-full bg-raised/80 text-mute hover:text-ink"
              onClick={() => {
                localStorage.removeItem('lumarc-agent-usage-v1')
                onReset()
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-2.5 text-xs leading-relaxed text-mute">Grant it once with limits you choose. Until then the agent can explain, look things up and prepare proposals, but it cannot act.</p>
          <Button variant="primary" className="mt-3 min-h-[44px] w-full" onClick={onEdit}>
            Set up permission
          </Button>
        </>
      )}
    </section>
  )
}

/** The order confirmation card: the exact terms, the fee breakdown, any small-order warning, and the two buttons that matter. */
function ConfirmCard({ m, network, symbols, onConfirm, onCancel, onEdit }: { m: ConfirmMsg; network: NetworkConfig; symbols: string[]; onConfirm: () => void; onCancel: () => void; onEdit: () => void }) {
  const tag = STATE_TAG[m.state]
  const view = describeIntent(m.intent, symbols)
  const fees = m.plan.fees
  const lang = m.lang
  return (
    <Bubble>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{m.plan.title}</h3>
        <Badge tone={tag.tone}>{tag.label}</Badge>
      </div>
      {m.state === 'waiting' && <p className="mt-0.5 text-xs text-mute">{tr(lang, 'proposalNote')}</p>}
      {m.note && <p className="mt-1 text-xs font-semibold text-warn">{m.note}</p>}

      <div className="mt-2.5">
        <div className="mb-1 text-xs font-semibold">{tr(lang, 'reviewTitle')}</div>
        <Fields fields={m.plan.lines} />
      </div>

      {fees && (
        <div className="mt-2.5">
          <div className="mb-1 text-xs font-semibold">{tr(lang, 'feeBreakdown')}</div>
          <Fields
            dense
            fields={[
              [tr(lang, 'protocolFee'), fees.protocol],
              [tr(lang, 'flatFee'), fees.flat],
              ...(fees.keeperBps > 0 ? ([['Keeper fee', pct(fees.keeperBps)]] as [string, string][]) : []),
              [tr(lang, 'totalFees'), fees.total],
            ]}
          />
        </div>
      )}
      {fees?.small && m.state === 'waiting' && (
        <p className="mt-2 rounded-lg border border-warn/60 bg-raised px-3 py-2 text-xs font-semibold" role="alert">
          {tr(lang, 'smallOrder', { pct: pct(fees.totalBps), slip: pct(fees.slippageBps) })}
        </p>
      )}

      {view && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-mute">How I read your request</summary>
          <div className="mt-1.5">
            <Fields fields={view.fields} dense />
          </div>
        </details>
      )}

      {m.plan.warnings.length > 0 && m.state === 'waiting' && (
        <ul className="mt-2 space-y-1 rounded-lg border border-line bg-raised p-2.5 text-xs text-mute">
          {m.plan.warnings.map((w) => (
            <li key={w} className="flex gap-2">
              <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warn" aria-hidden="true" />
              {w}
            </li>
          ))}
        </ul>
      )}

      {m.state === 'waiting' && (
        <div className="mt-2 rounded-lg border border-line bg-raised p-2.5 text-xs" data-testid="wallet-prompt">
          <div className="font-semibold">Your wallet will ask: {walletPrompt(m.plan).headline}</div>
          <p className="mt-0.5 text-mute">{walletPrompt(m.plan).detail}</p>
        </div>
      )}

      {m.state === 'waiting' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" className="min-h-[44px] min-w-[10rem] flex-1" onClick={onConfirm}>
            {tr(lang, 'confirmSign')}
          </Button>
          <Button className="min-h-[44px]" onClick={onEdit}>
            <Pencil className="h-4 w-4" aria-hidden="true" /> {tr(lang, 'edit')}
          </Button>
          <Button className="min-h-[44px]" onClick={onCancel}>
            {tr(lang, 'cancel')}
          </Button>
        </div>
      )}
      {m.state === 'running' && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-raised px-3 py-2 text-xs font-semibold" role="status">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          <span>
            {m.auto ? 'Running inside your limits. ' : ''}
            {m.progress}
          </span>
        </div>
      )}
      {m.state === 'done' && m.result && (
        <div className="mt-3 space-y-1 rounded-lg border border-line bg-raised p-2.5 text-xs">
          <div className="font-semibold text-up">{m.result.summary}</div>
          {m.result.hashes.map((h) => (
            <a key={h} href={buildTxExplorerUrl(network.chainId, h)} target="_blank" rel="noopener noreferrer" className="num flex items-center gap-1 underline underline-offset-2">
              {h.slice(0, 10)}...{h.slice(-6)} <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ))}
        </div>
      )}
      {m.state === 'failed' && (
        <div className="mt-3 space-y-2">
          <div className="rounded-lg border border-down/50 bg-raised p-2.5 text-xs font-semibold text-down" role="alert">
            Nothing was completed: {m.error}
          </div>
          <Button onClick={onEdit}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> Edit and try again
          </Button>
        </div>
      )}
      {m.state === 'cancelled' && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-mute">
          <span>{m.note ?? tr(lang, 'cancelled')}</span>
          <button onClick={onEdit} className="min-h-[32px] font-semibold text-ink underline underline-offset-2">
            Use this command again
          </button>
        </div>
      )}
    </Bubble>
  )
}

function PermissionPanel({ spent, onReset }: { spent: number; onReset: () => void }) {
  const s = useSettings()
  const p = s.agent
  const active = isGrantActive(p, useNowSeconds(10_000) * 1000)
  const [editing, setEditing] = useState(false)

  const row = (k: string, v: string) => (
    <div className="flex items-center justify-between gap-3 border-b border-line py-2 text-xs last:border-b-0">
      <span className="text-mute">{k}</span>
      <span className="num text-right font-semibold">{v}</span>
    </div>
  )

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" /> Permission
        </h2>
        <Badge tone={active ? 'up' : p.granted ? 'down' : 'mute'}>{active ? 'Granted' : p.granted ? 'Expired' : 'Not granted'}</Badge>
      </div>

      {active && !editing ? (
        <>
          <div className="rounded-lg border border-line px-3">
            {row('Until', p.expiresAt ? new Date(p.expiresAt).toLocaleString() : 'You revoke it')}
            {row('Before running', p.mode === 'auto' ? 'Run inside limits' : 'Ask "is this exact?"')}
            {row('Largest command', `${p.maxPerCommand} USDC`)}
            {row('Largest per day', `${p.dailyLimit} USDC`)}
            {row('Used today', `${spent.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC`)}
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-raised" role="img" aria-label={`${Math.round(p.dailyLimit > 0 ? Math.min(100, (spent / p.dailyLimit) * 100) : 0)} percent of today's limit used`}>
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, p.dailyLimit > 0 ? (spent / p.dailyLimit) * 100 : 0)}%` }} />
          </div>
          <div className="mt-3 flex gap-2">
            <Button className="flex-1" onClick={() => setEditing(true)}>
              Change
            </Button>
            <Button variant="danger" className="flex-1" onClick={() => s.setAgent({ ...p, granted: false })}>
              Revoke
            </Button>
          </div>
          <button
            className="mt-2 min-h-[32px] text-xs font-semibold underline underline-offset-2"
            onClick={() => {
              localStorage.removeItem('lumarc-agent-usage-v1')
              onReset()
            }}
          >
            Reset today's usage
          </button>
        </>
      ) : (
        <>
          <p className="mb-3 text-xs text-mute">Grant it once. It keeps working inside the limits you set, until it expires or you revoke it.</p>
          <GrantForm
            initial={p.granted ? p : DEFAULT_AGENT}
            onGrant={(next) => {
              s.setAgent(next)
              setEditing(false)
            }}
          />
        </>
      )}
    </div>
  )
}

