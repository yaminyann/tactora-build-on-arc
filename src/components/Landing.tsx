import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { ArrowLeftRight, ArrowRight, BookOpen, Bot, Braces, Cpu, ExternalLink, Fingerprint, LayoutDashboard, Package, Workflow, type LucideIcon } from 'lucide-react'
import { BRAND } from '@/brand'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { NETWORKS } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { setAgentPrefill } from '@/trading/agent/prefill'
import { parseCommand } from '@/trading/agent/parser'
import { interpretChat, type ChatContext } from '@/trading/agent/chat'
import { describeIntent } from '@/trading/agent/summary'
import { fetchCandles, fetchStats, priceDecimals } from '@/trading/market'
import { shortAddr } from '@/trading/format'
import { useBackendHealth } from '@/trading/hooks'
import { TokenBase } from './TokenIcon'
import { Badge } from './ui'
import { Reveal } from './motion'

/*
 * A short page that shows the product instead of describing it. Only live or plain facts: prices come from a public
 * market feed, the proposal card runs the real command parser in the browser, and the contract links are read from
 * the chain config. No user counts, volume, partners, testimonials or audit claims. The page says what is not done.
 * Colours are the brand kit palette (src/brand/palette.ts): indigo primary, light periwinkle text on dark, deep indigo ink.
 * Liquidity Hub is not live: its section says so and shows no figures.
 */

const INK = '#0A0A29'
const PRIMARY = '#5131FA'
const ON_DARK = '#9DB4FF'

const wrap = 'mx-auto w-full max-w-[1320px]'

// ---------- the agent reading (real parser, real chat rules) ----------

const TOKENS = [
  { symbol: 'ETH', name: 'Ether' },
  { symbol: 'BTC', name: 'Bitcoin' },
]
const SAMPLES = ['Buy $100 worth of ETH when the price drops 5%', 'DCA $500 into ETH over the next 7 days', 'Create an OCO order for ETH']

type Reading = { kind: 'proposal'; command: string; label: string; fields: [string, string][] } | { kind: 'ask'; text: string } | { kind: 'error'; text: string }

function read(text: string, ethPrice: number | null): Reading | null {
  const t = text.trim()
  if (!t) return null
  const strict = parseCommand(t)
  let command = t
  let parsed = strict
  if (!strict.ok) {
    const ctx: ChatContext = { tokens: TOKENS, quote: 'USDC', connected: false, holdings: [], prices: ethPrice ? { ETH: ethPrice } : {}, freeQuote: 0, protectedSymbols: [], activeDca: 0 }
    const chat = interpretChat(t, ctx)
    if (chat.kind === 'reply') return { kind: 'ask', text: chat.text }
    if (chat.kind !== 'command') return { kind: 'error', text: `${strict.error}${strict.example ? ` Example: ${strict.example}` : ''}` }
    command = chat.command
    parsed = parseCommand(chat.command)
  }
  if (!parsed.ok) return { kind: 'error', text: parsed.error }
  const view = describeIntent(parsed.intent, TOKENS.map((x) => x.symbol))
  if (!view) return { kind: 'error', text: 'That is a lookup, not a trade. Try describing an order.' }
  return { kind: 'proposal', command, label: view.label, fields: view.fields }
}

function useStats(product: string) {
  return useQuery({ queryKey: ['landing-stats', product], queryFn: () => fetchStats(product), refetchInterval: 60_000, staleTime: 30_000, retry: 1 })
}

// ---------- hero art: stacked cards, built from the live reading ----------

function HeroArt({ reading, onOpen }: { reading: Reading | null; onOpen: () => void }) {
  const proposal = reading?.kind === 'proposal' ? reading : null
  // The first field that names an amount is the headline number; the rest are shown small.
  const main = proposal?.fields.find(([k]) => /spend|amount|sell|buy|size/i.test(k)) ?? proposal?.fields[0]
  const rest = proposal ? proposal.fields.filter((f) => f !== main).slice(0, 3) : []
  return (
    <div className="relative mx-auto h-[430px] w-full max-w-[540px] sm:h-[480px]" aria-label="How the agent reads your prompt">
      {/* back sheet */}
      <div className="absolute left-[8%] top-[6%] h-[74%] w-[62%] rotate-[9deg] rounded-[34px] bg-white/60 ring-1 ring-white/80 backdrop-blur" aria-hidden="true" />
      {/* indigo tab with the coins the terminal starts with */}
      <div className="absolute right-0 top-[12%] h-[66%] w-[34%] rotate-[5deg] rounded-[30px]" style={{ background: PRIMARY }} aria-hidden="true">
        <span className="absolute left-[24%] top-[5%] h-[90%] w-px bg-black/60" />
        <span className="absolute left-[34%] top-[5%] h-[90%] w-px bg-black/60" />
        <div className="absolute right-[12%] top-1/2 flex -translate-y-1/2 flex-col gap-4">
          {['BTC', 'ETH', 'SOL'].map((s) => (
            <span key={s} className="grid h-11 w-11 place-items-center rounded-full bg-white shadow-md">
              <TokenBase token={{ symbol: s }} size={26} />
            </span>
          ))}
        </div>
      </div>
      {/* white strip under the card */}
      <div className="absolute left-[1%] top-[62%] z-10 w-[66%] -rotate-[5deg] rounded-[26px] bg-white p-4 pt-16 shadow-[0_30px_60px_-30px_rgba(40,20,120,0.5)]">
        <p className="text-xs text-[#686876]">{proposal ? 'Proposal, nothing sent' : 'Waiting for a strategy'}</p>
        <button type="button" onClick={onOpen} className="press mt-2 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl text-sm font-semibold text-white" style={{ background: PRIMARY }}>
          Review it in the Agent <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {/* the card */}
      <div className="absolute left-0 top-[6%] z-20 w-[66%] -rotate-[5deg] rounded-[30px] p-5 text-white shadow-[0_40px_80px_-30px_rgba(20,10,80,0.8)]" style={{ background: INK }}>
        <div className="flex items-center justify-between text-xs text-white/60">
          <span>{proposal ? proposal.label : 'Agent'}</span>
          <span aria-hidden="true">ETH / USDC</span>
        </div>
        <div className="mt-4 grid place-items-center">
          <span className="grid h-[76px] w-[76px] place-items-center rounded-full" style={{ background: 'rgba(157,180,255,0.16)' }}>
            <TokenBase token={{ symbol: 'ETH' }} size={44} />
          </span>
        </div>
        <div className="mt-3 text-center">
          {reading?.kind === 'ask' || reading?.kind === 'error' ? (
            <p className="mx-auto max-w-[16rem] text-sm leading-snug text-white/70">{reading.text}</p>
          ) : (
            <p className="num break-words text-[34px] font-medium leading-none tracking-tight sm:text-[40px]" style={{ color: ON_DARK }}>
              {main ? main[1] : '...'}
            </p>
          )}
          {main && <p className="mt-1 text-[11px] text-white/50">{main[0]}</p>}
        </div>
        {rest.length > 0 && (
          <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
            {rest.map(([k, v]) => (
              <div key={k} className="min-w-0 rounded-xl bg-white/[0.07] px-1.5 py-2">
                <dt className="truncate text-[10px] text-white/50">{k}</dt>
                <dd className="num mt-0.5 truncate text-[11px] font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}

function Hero({ onTrade, onAgent, onOpenAgent }: { onTrade: () => void; onAgent: () => void; onOpenAgent: (t: string) => void }) {
  const eth = useStats('ETH-USD')
  const price = eth.data?.last ?? null
  const [text, setText] = useState(SAMPLES[0])
  const reading = useMemo(() => read(text, price), [text, price])
  return (
    <section className={clsx(wrap, 'pt-6 sm:pt-10 lg:pt-14')}>
      <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-6">
        <div className="min-w-0">
          <h1 className="text-[2.6rem] font-medium leading-[1.06] tracking-tight sm:text-6xl lg:text-[4.4rem]">
            Trade on Arc
            <br />
            with an{' '}
            <span className="relative inline-block whitespace-nowrap px-3" style={{ color: PRIMARY }}>
              AI agent
              <svg viewBox="0 0 300 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
                <ellipse cx="150" cy="50" rx="146" ry="46" fill="none" stroke={PRIMARY} strokeWidth="2" vectorEffect="non-scaling-stroke" />
              </svg>
            </span>
          </h1>
          <p className="mt-6 text-lg text-mute sm:text-xl">Describe it, review it, approve it in your wallet.</p>

          <form
            className="mt-6 flex max-w-xl flex-col gap-2 sm:mt-8 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault()
              onOpenAgent(text)
            }}
          >
            <label htmlFor="hero-prompt" className="sr-only">
              Tell the agent what you want
            </label>
            <input
              id="hero-prompt"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="min-h-[56px] min-w-0 flex-1 rounded-full bg-panel px-5 text-[15px] text-ink shadow-card placeholder:text-mute"
              placeholder="Buy $100 worth of ETH when the price drops 5%"
              autoComplete="off"
            />
            <button type="submit" className="press min-h-[56px] rounded-full px-7 text-[15px] font-semibold text-white" style={{ background: PRIMARY }}>
              Try it
            </button>
          </form>
          <ul className="mt-3 hidden max-w-xl flex-wrap gap-2 sm:flex" aria-label="Examples">
            {SAMPLES.map((s) => (
              <li key={s}>
                <button type="button" onClick={() => setText(s)} className={clsx('min-h-[36px] rounded-full px-3.5 text-xs font-medium', text === s ? 'bg-accent text-accent-ink' : 'bg-panel/70 text-mute hover:text-ink')}>
                  {s.length > 26 ? `${s.slice(0, 24)}...` : s}
                </button>
              </li>
            ))}
          </ul>

          <div className="mt-6 grid grid-cols-2 gap-3 sm:mt-8 sm:flex sm:flex-wrap sm:items-center">
            <button onClick={onTrade} className="press min-h-[52px] rounded-full bg-accent px-4 sm:px-7 text-[15px] font-semibold text-accent-ink hover:opacity-90">
              Open the terminal
            </button>
            <button onClick={onAgent} className="press min-h-[52px] rounded-full bg-panel px-4 text-[15px] font-semibold shadow-card hover:bg-raised sm:px-7">
              Open the Agent
            </button>
          </div>
        </div>

        <HeroArt reading={reading} onOpen={() => onOpenAgent(text)} />
      </div>
    </section>
  )
}

// ---------- live market prices ----------

function Line({ points, up }: { points: number[]; up: boolean }) {
  if (points.length < 2) return <div className="h-10" aria-hidden="true" />
  const W = 160
  const H = 40
  const lo = Math.min(...points)
  const span = Math.max(...points) - lo || 1
  const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${((i / (points.length - 1)) * W).toFixed(1)} ${(3 + (1 - (p - lo) / span) * (H - 6)).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-10 w-full" aria-hidden="true">
      <path d={d} fill="none" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" stroke={up ? ON_DARK : '#FF6B6B'} />
    </svg>
  )
}

function PriceTile({ symbol, product }: { symbol: string; product: string }) {
  const stats = useStats(product)
  const candles = useQuery({ queryKey: ['landing-candles', product], queryFn: () => fetchCandles(product, '1h', 1), refetchInterval: 120_000, staleTime: 60_000, retry: 1 })
  const points = useMemo(() => (candles.data ?? []).slice(-72).map((c) => c.close), [candles.data])
  const s = stats.data
  const up = (s?.changePct ?? 0) >= 0
  const abs = s ? s.last - s.last / (1 + s.changePct) : 0
  const dec = priceDecimals(s?.last ?? null)
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] overflow-hidden rounded-2xl bg-white/[0.06]">
      <div className="flex flex-col items-center justify-center gap-2 border-r border-white/10 py-5">
        <span className="grid h-12 w-12 place-items-center rounded-full" style={{ background: 'rgba(157,180,255,0.16)' }}>
          <TokenBase token={{ symbol }} size={30} />
        </span>
        <span className="text-xs font-medium" style={{ color: ON_DARK }}>
          {symbol}
        </span>
      </div>
      <div className="min-w-0 p-4">
        {s ? (
          <>
            <p className="num truncate text-lg font-medium">
              {s.last.toLocaleString(undefined, { maximumFractionDigits: dec })} <span className="text-xs font-normal text-white/50">USD</span>
            </p>
            <div className="mt-1 flex items-center gap-2">
              <span className="num text-2xl font-normal" style={{ color: up ? ON_DARK : '#FF6B6B' }}>
                {up ? '+' : ''}
                {(s.changePct * 100).toFixed(2)}%
              </span>
              <span className="num hidden rounded-md px-1.5 py-0.5 text-[10px] sm:inline" style={{ background: up ? 'rgba(157,180,255,0.16)' : 'rgba(255,107,107,0.16)', color: up ? ON_DARK : '#FF6B6B' }}>
                {up ? '+' : ''}
                {abs.toLocaleString(undefined, { maximumFractionDigits: Math.min(dec, 2) })}
              </span>
            </div>
            <div className="mt-2">
              <Line points={points} up={up} />
            </div>
          </>
        ) : (
          <div className="space-y-3" aria-label="Loading price">
            <div className="h-5 w-24 animate-pulse rounded bg-white/10" />
            <div className="h-7 w-20 animate-pulse rounded bg-white/10" />
            <div className="h-10 animate-pulse rounded bg-white/10" />
          </div>
        )}
      </div>
    </div>
  )
}

function Markets({ onTrade }: { onTrade: () => void }) {
  return (
    <section className="mt-14 sm:mt-20">
      <Reveal>
        <div className="mx-auto w-full max-w-[1320px] rounded-[32px] p-5 text-white sm:p-10" style={{ background: INK }}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-2xl font-normal sm:text-3xl">
              <span className="font-medium" style={{ color: ON_DARK }}>
                Live
              </span>{' '}
              market prices
            </h2>
            <button onClick={onTrade} className="inline-flex min-h-[44px] items-center gap-1.5 text-sm text-white/70 hover:text-white">
              Open the markets <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            <PriceTile symbol="BTC" product="BTC-USD" />
            <PriceTile symbol="ETH" product="ETH-USD" />
            <PriceTile symbol="SOL" product="SOL-USD" />
          </div>
          <p className="mt-5 text-[11px] text-white/45">Reference prices from Coinbase Exchange, not Arc pool prices.</p>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- what you get, in one card ----------

const ORDER_TYPES = ['Market', 'Limit', 'Stop-loss', 'Take-profit', 'Stop-limit', 'Trailing stop', 'OCO', 'DCA']
const STEPS = ['Connect your wallet', 'Describe the order, or fill it in', 'Review it and sign']

function Product({ onAgent }: { onAgent: () => void }) {
  return (
    <section className={clsx(wrap, 'mt-14 sm:mt-20')}>
      <Reveal>
        <div className="grid gap-8 rounded-[32px] bg-panel p-6 shadow-card sm:p-10 lg:grid-cols-2 lg:gap-14">
          <div>
            <h2 className="text-3xl font-medium leading-tight tracking-tight sm:text-4xl">Every order type, one screen.</h2>
            <ul className="mt-6 flex flex-wrap gap-2" aria-label="Order types">
              {ORDER_TYPES.map((o) => (
                <li key={o} className="rounded-full bg-raised px-4 py-2 text-sm font-medium">
                  {o}
                </li>
              ))}
            </ul>
            <p className="mt-6 max-w-md text-mute">Orders wait in an escrow contract and a keeper fills them at your price. Cancel any time for a refund.</p>
          </div>
          <div className="flex flex-col justify-between gap-8">
            <ol className="space-y-3">
              {STEPS.map((s, i) => (
                <li key={s} className="flex items-center gap-4 rounded-2xl bg-raised px-4 py-3.5">
                  <span className="num grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold text-white" style={{ background: PRIMARY }}>
                    {i + 1}
                  </span>
                  <span className="font-medium">{s}</span>
                </li>
              ))}
            </ol>
            <button onClick={onAgent} className="press inline-flex min-h-[52px] items-center justify-center gap-2 self-start rounded-full bg-accent px-7 text-[15px] font-semibold text-accent-ink hover:opacity-90">
              Try the Agent <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- more than orders ----------

const FEATURES: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: Bot, title: 'Agent', body: 'Plain words become one proposal you can read. It understands English, Bangla and Hindi.' },
  { icon: Workflow, title: 'Strategy Builder', body: 'Write the rules once: entries, exits and DCA. The Agent turns them into one confirmation.' },
  { icon: Cpu, title: 'Execution engine', body: 'Orders wait in escrow and a keeper fills them at your price. Anyone can run a keeper.' },
  { icon: ArrowLeftRight, title: 'Bridge', body: 'Move USDC to Arc and back with Circle CCTP. You sign each step in your own wallet.' },
  { icon: Fingerprint, title: 'Passkey wallet', body: 'An optional smart wallet you open with a passkey, where the operator has turned it on.' },
  { icon: LayoutDashboard, title: 'Dashboard', body: 'Balances, open orders, history and fees in one place, read from the chain and the indexer.' },
]

function Features() {
  return (
    <section className={clsx(wrap, 'mt-14 sm:mt-20')}>
      <Reveal>
        <h2 className="max-w-xl text-3xl font-medium leading-tight tracking-tight sm:text-4xl">Everything around the order.</h2>
        <ul className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <li key={f.title} className="rounded-[28px] bg-panel p-6 shadow-card">
              <span className="grid h-11 w-11 place-items-center rounded-2xl text-white" style={{ background: PRIMARY }}>
                <f.icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <h3 className="mt-5 text-lg font-semibold">{f.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-mute">{f.body}</p>
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  )
}

// ---------- Liquidity Hub: not live, said plainly ----------

const HUB_PLANS = ['Pools you can read before you deposit.', 'Your positions next to your orders in the Dashboard.', 'The same rule as the rest: your wallet signs, nothing is held for you.']

function LiquidityHub({ onChangelog }: { onChangelog: () => void }) {
  return (
    <section id="liquidity-hub" className={clsx(wrap, 'mt-14 sm:mt-20')} aria-labelledby="hub-title">
      <Reveal>
        <div className="relative overflow-hidden rounded-[32px] p-6 text-white sm:p-10 lg:p-14" style={{ background: INK }}>
          <img
            src="/brand/images/tactora-001-blades-dark.svg"
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-40 [mask-image:linear-gradient(to_right,transparent_10%,black_75%)] sm:opacity-70 lg:opacity-100"
          />
          <div className="relative max-w-xl">
            <Badge tone="accent">Coming soon</Badge>
            <h2 id="hub-title" className="mt-5 text-3xl font-medium leading-tight tracking-tight sm:text-5xl">
              Liquidity Hub
            </h2>
            <p className="mt-4 text-lg text-white/75">A place to provide liquidity on Arc. It is not live yet, so there is nothing to deposit into today.</p>
            <ul className="mt-6 space-y-2.5">
              {HUB_PLANS.map((t) => (
                <li key={t} className="flex gap-3 text-sm text-white/80 sm:text-base">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: ON_DARK }} aria-hidden="true" />
                  {t}
                </li>
              ))}
            </ul>
            <p className="mt-6 text-xs text-white/55">No yields, volumes or dates are shown because none exist yet. This is a plan, not an offer.</p>
            <button onClick={onChangelog} className="press mt-6 inline-flex min-h-[48px] items-center gap-2 rounded-full bg-white px-6 text-sm font-semibold" style={{ color: INK }}>
              Follow progress in the changelog <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- for builders ----------

function Developers({ go }: { go: (p: 'docs' | 'api' | 'sdk') => void }) {
  const cards: { page: 'docs' | 'api' | 'sdk'; icon: LucideIcon; title: string; body: string; badge?: string }[] = [
    { page: 'docs', icon: BookOpen, title: 'Docs', body: 'How swaps, orders, DCA, the Agent and the bridge work, and what they cost.' },
    { page: 'api', icon: Braces, title: 'API reference', body: 'Quotes, tokens, market data and the Agent chat route, with sample requests.' },
    { page: 'sdk', icon: Package, title: 'SDK', body: 'The plan for a typed client. Not published yet, so use the REST API for now.', badge: 'Preview' },
  ]
  return (
    <section className={clsx(wrap, 'mt-14 sm:mt-20')}>
      <Reveal>
        <h2 className="max-w-xl text-3xl font-medium leading-tight tracking-tight sm:text-4xl">Build on it.</h2>
        <div className="mt-8 grid gap-3 md:grid-cols-3">
          {cards.map((c) => (
            <button key={c.page} onClick={() => go(c.page)} className="press group flex flex-col items-start rounded-[28px] bg-panel p-6 text-left shadow-card hover:bg-raised">
              <span className="flex w-full items-center justify-between">
                <span className="grid h-11 w-11 place-items-center rounded-2xl bg-raised text-ink group-hover:bg-panel">
                  <c.icon className="h-5 w-5" aria-hidden="true" />
                </span>
                {c.badge && <Badge tone="mute">{c.badge}</Badge>}
              </span>
              <span className="mt-5 text-lg font-semibold">{c.title}</span>
              <span className="mt-1.5 text-sm leading-relaxed text-mute">{c.body}</span>
              <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold">
                Open <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </span>
            </button>
          ))}
        </div>
      </Reveal>
    </section>
  )
}

// ---------- trust, said plainly ----------

function Trust() {
  const testnet = NETWORKS['arc-testnet']
  const health = useBackendHealth()
  const fee = health.data?.platformFee
  const link = (href: string, label: ReactNode) => (
    <a className="num inline-flex items-center gap-1 underline underline-offset-2" href={href} target="_blank" rel="noopener noreferrer">
      {label} <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </a>
  )
  const cells: { title: string; body: ReactNode }[] = [
    { title: 'Non-custodial', body: `Your wallet signs everything. ${BRAND.name} never holds your keys or funds.` },
    {
      title: 'Public contract',
      body: testnet.ordersAddress ? <>Orders sit in escrow at {link(buildAddressExplorerUrl(testnet.chainId, testnet.ordersAddress), shortAddr(testnet.ordersAddress))} on Arc Testnet. Mainnet is not deployed yet.</> : 'The order contract is not configured here.',
    },
    { title: 'Open code', body: <>Read it, run it. {link(BRAND.links.github, 'Source code')}</> },
    { title: 'Not audited', body: 'There are automated tests and a live testnet run, but no independent audit yet. Risk only what you can lose.' },
  ]
  return (
    <section className={clsx(wrap, 'mt-14 sm:mt-20')}>
      <Reveal>
        <div className="grid gap-px overflow-hidden rounded-[28px] bg-line sm:grid-cols-2 lg:grid-cols-4">
          {cells.map((c) => (
            <div key={c.title} className="bg-panel p-6">
              <h3 className="text-base font-semibold">{c.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-mute">{c.body}</p>
            </div>
          ))}
        </div>
        <p className="mt-4 px-2 text-sm text-mute">
          Free to use. {health.isLoading ? 'Market swaps may carry a small operator fee' : fee ? `Market swaps carry a ${(fee.bps / 100).toFixed(2)}% operator fee` : 'Market swaps carry no operator fee right now'}, and orders pay a keeper fee that the order form shows before you confirm. Gas is paid in USDC.
        </p>
      </Reveal>
    </section>
  )
}

// ---------- questions ----------

const FAQ: { q: string; a: string }[] = [
  { q: 'Does the Agent trade on its own?', a: 'No. It turns your words into one proposal and shows it. Your wallet still asks you to sign. Inside limits you set, a command can run right after the readback if you allow it.' },
  { q: 'What if a transaction fails?', a: 'Nothing is lost. The wallet shows the error, the Agent says nothing was completed, and you can edit the command and try again.' },
  { q: 'What if the price moves past my stop?', a: 'A triggered order is not guaranteed to fill at that price. The contract refuses any fill below its own floor, so in a fast market an order can stay open. Funds stay in escrow until it fills, you cancel or it expires.' },
  { q: 'Which network does it use?', a: 'Arc, and Arc Testnet for trying everything with test tokens. Pick it in the header.' },
]

function Faq() {
  return (
    <section className={clsx(wrap, 'mt-14 sm:mt-20')}>
      <Reveal>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-16">
          <h2 className="text-3xl font-medium leading-tight tracking-tight sm:text-4xl">Before you start.</h2>
          <div className="divide-y divide-line overflow-hidden rounded-[28px] bg-panel shadow-card">
            {FAQ.map((f) => (
              <details key={f.q} className="group px-6">
                <summary className="flex min-h-[60px] cursor-pointer list-none items-center justify-between gap-4 py-4 text-base font-semibold">
                  {f.q}
                  <span className="num text-xl text-mute group-open:hidden" aria-hidden="true">
                    +
                  </span>
                  <span className="num hidden text-xl text-mute group-open:inline" aria-hidden="true">
                    -
                  </span>
                </summary>
                <p className="pb-5 pr-6 text-mute">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- closing ----------

function Closing({ onTrade }: { onTrade: () => void }) {
  return (
    <section className={clsx(wrap, 'mt-14 sm:mt-20')}>
      <Reveal>
        <div className="rounded-[32px] px-6 py-12 text-center text-white sm:px-12 sm:py-16" style={{ background: PRIMARY }}>
          <h2 className="mx-auto max-w-xl text-3xl font-medium leading-tight tracking-tight sm:text-5xl">Try it on Arc Testnet first.</h2>
          <p className="mx-auto mt-3 max-w-md text-white/80">Test tokens have no value. Place an order and watch it fill.</p>
          <button onClick={onTrade} className="press mt-8 min-h-[54px] rounded-full bg-white px-8 text-[15px] font-semibold hover:bg-white/90" style={{ color: INK }}>
            Open the terminal
          </button>
        </div>
      </Reveal>
    </section>
  )
}

export function Landing() {
  const { setPage } = useSettings()
  const trade = () => setPage('trade')
  const agent = () => setPage('agent')
  const openAgent = (text: string) => {
    setAgentPrefill(text)
    agent()
  }
  return (
    <div className="w-full pb-4">
      <Hero onTrade={trade} onAgent={agent} onOpenAgent={openAgent} />
      <Markets onTrade={trade} />
      <Product onAgent={agent} />
      <Features />
      <LiquidityHub onChangelog={() => setPage('changelog')} />
      <Developers go={(p) => setPage(p)} />
      <Trust />
      <Faq />
      <Closing onTrade={trade} />
    </div>
  )
}
