/** The conversation itself, the same on the Agent page and in the side panel: notices, messages, cards and the empty chat. */
import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUpRight, Check, ChevronRight, Coins, Copy, Loader2, Percent, PieChart, ShieldAlert, ShieldCheck, TrendingUp, Wallet } from 'lucide-react'
import { clsx } from 'clsx'
import { useSettings, type Page } from '@/trading/settings'
import { DEFAULT_AGENT } from '@/trading/agent-permission'
import type { Msg } from '@/trading/agent/messages'
import { useScreenCoin } from '@/trading/agent/screen'
import { ErrorBoundary } from '../ErrorBoundary'
import { Markdown, MarkdownTable } from '../Markdown'
import { Pager } from '../Pager'
import { ReportView } from '../charts'
import { StrategyCard } from '../StrategyStudio'
import { AiExtras } from './AiExtras'
import { CARD, ConfirmCard, Fields, GrantForm } from './cards'
import type { AgentSession } from './useAgentSession'

export type AgentVariant = 'page' | 'panel'

/** Questions a newcomer has, for the side panel. Each one goes through the same rules as typing it. */
const QUESTIONS = [
  { icon: Coins, text: 'What can I trade right now?' },
  { icon: ArrowUpRight, text: 'How do I place a buy?' },
  { icon: Wallet, text: "What's my balance?" },
  { icon: ArrowDownToLine, text: 'How do I deposit USDC?' },
]

/** With the AI on, the side panel asks about what is on the page behind it. */
function questionsFor(page: Page, coin: string | undefined): typeof QUESTIONS {
  if (page === 'trade' && coin)
    return [
      { icon: TrendingUp, text: `How is ${coin} doing today?` },
      { icon: ShieldAlert, text: `What are the risks of buying ${coin} now?` },
      { icon: Percent, text: 'Explain slippage and fees for this trade' },
      { icon: Wallet, text: `Should I hold or sell my ${coin}?` },
    ]
  if (page === 'dashboard')
    return [
      { icon: PieChart, text: 'How is my portfolio doing?' },
      { icon: ShieldAlert, text: 'What is my biggest risk right now?' },
      { icon: Percent, text: 'What did I pay in fees?' },
      { icon: ArrowDownToLine, text: 'How do I deposit USDC?' },
    ]
  if (page === 'markets')
    return [
      { icon: TrendingUp, text: 'What is moving today?' },
      { icon: PieChart, text: 'How is my watchlist doing?' },
      { icon: ShieldAlert, text: 'Explain the risk of low liquidity coins' },
      { icon: Coins, text: 'What can I trade right now?' },
    ]
  return QUESTIONS
}

/** Plain-words requests for the page's empty chat, so a newcomer sees what it can do. */
function starters(sym: string): { title: string; text: string; run?: boolean }[] {
  return [
    { title: 'Buy a dip', text: `Buy $100 worth of ${sym} when the price drops 5%` },
    { title: 'Average in', text: `DCA $500 into ${sym} over the next 7 days` },
    { title: 'Protect a position', text: `Create an OCO order for ${sym}` },
    { title: 'Trade history and fees', text: 'What did I pay in fees?', run: true },
  ]
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  const copy = () =>
    void navigator.clipboard?.writeText(text).then(() => {
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    })
  return (
    <button type="button" onClick={copy} aria-label={done ? 'Copied' : 'Copy this reply'} title={done ? 'Copied' : 'Copy'} className="-ml-1.5 grid h-7 w-7 place-items-center rounded-lg text-mute opacity-0 hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
      {done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
    </button>
  )
}

/** A reply in words, with whatever it carries: values, a table, a report, suggestions. */
function Reply({ m, a }: { m: Extract<Msg, { kind: 'text' }>; a: AgentSession }) {
  const plain = [m.text, ...(m.lines ?? []).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('\n')
  return (
    <div className="group min-w-0 leading-relaxed">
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
          <Pager page={m.table.page} pages={m.table.pages} total={m.table.total} busy={a.thinking} className="mt-1 flex items-center justify-between gap-2 text-xs text-mute" onPage={(p) => void a.submit(`${m.table!.kind} page ${p}`)} />
        </div>
      )}
      {m.report && <ReportView report={m.report} />}
      {m.note && <p className="mt-2 text-xs text-mute">{m.note}</p>}
      {m.suggestions && (
        <ul className="mt-2 space-y-1.5">
          {m.suggestions.map((sg) => (
            <li key={sg.label + sg.command}>
              <button onClick={() => (sg.mode === 'run' ? void a.submit(sg.command) : a.fillSuggestion(sg.command))} disabled={a.thinking} className="press w-full rounded-xl border border-line bg-panel px-3 py-2 text-left hover:border-control disabled:opacity-50">
                <span className="block text-xs font-semibold">{sg.label}</span>
                <span className="num mt-0.5 block break-words text-xs">{sg.command}</span>
                <span className="mt-0.5 block text-xs text-mute">{sg.why}</span>
                <span className="mt-0.5 block text-[11px] font-semibold text-brand">{sg.mode === 'run' ? 'Review the exact terms' : 'Put it in the box and edit'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {m.ai && <AiExtras ai={m.ai} a={a} />}
      {plain && (
        <div className="mt-0.5 h-7">
          <CopyButton text={plain} />
        </div>
      )}
    </div>
  )
}

/** The empty chat: what to ask. The panel offers quick questions, the page what it can do with a trade. */
function Welcome({ a, variant }: { a: AgentSession; variant: AgentVariant }) {
  const s = useSettings()
  const coin = useScreenCoin()
  const questions = a.modelOn ? questionsFor(s.page, coin?.symbol) : QUESTIONS
  const disclosure = a.modelOn
    ? variant === 'page'
      ? "Questions go to the operator's AI model with your message, your last few messages, what you are looking at and, unless you switch sharing off, a rounded summary of your portfolio. Never your address or keys."
      : 'Questions go to an AI model with live page data. Never your address or keys.'
    : 'Messages are read by fixed rules on your device.'
  const mark = (
    <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-panel shadow-card">
      <img src="/tactora-mark-128.webp" alt="" aria-hidden="true" className="h-9 w-auto" />
    </span>
  )

  if (variant === 'panel') {
    return (
      <div className="flex flex-1 flex-col">
        <div className="flex flex-1 flex-col items-center justify-center gap-4 py-6 text-center">
          {mark}
          <h2 className="text-lg">What do you want to trade?</h2>
        </div>
        <ul className="space-y-1.5">
          {questions.map((q) => (
            <li key={q.text}>
              <button onClick={() => void a.submit(q.text)} className="press group flex min-h-[46px] w-full items-center gap-3 rounded-2xl border border-line bg-panel px-3.5 py-2 text-left text-[13px] font-semibold hover:border-control">
                <q.icon className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />
                <span className="min-w-0 flex-1">{q.text}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-mute group-hover:text-ink" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-2.5 text-center text-[11px] text-mute">{disclosure}</p>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-5 py-6 text-center">
      {mark}
      <div>
        <h2 className="text-xl sm:text-2xl">What do you want to trade?</h2>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-mute">Write it the way you would say it, in English, Bangla, Banglish or Hindi. Nothing is sent until you review it and your wallet signs.</p>
      </div>
      <div className="grid w-full gap-2 sm:grid-cols-2">
        {starters(a.example).map((c) => (
          <button key={c.title} onClick={() => (c.run ? void a.submit(c.text) : a.insert(c.text))} className="press rounded-2xl border border-line bg-panel p-3.5 text-left hover:border-control">
            <span className="block text-sm font-semibold">{c.title}</span>
            <span className="mt-0.5 block text-[13px] leading-snug text-mute">{c.text}</span>
          </button>
        ))}
      </div>
      <p className="max-w-lg text-[11px] text-mute">{disclosure}</p>
    </div>
  )
}

/** Whether the conversation is being kept, said only when it is not. */
function SaveNotice({ a }: { a: AgentSession }) {
  const { chat } = a
  if (!chat.address) {
    return (
      <p className="shrink-0 px-4 py-1.5 text-center text-xs text-mute" role="status">
        Connect a wallet to turn a request into a plan and to keep this conversation.
      </p>
    )
  }
  if (chat.mode !== 'local' && chat.mode !== 'needs-sign-in') return null
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 px-4 py-1 text-center text-xs text-mute" role="status">
      <span>{chat.reason === 'no-storage' ? 'This backend keeps no chat history, so the conversation stays on this page.' : chat.reason === 'offline' ? 'The history service is not reachable. Messages stay here and are saved when it is back.' : 'This conversation is not being saved yet.'}</span>
      {chat.reason !== 'no-storage' && (
        <button onClick={() => void chat.signIn()} className="min-h-[28px] font-semibold text-ink underline underline-offset-2">
          Sign in with your wallet to save it
        </button>
      )}
    </div>
  )
}

export function Conversation({ a, variant }: { a: AgentSession; variant: AgentVariant }) {
  const s = useSettings()
  const { chat, messages, thinking, streamText } = a
  const scroller = useRef<HTMLDivElement>(null)
  const anchor = useRef<number | null>(null)
  const seen = useRef(0)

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
    if (messages.length > seen.current || thinking) el.scrollTo({ top: el.scrollHeight, behavior: seen.current === 0 || streamText ? 'auto' : 'smooth' })
    seen.current = messages.length
  }, [messages, thinking, streamText])

  const loadOlder = async () => {
    const el = scroller.current
    if (el) anchor.current = el.scrollHeight
    const before = chat.messages.length
    await chat.loadOlder()
    // Nothing arrived (the request failed): drop the anchor so the next new message scrolls normally.
    if (chat.snapshot().length === before) anchor.current = null
  }

  const empty = messages.length === 0 && chat.mode !== 'loading'
  const older = 'press inline-flex min-h-[32px] items-center gap-2 self-center rounded-full bg-raised px-3.5 text-xs font-semibold text-mute hover:text-ink disabled:opacity-60'

  return (
    <>
      <SaveNotice a={a} />
      <div ref={scroller} className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto" role="log" aria-live="polite" aria-label="Agent conversation">
        <div className={clsx('flex w-full flex-1 flex-col gap-4 text-sm', variant === 'page' ? 'mx-auto max-w-3xl px-3 py-4 sm:px-5' : 'px-3.5 py-3')}>
          {chat.mode === 'loading' && messages.length === 0 && (
            <div className="space-y-2" role="status" aria-label="Loading your conversation">
              <div className="h-10 w-2/3 animate-pulse rounded-2xl bg-raised" />
              <div className="ml-auto h-8 w-1/3 animate-pulse rounded-2xl bg-raised" />
              <div className="h-14 w-3/4 animate-pulse rounded-2xl bg-raised" />
            </div>
          )}

          {a.hidden > 0 ? (
            <button onClick={a.showEarlier} className={older}>
              Show earlier messages
            </button>
          ) : (
            chat.hasOlder && (
              <button onClick={() => void loadOlder()} disabled={chat.loadingOlder} className={older}>
                {chat.loadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Load older messages
              </button>
            )
          )}

          {empty && <Welcome a={a} variant={variant} />}

          {messages.map((m) => {
            if (m.role === 'user') {
              return (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[18px] rounded-br-md bg-raised px-3.5 py-2">{m.text}</div>
                </div>
              )
            }
            if (m.kind === 'text') return <Reply key={m.id} m={m} a={a} />
            if (m.kind === 'grant') {
              return (
                <div key={m.id} className={CARD}>
                  <div className="flex items-center gap-2 text-base font-semibold">
                    <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" /> Allow the agent to act for you?
                  </div>
                  <p className="mt-1 text-xs text-mute">You do this once. After that, commands inside your limits do not ask for permission again. Your wallet still signs every transaction.</p>
                  {m.open ? (
                    <div className="mt-3">
                      <GrantForm initial={s.agent.granted ? s.agent : DEFAULT_AGENT} onGrant={(p) => a.onGrant(p, m.pending, m.id)} />
                    </div>
                  ) : (
                    <p className="mt-2 text-xs font-semibold text-up">Granted.</p>
                  )}
                </div>
              )
            }
            if (m.kind === 'strategy') {
              const sid = m.strategy.id
              return (
                <ErrorBoundary key={m.id} widget="This strategy card">
                  <StrategyCard
                    strategy={m.strategy}
                    lang={m.lang}
                    phase={m.phase}
                    live={a.strat.all.find((x) => x.id === sid)}
                    env={a.stratEnv}
                    items={a.strat.items}
                    fees={a.stratEnv.fees}
                    slippagePct={s.slippageBps / 100}
                    busy={a.runner.busy.has(sid)}
                    onActivate={() => {
                      // A card that outlived its saved copy (cleared storage, another browser) is saved again from the card first.
                      if (!a.strat.store.get(sid)) a.strat.store.upsert(m.strategy)
                      void a.runner.activate(sid)
                    }}
                    onEdit={() => a.openInBuilder(a.strat.store.get(sid) ?? m.strategy)}
                    onShowActive={a.showBuilder}
                    onPause={() => void a.runner.stop(sid, 'pause')}
                    onCancel={() => void a.runner.stop(sid, 'cancel')}
                    onFix={a.onFix}
                  />
                </ErrorBoundary>
              )
            }
            return <ConfirmCard key={m.id} m={m} network={a.network} symbols={a.symbols} onConfirm={() => void a.confirmLatest(m.lang)} onCancel={() => a.cancelLatest(m.lang)} onEdit={() => a.edit(m)} />
          })}

          {thinking &&
            (streamText ? (
              <div aria-live="off" className="leading-relaxed">
                <Markdown text={streamText} />
                <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 bg-ink" aria-hidden="true" />
              </div>
            ) : (
              <div className="flex items-center gap-2 text-mute" role="status">
                <img src="/tactora-mark-128.webp" alt="" aria-hidden="true" className="h-4 w-auto animate-pulse motion-reduce:animate-none" />
                {a.stoppable ? 'Thinking' : 'Checking live data'}
              </div>
            ))}
        </div>
      </div>
    </>
  )
}
