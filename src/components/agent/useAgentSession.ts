/**
 * Everything the Agent does, shared by its page and the side panel: the conversation, the plans waiting for the button, the
 * strategies and the voice. One instance runs for the whole visit (AgentHost.tsx), so a proposal made on one page can still be
 * confirmed after moving to another. The views only draw what this returns.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatUnits } from 'viem'
import type { NetworkConfig } from '@/trading/networks'
import { useTokenList } from '@/trading/tokens'
import { useBackendHealth } from '@/trading/hooks'
import { DcaStatus, OrderType, Side, Status } from '@/trading/types'
import { useSettings } from '@/trading/settings'
import { navigate, pagePath } from '@/lib/route'
import { parseOnchainError } from '@/trading/tx'
import { isReadOnly, parseCommand, type Intent } from '@/trading/agent/parser'
import { describeIntent } from '@/trading/agent/summary'
import { takeAgentPrefill } from '@/trading/agent/prefill'
import { canonicalizeIntent, didYouMean, interpretChat, mergeFollowUp, refineStrict, startsWithCommandWord, type ChatContext, type ChatResult, type Suggestion } from '@/trading/agent/chat'
import { askAgentModelStream } from '@/trading/agent/llm'
import type { AiMeta, AiPrefill } from '@/trading/agent/context'
import { asksForExplanation, isExactCommand } from '@/trading/agent/routing'
import { useShareAccount } from '@/trading/agent/shareAccount'
import { useAgentEngine, type Plan } from '@/trading/agent/engine'
import { detectLanguage, readLookup, tr, type Lang } from '@/trading/agent/lang'
import { applyFormat, executionSteps, extractFormat, type FormattableAnswer, type OutputFormat } from '@/trading/agent/formats'
import { readMarketLookup } from '@/trading/agent/marketIntent'
import { useMainnetBoard } from '@/trading/markets'
import { afterFor, chipsAfter, type After } from '@/trading/agent/chips'
import { contextOf, sinceMark, type Chip, type Msg, type TableData } from '@/trading/agent/messages'
import { useChat } from '@/trading/agent/chatStore'
import { exitCommand, forgetExit, loadExits } from '@/trading/agent/pendingExits'
import { toInputString } from '@/trading/math'
import { speak, speechSupported, transcribeClip, useRecorder, useVoiceMute, voiceLanguageHint, type RecorderError } from '@/trading/agent/voice'
import { addSpent, gateCommand, isGrantActive, loadSpentToday, type AgentPermission } from '@/trading/agent-permission'
import { looksLikeStrategy, proposeStrategy, type NlContext, type Proposal } from '@/trading/agent/strategyNl'
import { validateStrategy, type Strategy } from '@/trading/agent/strategy'
import { useStrategies } from '@/trading/agent/strategyStore'
import { useStrategyEnv } from '@/trading/agent/useStrategyEnv'
import { useStrategyRunner } from '@/trading/agent/useStrategyRunner'
import type { Check } from '@/trading/agent/strategyChecks'
import type { ReportData } from '@/trading/report'
import { safeText } from '@/lib/safeText'
import { useBridgeDrawer } from '../BridgeDrawer'
import { useModelContext } from './useModelContext'

export type ConfirmMsg = Extract<Msg, { kind: 'confirm' }>
export type AgentView = 'chat' | 'builder' | 'history'
export type AgentSheet = 'permission' | 'commands' | 'options' | null
export type AgentSession = ReturnType<typeof useAgentSession>

const YES = /^(y|yes|yep|yeah|confirm|confirmed|ok|okay|do it|go|go ahead|haan|ha|hya|hyan|haa|theek hai|हाँ|हां|जी|ठीक है|হ্যাঁ|হ্যা|হাঁ|ঠিক আছে)$/i
const NO = /^(n|no|nope|cancel|stop|abort|na|nah|nahin|nahi|না|नहीं|नही|रद्द)$/i
const STALE_MS = 60_000
const MODEL_TIMEOUT_MS = 45_000

const VIEW_KEY = 'tactora-agent-view'
const DRAFT_KEY = 'tactora-strategy-draft'
const MARK_KEY = 'tactora-agent-new-chat'

const readView = (): AgentView => {
  try {
    const v = sessionStorage.getItem(VIEW_KEY)
    return v === 'builder' || v === 'history' ? v : 'chat'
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

/** Where "New chat" was pressed, per wallet. Only this browser hides the earlier messages; nothing is deleted. */
const readMarks = (): Record<string, string> => {
  try {
    const v = JSON.parse(localStorage.getItem(MARK_KEY) ?? '{}') as unknown
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
  } catch {
    return {}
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

/** `onPage`: the full Agent page is showing, not the side panel (or nothing). */
export function useAgentSession(network: NetworkConfig, onPage: boolean) {
  const s = useSettings()
  const { setPage } = s
  const engine = useAgentEngine(network)
  const tokens = useTokenList(network).tokens
  const context = useModelContext(network)
  const { account, accountForModel, pageForModel } = context
  const health = useBackendHealth()
  const chat = useChat()
  const drawer = useBridgeDrawer()
  const modelOn = health.data?.agentChat?.enabled === true
  const [input, setInput] = useState('')
  const [thinking, setThinking] = useState(false)
  const [spent, setSpent] = useState(() => loadSpentToday())
  const [sheet, setSheet] = useState<AgentSheet>(null)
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
  // While the model is writing, the send button becomes a stop button.
  const [stoppable, setStoppable] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const stopped = useRef(false)
  const [shareAccount, setShareAccount] = useShareAccount()
  const lastCommand = useRef<string | null>(null)
  const [muted, setMuted] = useVoiceMute()
  const mutedRef = useRef(muted)
  const langRef = useRef<Lang>('en')
  useEffect(() => {
    mutedRef.current = muted
  }, [muted])
  const plans = useRef(new Map<string, Plan>())
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // "New chat": the messages before the mark stay in the thread but are not shown, and the model does not see them.
  const who = chat.address ?? 'guest'
  const [marks, setMarks] = useState(readMarks)
  const mark = marks[who] ?? null
  const messages = useMemo(() => sinceMark(chat.messages, mark), [chat.messages, mark])
  const hidden = chat.messages.length - messages.length
  const saveMark = useCallback(
    (id: string | null) => {
      setMarks((m) => {
        const next = { ...m }
        if (id) next[who] = id
        else delete next[who]
        try {
          localStorage.setItem(MARK_KEY, JSON.stringify(next))
        } catch {
          /* private mode: the new chat lasts until the page is reloaded */
        }
        return next
      })
    },
    [who],
  )

  const sample = tokens[0]?.symbol ?? 'cirBTC'
  // The prompt examples talk about ETH when the list has it, and about the first listed token otherwise.
  const example = tokens.find((t) => /^[wt]?eth$/i.test(t.symbol))?.symbol ?? sample

  // Opening the Agent loads this wallet's conversation. The page also asks for the sign-in once if there is none yet; the side
  // panel never opens the wallet by itself.
  const { open } = chat
  useEffect(() => {
    open(onPage)
  }, [open, chat.address, onPage])

  // A command handed over from another page (the landing page) waits in the box.
  useEffect(() => {
    if (!onPage) return
    const prefill = takeAgentPrefill()
    if (!prefill) return
    setInput(prefill)
    setView('chat')
  }, [onPage, setView])

  // What the built-in rules may look at: symbols, oracle prices and what the wallet holds. What the AI is told is built
  // separately (useModelContext), and only when a question goes to it.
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

  // A bracket's entry may fill while the Agent is closed. When it has, offer the take-profit and stop-loss as one OCO order for exactly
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

  const commands = useMemo(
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
    (text: string, extra: { lines?: [string, string][]; linesTitle?: string; tone?: 'error'; suggestions?: Suggestion[]; table?: TableData; report?: ReportData; note?: string; chips?: Chip[]; spoken?: string; ai?: AiMeta } = {}) => {
      const { spoken, ...rest } = extra
      const id = push({ role: 'agent', kind: 'text', text, ...rest })
      // Unmuted, the agent reads its reply aloud; a table is summed up in one sentence (`spoken`), never read row by row.
      if (!mutedRef.current) speak(spoken ?? text, langRef.current)
      return id
    },
    [push],
  )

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

  /** The builder lives on the Agent page: from the side panel this opens it. */
  const showBuilder = useCallback(() => {
    setView('builder')
    if (!onPage) setPage('agent')
  }, [setView, onPage, setPage])

  /** Opens a saved strategy in the builder. A strategy whose confirmation was just closed is a draft again, whatever the list says for a moment. */
  const openInBuilder = useCallback(
    (st: Strategy) => {
      setDraft(st.status === 'pending' ? { ...st, status: 'draft' } : st)
      showBuilder()
    },
    [setDraft, showBuilder],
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
      if (what === 'list') return showBuilder()
      const latest = [...sinceMark(chat.snapshot(), mark)].reverse().find((m): m is Extract<Msg, { kind: 'strategy' }> => m.role === 'agent' && m.kind === 'strategy')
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
    [chat, mark, strat.store, say, showBuilder, openInBuilder, runner],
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

  const dropProposal = (id: string, note: string) => {
    chat.finish(id, { state: 'cancelled', note })
    plans.current.delete(id)
  }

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

  const focusInput = () => requestAnimationFrame(() => inputRef.current?.focus())

  /** Puts a strategy's command back in the composer so its numbers can be changed. A waiting proposal is dropped. */
  const edit = useCallback(
    (m: ConfirmMsg) => {
      const sid = runner.strategyOf(m.id)
      if (m.state === 'waiting') dropProposal(m.id, 'Sent back for editing. Nothing was sent.')
      // The card of a strategy is edited in the builder, where every rule has its own field.
      const saved = sid ? strat.store.get(sid) : undefined
      if (saved) return openInBuilder(saved)
      setInput(m.command)
      setSheet(null)
      focusInput()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat, runner, strat.store, openInBuilder],
  )

  /** A command picked from the list, or from a suggestion, goes into the box to be checked and changed. */
  const insert = useCallback(
    (command: string) => {
      setInput(command)
      setSheet(null)
      setView('chat')
      focusInput()
    },
    [setView],
  )

  /** A suggestion that only fills the box first sends back a waiting card, so a stray "yes" cannot confirm the old terms. */
  const fillSuggestion = (command: string) => {
    const waiting = waitingProposal()
    if (waiting) dropProposal(waiting.id, 'Sent back for editing. Nothing was sent.')
    insert(command)
  }

  /** Draws an answer in the format asked for (or its own default). The data is the engine's; a format only rearranges it. */
  const showAnswer = useCallback(
    (intent: Intent, answer: FormattableAnswer, lang: Lang, lead?: string, format: OutputFormat | null = null, ai?: AiMeta) => {
      const a = applyFormat(answer, format)
      const after: After = afterFor(intent)
      const table = a.table ? { head: a.table.head, rows: a.table.rows, page: a.table.page, pages: a.table.pages, total: a.table.total, kind: a.table.kind } : undefined
      const chips = chipsAfter(after, lang, { symbol: 'token' in intent ? intent.token : undefined, page: table?.page, pages: table?.pages })
      const spoken = a.spoken && !table ? a.spoken : table ? [tr(lang, 'spokenTable', { count: table.rows.length, total: table.total, page: table.page, pages: table.pages }), a.spoken].filter(Boolean).join(' ') : a.lines.length ? [a.text, ...a.lines.slice(0, 4).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('. ') : (format ? a.spoken : undefined)
      say([lead, a.text].filter(Boolean).join('\n'), { lines: a.lines.length ? a.lines : undefined, table, report: a.report, note: a.note, chips, spoken, ai })
    },
    [say],
  )

  const answerReadOnly = useCallback(
    async (intent: Intent, lang: Lang, lead?: string, format: OutputFormat | null = null, ai?: AiMeta) => {
      setThinking(true)
      try {
        const a = await engine.answer(intent, lang)
        lastAnswer.current = { a, intent }
        showAnswer(intent, a, lang, lead, format, ai)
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
      const shown = (opts.display ?? original).trim()
      const lang = detectLanguage(shown)
      setLastLang(lang)
      langRef.current = lang
      push(opts.voice ? { role: 'user', text: shown, voice: true } : { role: 'user', text: shown })
      // With the AI on, questions and anything the rules could only answer in words go to it; typed commands, buttons and plain
      // trade or look-up sentences stay with the rules, which are exact and free. The rules also stand in when the AI fails.
      const explaining = modelOn && !isExactCommand(text) && asksForExplanation(text)

      // Only the button signs. A "yes" that came from the microphone is explained, not obeyed. With nothing waiting, the AI reads
      // it as part of the conversation.
      const yes = YES.test(text)
      if (yes && (waitingProposal() || !modelOn)) return void (opts.voice ? say(tr(lang, 'voiceConfirm')) : await confirmLatest(lang))
      if (NO.test(text) && (waitingProposal() || !modelOn)) return cancelLatest(lang)
      if (fx.reformatLast) {
        const last = lastAnswer.current
        if (!last) return void say('There is no earlier answer to show another way yet. Ask for something first, for example "markets" or "balance", then say "as a table" or "as json".', { chips: chipsAfter('idle', lang) })
        return void showAnswer(last.intent, last.a, lang, undefined, fx.format)
      }

      // Words about the saved strategies themselves: "my strategies", "pause strategy", "edit strategy".
      const control = strategyControl(text)
      if (control) return void (await controlStrategy(control, lang))

      // 1. The strict grammar. 2. A look-up in any supported language. 3. Plain wording, read by fixed rules (free). 4. The AI.
      // Every action ends in the same place: one command of the grammar, a readback, a wallet signature.
      let intent: Intent | null = null
      let source = text
      let lead: string | undefined
      let aiNote = ''
      let ai: AiMeta | undefined
      // What the rules would answer in words: shown when the AI is off, kept in case it does not answer.
      let fallback: Extract<ChatResult, { kind: 'reply' }> | null = null
      const strict = parseCommand(text)
      const asked = askedAbout.current
      askedAbout.current = null
      if (asked && !explaining) {
        const joined = mergeFollowUp(asked, text)
        const more = joined ? interpretChat(joined, chatCtx) : null
        if (joined && more?.kind === 'reply' && more.asks && !modelOn) {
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
      if (!explaining && (!strict.ok || strict.intent.kind === 'swap' || strict.intent.kind === 'limit') && looksLikeStrategy(text)) {
        const prop = proposeStrategy(text, nlCtx)
        if (prop?.kind === 'proposal') return void offerStrategy(prop)
        if (prop?.kind === 'error' && !strict.ok) return void say(prop.message, { tone: 'error', chips: chipsAfter('error', lang) })
      }
      if (strict.ok && !explaining) {
        // "sell all eth at 3500" or "buy 5 usdc of btc every day for 10 days" is a plain swap to the strict grammar, which drops the rest.
        // The fixed rules read the whole sentence: they give the limit, stop or DCA command, or ask for what is missing.
        const fuller = refineStrict(text, strict.intent, chatCtx)
        if (fuller?.kind === 'reply') {
          if (!modelOn) {
            askedAbout.current = fuller.asks ? text : null
            return void say(fuller.text, { suggestions: fuller.suggestions?.length ? fuller.suggestions : undefined, chips: chipsAfter('idle', lang) })
          }
          fallback = fuller
        } else {
          const fuller2 = fuller?.kind === 'command' ? parseCommand(fuller.command) : null
          if (fuller?.kind === 'command' && fuller2?.ok) {
            intent = fuller2.intent
            source = fuller.command
            say(fuller.note, understood(fuller.command, lang))
          } else intent = canonicalizeIntent(strict.intent, chatCtx.tokens)
        }
      } else {
        const look = explaining ? null : (readMarketLookup(text, marketTokens) ?? readLookup(text, symbols))
        if (look) intent = look
        else {
          const rules = interpretChat(text, chatCtx)
          if (rules.kind === 'reply') {
            if (!modelOn) {
              askedAbout.current = rules.asks ? text : null
              const body = lang !== 'en' ? `${rules.text}\n\n${tr(lang, 'modelOff')}` : rules.text
              return void say(body, { suggestions: rules.suggestions?.length ? rules.suggestions : undefined, chips: chipsAfter('idle', lang) })
            }
            fallback = rules
          }
          if (rules.kind === 'command' && !explaining) {
            const p = parseCommand(rules.command)
            if (p.ok) {
              intent = p.intent
              source = rules.command
              say(rules.note, understood(rules.command, lang))
            }
          }
        }
        if (!intent && !modelOn) {
          // One known command word a letter or two off ("balnce") is answered at once.
          const guess = didYouMean(text)
          if (guess) return void say(tr(lang, 'missDidYouMean', { command: guess }), { chips: [{ label: guess, command: guess }, ...chipsAfter('error', lang)].slice(0, 4) })
        }
      }
      if (!intent && modelOn) {
        setThinking(true)
        const controller = new AbortController()
        abort.current = controller
        stopped.current = false
        setStoppable(true)
        const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS)
        try {
          const history = contextOf(sinceMark(chat.snapshot(), mark), 10).slice(0, -1)
          const sent = await accountForModel(shareAccount, lastCommand.current)
          const out = await askAgentModelStream(shown, marketTokens.map((t) => t.symbol), chatCtx.quote, 'arc', { language: lang, history, token: chat.token(), after: mark, page: pageForModel(), account: sent }, (piece) => setStreamText((t) => (t + piece).slice(0, 900)), controller.signal)
          const p = out.command ? parseCommand(out.command) : null
          // A suggested order next to a card for the same trade would be said twice.
          ai = { risk: out.risk, used: out.used, prefill: p?.ok && !isReadOnly(p.intent) ? undefined : out.prefill }
          const chips: Chip[] = out.suggestions.length ? out.suggestions : chipsAfter('idle', lang)
          if (p?.ok && out.command) {
            intent = p.intent
            source = out.command
            if (isReadOnly(p.intent)) lead = out.reply || undefined
            else say(`${out.reply ? out.reply + '\n' : ''}I read that as: ${out.command} (from the AI, check the numbers below).`, { ...understood(out.command, lang), ai })
          } else if (out.reply) {
            say(out.reply, { chips, ai })
            return
          }
        } catch (e) {
          if (stopped.current) return void say('Stopped. Nothing was prepared or sent.', { chips: chipsAfter('idle', lang) })
          // The server's own reason (a used-up budget, a busy model) is said as it is; a dropped connection in plain words.
          const why = e instanceof Error && !(e instanceof TypeError) && e.name !== 'AbortError' ? e.message : 'The AI is not reachable just now.'
          aiNote = `${why.replace(/ The built-in rules still work\.$/, '')} This answer comes from the built-in rules.`
          // The rules' own reading of the message stands in for the AI.
          const look = readMarketLookup(text, marketTokens) ?? readLookup(text, symbols)
          if (look) {
            intent = look
            lead = aiNote
          } else if (fallback) {
            askedAbout.current = fallback.asks ? text : null
            return void say(`${aiNote}\n\n${fallback.text}`, { suggestions: fallback.suggestions?.length ? fallback.suggestions : undefined, chips: chipsAfter('idle', lang) })
          }
        } finally {
          clearTimeout(timer)
          abort.current = null
          setStoppable(false)
          setStreamText('')
          setThinking(false)
        }
      }
      if (!intent) {
        if (startsWithCommandWord(text) && !strict.ok) {
          // The user tried a command: its own error says exactly what is missing.
          say([aiNote, strict.error + (strict.example ? `\nExample: ${strict.example}` : '') + '\nYou can also write it in your own words, or ask "what should I do?".'].filter(Boolean).join('\n'), { tone: 'error', chips: chipsAfter('error', lang) })
          return
        }
        const guess = didYouMean(text)
        const miss = [aiNote, tr(lang, 'missLead'), guess ? tr(lang, 'missDidYouMean', { command: guess }) : ''].filter(Boolean).join('\n')
        say(miss, { chips: [...(guess ? [{ label: guess, command: guess }] : []), ...chipsAfter('error', lang)].slice(0, 4) })
        return
      }

      // Bringing USDC in only opens the deposit panel; the burn is signed there, in the wallet, on the other chain.
      if (intent.kind === 'bridge') {
        drawer.open({ amount: intent.amount ?? undefined, source: intent.source ?? undefined })
        return void say(`${lead ? lead + '\n' : ''}I opened the deposit panel${intent.amount ? ` with ${intent.amount} USDC` : ''}${intent.source ? ` from ${intent.source}` : ''}. Check the amount and the amount that arrives, then confirm in your wallet. I never send it myself.`, { chips: chipsAfter('idle', lang) })
      }
      lastCommand.current = source.slice(0, 100)
      if (isReadOnly(intent)) return void (await answerReadOnly(intent, lang, lead, fx.format, ai))

      // A new action replaces any readback still waiting, so a stray "yes" can only confirm the latest command.
      for (const m of chat.snapshot()) {
        if (m.role === 'agent' && m.kind === 'confirm' && m.state === 'waiting') {
          chat.finish(m.id, { state: 'cancelled', note: 'Replaced by a newer command' })
          plans.current.delete(m.id)
        }
      }
      await startAction(source, intent, lang, false, fx.format)
    },
    // waitingProposal only reads the live snapshot, so it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [thinking, push, confirmLatest, cancelLatest, say, chat, mark, chatCtx, symbols, marketTokens, modelOn, shareAccount, accountForModel, pageForModel, answerReadOnly, showAnswer, startAction, drawer, controlStrategy, nlCtx, offerStrategy],
  )

  /** Stops the model mid-answer. Nothing it was writing is used. */
  const stop = useCallback(() => {
    stopped.current = true
    abort.current?.abort()
  }, [])

  /** The AI's suggested order as an ordinary command here: the plan, the figures and the confirm button, like a typed order. */
  const reviewPrefill = useCallback(
    (p: AiPrefill) => {
      if (p.side === 'buy') {
        if (p.usdc !== undefined) void submit(`buy ${p.usdc} ${network.quote.symbol} of ${p.symbol}`)
      } else if (p.percent !== undefined) void submit(`sell ${p.percent}% of ${p.symbol}`)
    },
    [submit, network.quote.symbol],
  )

  /** A slippage suggestion changes the setting only when the trader taps it. */
  const { setSlippageBps } = s
  const applySlippage = useCallback(
    (pct: number) => {
      setSlippageBps(Math.round(pct * 100))
      say(`Slippage is now ${pct}% for your trades. You can change it any time in Settings.`, { chips: chipsAfter('idle', langRef.current) })
    },
    [setSlippageBps, say],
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
    if (c.fix === 'permission') setSheet('permission')
    else if (c.fix === 'settings') navigate(pagePath('settings'))
  }, [])

  // A chat with a proposal in the wallet, or an answer being written, stays on screen until that is done.
  const busy = thinking || messages.some((m) => m.role === 'agent' && m.kind === 'confirm' && m.state === 'running')
  const canNewChat = !busy

  /** Starts over on screen. A proposal still waiting belongs to the chat being left, so it can no longer be confirmed. */
  const newChat = () => {
    for (const m of chat.snapshot()) if (m.role === 'agent' && m.kind === 'confirm' && m.state === 'waiting') dropProposal(m.id, 'A new chat was started. Nothing was sent.')
    const all = chat.snapshot()
    if (all.length > 0) saveMark(all[all.length - 1].id)
    setInput('')
    askedAbout.current = null
    lastAnswer.current = null
    lastCommand.current = null
    setView('chat')
    focusInput()
  }

  // The follow-up buttons: those of the newest agent message. An empty chat shows its own suggestions instead.
  const last = messages[messages.length - 1]
  const chips: Chip[] = useMemo(() => {
    if (thinking || !last) return []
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
  }, [last, thinking, strat.all])

  return {
    network,
    chat,
    messages,
    hidden,
    showEarlier: () => saveMark(null),
    newChat,
    canNewChat,
    example,
    symbols,
    commands,
    modelOn,
    voiceOn: health.data?.agentVoice?.enabled === true,
    canSpeak: speechSupported(),
    muted,
    setMuted,
    shareAccount,
    setShareAccount,
    input,
    setInput,
    inputRef,
    submit,
    stop,
    stoppable,
    fillTrade: context.fillTrade,
    listed: context.listed,
    reviewPrefill,
    applySlippage,
    slippagePct: s.slippageBps / 100,
    thinking,
    streamText,
    chips,
    insert,
    fillSuggestion,
    recorder,
    confirmLatest,
    cancelLatest,
    edit,
    onGrant,
    onFix,
    sheet,
    setSheet,
    spent,
    resetSpent: () => setSpent(0),
    view,
    setView,
    draft,
    setDraft,
    strat,
    stratEnv,
    nlCtx,
    runner,
    showBuilder,
    openInBuilder,
  }
}
