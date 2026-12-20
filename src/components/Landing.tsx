import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { faArrowRight, faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons'
import { BRAND } from '@/brand'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { pagePath } from '@/lib/route'
import { NETWORKS } from '@/trading/networks'
import { useSettings, type Page } from '@/trading/settings'
import { setAgentPrefill } from '@/trading/agent/prefill'
import { parseCommand } from '@/trading/agent/parser'
import { interpretChat, refineStrict, type ChatContext } from '@/trading/agent/chat'
import { describeIntent } from '@/trading/agent/summary'
import { fetchCandles, fetchStats, priceDecimals } from '@/trading/market'
import { shortAddr } from '@/trading/format'
import { useBackendHealth } from '@/trading/hooks'
import { BrandVideo } from './BrandVideo'
import { Icon } from './Icon'
import { TokenBase } from './TokenIcon'
import { Badge } from './ui'
import { Reveal } from './motion'

/*
 * The landing page, set as an editorial page: large type, hairline rules instead of boxes, one indigo accent, and the
 * brand films (public/brand/video) where a section wants atmosphere. Only live or plain facts: prices come from a public
 * market feed, the proposal runs the real command parser in the browser, and the contract links are read from the chain
 * config. No user counts, volume, partners, testimonials or audit claims. Liquidity Hub is not live: its section says so
 * and shows no figures. The page background is the app wash; nothing here repaints it.
 *
 * Text on the wash uses ink at 70 to 75 percent (not the muted token, which is a little light on the wash), and flips
 * with the theme. The deep bands keep their colour in both themes.
 */

const wrap = 'mx-auto w-full max-w-[1320px]'
const h2 = 'text-4xl font-medium leading-[1.04] tracking-tight sm:text-5xl lg:text-6xl'
const lead = 'text-lg leading-relaxed text-ink/75 sm:text-xl'
const cta = 'press inline-flex min-h-[52px] items-center justify-center gap-2.5 rounded-2xl bg-tactora-indigo px-7 text-[15px] font-semibold text-white hover:bg-tactora-indigo-600'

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
  // A trigger like "drops 5%" is worked out from the live price. Without it the fixed rules would quietly read the sentence as a market order, so say so instead.
  if (ethPrice === null && /\b(drops?|falls?|dips?|rises?|jumps?|above|below|reaches|hits)\b|%/i.test(t)) return { kind: 'ask', text: 'The agent works out a trigger price from the live ETH price, which has not arrived yet. It will appear in a moment.' }
  const ctx: ChatContext = { tokens: TOKENS, quote: 'USDC', connected: false, holdings: [], prices: ethPrice ? { ETH: ethPrice } : {}, freeQuote: 0, protectedSymbols: [], activeDca: 0 }
  const strict = parseCommand(t)
  let command = t
  let parsed = strict
  if (strict.ok) {
    // "Buy 100 of ETH when it drops 5%" is a plain swap to the strict grammar, which drops the condition. The Agent reads the whole sentence, so this does too.
    const fuller = refineStrict(t, strict.intent, ctx)
    if (fuller?.kind === 'reply') return { kind: 'ask', text: fuller.text }
    if (fuller?.kind === 'command') {
      command = fuller.command
      parsed = parseCommand(fuller.command)
    }
  } else {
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

// ---------- hero ----------

/** What the agent made of the sentence. It is the real parser's answer; nothing is sent from here. */
function ReadingOut({ reading, onOpen }: { reading: Reading | null; onOpen: () => void }) {
  return (
    <div className="mt-6 min-h-[196px] border-t border-white/15 pt-5" aria-live="polite">
      {reading?.kind === 'proposal' ? (
        <>
          <p className="flex items-baseline justify-between gap-4">
            <span className="text-xl font-medium">{reading.label}</span>
            <span className="shrink-0 text-xs text-white/65">Proposal, nothing sent</span>
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
            {reading.fields.slice(0, 4).map(([k, v]) => (
              <div key={k} className="min-w-0 border-b border-white/10 pb-2">
                <dt className="text-white/65">{k}</dt>
                <dd className="num mt-0.5 truncate font-medium" title={v}>
                  {v}
                </dd>
              </div>
            ))}
          </dl>
          <button type="button" onClick={onOpen} className="mt-4 inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold underline underline-offset-4 hover:text-white/80">
            Review it in the Agent <Icon icon={faArrowRight} className="text-xs" />
          </button>
        </>
      ) : reading ? (
        <p className="max-w-md text-sm leading-relaxed text-white/80">{reading.text}</p>
      ) : (
        <p className="text-sm text-white/65">Type an order above and the agent shows what it understood.</p>
      )}
    </div>
  )
}

function Hero({ onTrade, onOpenAgent }: { onTrade: () => void; onOpenAgent: (t: string) => void }) {
  const eth = useStats('ETH-USD')
  const price = eth.data?.last ?? null
  const [text, setText] = useState(SAMPLES[0])
  const reading = useMemo(() => read(text, price), [text, price])
  return (
    <section className={clsx(wrap, 'pt-6 sm:pt-12 lg:pt-16')}>
      <div className="grid items-end gap-8 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-12">
        <h1 className="text-[2.9rem] font-medium leading-[1.02] tracking-tight sm:text-7xl lg:text-[5.6rem]">
          Trade on Arc
          <br />
          with an <span className="text-brand">AI agent</span>.
        </h1>
        <div className="lg:pb-3">
          <p className={lead}>Describe a strategy in plain words. The agent turns it into one proposal you can read, and your wallet signs it.</p>
          <div className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-3">
            <button type="button" onClick={onTrade} className={cta}>
              Open the terminal
            </button>
            <a href={pagePath('agent')} className="inline-flex min-h-[44px] items-center text-[15px] font-semibold underline underline-offset-4 hover:text-brand">
              Open the Agent
            </a>
          </div>
        </div>
      </div>

      <div className="relative isolate mt-10 overflow-hidden rounded-[32px] bg-tactora-deep text-white sm:mt-14">
        <BrandVideo id="hero-loop" priority className="absolute inset-0 -z-20 h-full w-full object-cover object-[80%_center]" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-tactora-deep via-tactora-deep/85 to-tactora-deep/50 lg:via-tactora-deep/50 lg:to-transparent" aria-hidden="true" />
        <div className="p-6 sm:p-10 lg:max-w-[52%] lg:p-12">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              onOpenAgent(text)
            }}
          >
            <label htmlFor="hero-prompt" className="text-sm text-white/75">
              Tell the agent what you want
            </label>
            <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
              <input
                id="hero-prompt"
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="min-h-[56px] min-w-0 flex-1 rounded-2xl bg-white/10 px-5 text-[15px] text-white ring-1 ring-white/20 placeholder:text-white/50"
                placeholder="Buy $100 worth of ETH when the price drops 5%"
                autoComplete="off"
              />
              <button type="submit" className="press min-h-[56px] rounded-2xl bg-white px-6 text-[15px] font-semibold text-tactora-deep hover:bg-white/90">
                Show the proposal
              </button>
            </div>
          </form>
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Examples">
            {SAMPLES.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => setText(s)}
                  className={clsx('min-h-[36px] rounded-full px-3.5 text-xs font-medium ring-1', text === s ? 'bg-white text-tactora-deep ring-white' : 'text-white/80 ring-white/25 hover:bg-white/10')}
                >
                  {s.length > 26 ? `${s.slice(0, 24)}...` : s}
                </button>
              </li>
            ))}
          </ul>
          <ReadingOut reading={reading} onOpen={() => onOpenAgent(text)} />
        </div>
      </div>
    </section>
  )
}

// ---------- every order type ----------

const ORDER_TYPES = ['Market', 'Limit', 'Stop-loss', 'Take-profit', 'Stop-limit', 'Trailing stop', 'OCO', 'DCA']

function Orders() {
  return (
    <section className={clsx(wrap, 'mt-24 sm:mt-36')} aria-labelledby="orders-title">
      <Reveal>
        <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
          <h2 id="orders-title" className={h2}>
            Every order type, one screen.
          </h2>
          <div>
            <p className="text-2xl font-medium leading-snug tracking-tight sm:text-3xl">
              <span className="block">Connect your wallet.</span>
              <span className="block">Describe the order, or fill it in.</span>
              <span className="block text-brand">Review it and sign.</span>
            </p>
            <p className={clsx(lead, 'mt-6 max-w-xl')}>Orders wait in an escrow contract and a keeper fills them at your price. Cancel any time for a refund.</p>
            <ul className="mt-10 grid grid-cols-2 gap-x-6 border-t border-ink/15 sm:grid-cols-4" aria-label="Order types">
              {ORDER_TYPES.map((o) => (
                <li key={o} className="border-b border-ink/15 py-4 text-lg font-medium">
                  {o}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- live prices ----------

function Line({ points }: { points: number[] }) {
  if (points.length < 2) return <div className="h-14" aria-hidden="true" />
  const W = 200
  const H = 56
  const lo = Math.min(...points)
  const span = Math.max(...points) - lo || 1
  const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${((i / (points.length - 1)) * W).toFixed(1)} ${(4 + (1 - (p - lo) / span) * (H - 8)).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-14 w-full text-tactora-indigo dark:text-[#9DB4FF]" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function PriceColumn({ symbol, product }: { symbol: string; product: string }) {
  const stats = useStats(product)
  const candles = useQuery({ queryKey: ['landing-candles', product], queryFn: () => fetchCandles(product, '1h', 1), refetchInterval: 120_000, staleTime: 60_000, retry: 1 })
  const points = useMemo(() => (candles.data ?? []).slice(-72).map((c) => c.close), [candles.data])
  const s = stats.data
  const up = (s?.changePct ?? 0) >= 0
  const dec = priceDecimals(s?.last ?? null)
  return (
    <div className="min-w-0 py-6 first:pt-0 last:pb-0 md:px-8 md:py-0 md:first:pl-0 md:last:pr-0">
      <p className="flex items-center gap-2.5 text-base font-medium">
        <TokenBase token={{ symbol }} size={26} />
        {symbol}
      </p>
      {s ? (
        <>
          <p className="num mt-4 truncate text-4xl font-medium tracking-tight">
            {s.last.toLocaleString(undefined, { maximumFractionDigits: dec })} <span className="text-sm font-normal text-ink/65">USD</span>
          </p>
          <p className={clsx('num mt-1 text-lg', up ? 'text-[#0B6B53] dark:text-up' : 'text-[#B3202D] dark:text-down')}>
            {up ? '+' : ''}
            {(s.changePct * 100).toFixed(2)}% <span className="text-sm text-ink/65">24h</span>
          </p>
          <div className="mt-4">
            <Line points={points} />
          </div>
        </>
      ) : stats.isError ? (
        <p className="mt-4 text-sm text-ink/75">The price feed did not answer. It will try again in a minute.</p>
      ) : (
        <div className="mt-4 space-y-3" aria-label="Loading price">
          <div className="h-10 w-40 animate-pulse rounded bg-ink/10" />
          <div className="h-6 w-24 animate-pulse rounded bg-ink/10" />
          <div className="h-14 animate-pulse rounded bg-ink/10" />
        </div>
      )}
    </div>
  )
}

function Prices() {
  return (
    <section className={clsx(wrap, 'mt-20 sm:mt-28')} aria-labelledby="prices-title">
      <Reveal>
        <div className="relative isolate overflow-hidden rounded-[32px] bg-[#EEF0FF] px-6 py-10 text-ink dark:bg-tactora-deep sm:px-10 sm:py-14 lg:px-14">
          <BrandVideo id="blades-light" className="absolute inset-0 -z-20 h-full w-full object-cover dark:hidden" />
          <div className="absolute inset-0 -z-10 bg-white/30 dark:hidden" aria-hidden="true" />
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
            <h2 id="prices-title" className="text-3xl font-medium tracking-tight sm:text-4xl">
              Live prices
            </h2>
            <a href={pagePath('markets')} className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold underline underline-offset-4 hover:text-brand">
              Open the markets <Icon icon={faArrowRight} className="text-xs" />
            </a>
          </div>
          <div className="mt-8 grid divide-y divide-ink/15 md:mt-10 md:grid-cols-3 md:divide-x md:divide-y-0">
            <PriceColumn symbol="BTC" product="BTC-USD" />
            <PriceColumn symbol="ETH" product="ETH-USD" />
            <PriceColumn symbol="SOL" product="SOL-USD" />
          </div>
          <p className="mt-8 text-xs text-ink/70">Reference prices from Coinbase Exchange, not Arc pool prices.</p>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- around the order ----------

const AROUND: { title: string; body: string }[] = [
  { title: 'Agent', body: 'Plain words become one proposal you can read. It understands English, Bangla and Hindi.' },
  { title: 'Strategy Builder', body: 'Write the rules once: entries, exits and DCA. The Agent turns them into one confirmation.' },
  { title: 'Execution engine', body: 'Orders wait in escrow and a keeper fills them at your price. Anyone can run a keeper.' },
  { title: 'Bridge', body: 'Move USDC to Arc and back with Circle CCTP. You sign each step in your own wallet.' },
  { title: 'Passkey wallet', body: 'An optional smart wallet you open with a passkey, where the operator has turned it on.' },
  { title: 'Dashboard', body: 'Balances, open orders, history and fees in one place, read from the chain and the indexer.' },
]

function Around() {
  return (
    <section className={clsx(wrap, 'mt-24 sm:mt-36')} aria-labelledby="around-title">
      <Reveal>
        <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
          <h2 id="around-title" className={h2}>
            Everything around the order.
          </h2>
          <ul className="border-t border-ink/15">
            {AROUND.map((f) => (
              <li key={f.title} className="grid gap-1.5 border-b border-ink/15 py-6 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-8">
                <h3 className="text-xl font-medium sm:text-2xl">{f.title}</h3>
                <p className="leading-relaxed text-ink/75">{f.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- Liquidity Hub: not live, said plainly ----------

const HUB_PLANS = ['Pools you can read before you deposit.', 'Your positions next to your orders in the Dashboard.', 'The same rule as the rest: your wallet signs, nothing is held for you.']

function LiquidityHub() {
  return (
    <section id="liquidity-hub" className={clsx(wrap, 'mt-20 sm:mt-28')} aria-labelledby="hub-title">
      <Reveal>
        <div className="grid gap-10 rounded-[32px] bg-tactora-deep px-6 py-12 text-white sm:px-10 sm:py-16 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-16 lg:px-14 lg:py-20">
          <div>
            <span className="inline-flex rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-white">Coming soon</span>
            <h2 id="hub-title" className="mt-6 text-5xl font-medium leading-[1.02] tracking-tight sm:text-6xl lg:text-7xl">
              Liquidity Hub
            </h2>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-white/80">A place to provide liquidity on Arc. It is not live yet, so there is nothing to deposit into today.</p>
            <a href={pagePath('changelog')} className="press mt-8 inline-flex min-h-[48px] items-center gap-2.5 rounded-2xl bg-white px-6 text-sm font-semibold text-tactora-deep hover:bg-white/90">
              Follow progress in the changelog <Icon icon={faArrowRight} className="text-xs" />
            </a>
          </div>
          <div className="flex flex-col justify-end">
            <ul className="border-t border-white/20">
              {HUB_PLANS.map((t) => (
                <li key={t} className="border-b border-white/20 py-5 text-base leading-relaxed text-white/85 sm:text-lg">
                  {t}
                </li>
              ))}
            </ul>
            <p className="mt-5 text-xs leading-relaxed text-white/65">No yields, volumes or dates are shown because none exist yet. This is a plan, not an offer.</p>
          </div>
        </div>
      </Reveal>
    </section>
  )
}

// ---------- for builders ----------

const BUILD: { page: Extract<Page, 'docs' | 'api' | 'sdk'>; title: string; body: string; badge?: string }[] = [
  { page: 'docs', title: 'Docs', body: 'How swaps, orders, DCA, the Agent and the bridge work, and what they cost.' },
  { page: 'api', title: 'API reference', body: 'Quotes, tokens, market data and the Agent chat route, with sample requests.' },
  { page: 'sdk', title: 'SDK', body: 'The plan for a typed client. Not published yet, so use the REST API for now.', badge: 'Preview' },
]

function Developers() {
  return (
    <section className={clsx(wrap, 'mt-24 sm:mt-36')} aria-labelledby="build-title">
      <Reveal>
        <h2 id="build-title" className={h2}>
          Build on it.
        </h2>
        <ul className="mt-10 border-t border-ink/15 sm:mt-14">
          {BUILD.map((c) => (
            <li key={c.page} className="border-b border-ink/15">
              <a href={pagePath(c.page)} className="group grid items-center gap-2 py-7 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:gap-10 sm:py-9">
                <span className="flex items-center gap-3 text-3xl font-medium tracking-tight transition-colors group-hover:text-brand sm:text-5xl">
                  {c.title}
                  {c.badge && <Badge tone="mute">{c.badge}</Badge>}
                </span>
                <span className="leading-relaxed text-ink/75">{c.body}</span>
                <Icon icon={faArrowRight} className="hidden text-lg transition-transform group-hover:translate-x-1 sm:block" />
              </a>
            </li>
          ))}
        </ul>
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
    <a className="num inline-flex items-center gap-1.5 font-medium underline underline-offset-2 hover:text-brand" href={href} target="_blank" rel="noopener noreferrer">
      {label} <Icon icon={faArrowUpRightFromSquare} className="text-[10px]" />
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
    <section className={clsx(wrap, 'mt-20 sm:mt-28')} aria-labelledby="trust-title">
      <Reveal>
        <h2 id="trust-title" className="text-3xl font-medium tracking-tight sm:text-4xl">
          What to know before you trade.
        </h2>
        <div className="mt-8 grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
          {cells.map((c) => (
            <div key={c.title} className="border-t border-ink/15 pt-5">
              <h3 className="text-lg font-semibold">{c.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink/75">{c.body}</p>
            </div>
          ))}
        </div>
        <p className="mt-8 max-w-3xl text-sm leading-relaxed text-ink/75">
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
    <section className={clsx(wrap, 'mt-24 sm:mt-36')} aria-labelledby="faq-title">
      <Reveal>
        <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
          <h2 id="faq-title" className={h2}>
            Before you start.
          </h2>
          <div className="border-t border-ink/15">
            {FAQ.map((f) => (
              <details key={f.q} className="group border-b border-ink/15">
                <summary className="flex min-h-[68px] cursor-pointer list-none items-center justify-between gap-6 py-4 text-lg font-medium sm:text-xl">
                  {f.q}
                  <span className="num text-2xl font-normal text-ink/65 group-open:hidden" aria-hidden="true">
                    +
                  </span>
                  <span className="num hidden text-2xl font-normal text-ink/65 group-open:inline" aria-hidden="true">
                    -
                  </span>
                </summary>
                <p className="max-w-2xl pb-6 leading-relaxed text-ink/75">{f.a}</p>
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
    <section className={clsx(wrap, 'mb-6 mt-24 sm:mt-36')} aria-labelledby="closing-title">
      <Reveal>
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-16">
          <div>
            <h2 id="closing-title" className="text-5xl font-medium leading-[1.02] tracking-tight sm:text-7xl">
              Try it on Arc Testnet first.
            </h2>
            <p className={clsx(lead, 'mt-6 max-w-md')}>Test tokens have no value. Place an order and watch it fill.</p>
            <button type="button" onClick={onTrade} className={clsx(cta, 'mt-8')}>
              Open the terminal
            </button>
          </div>
          <div className="relative isolate mx-auto aspect-square w-full max-w-[420px] overflow-hidden rounded-[32px] bg-tactora-indigo lg:max-w-none">
            <BrandVideo id="mark-indigo" className="absolute inset-0 h-full w-full object-cover" />
          </div>
        </div>
      </Reveal>
    </section>
  )
}

export function Landing() {
  const { setPage } = useSettings()
  const trade = () => setPage('trade')
  const openAgent = (text: string) => {
    setAgentPrefill(text)
    setPage('agent')
  }
  return (
    <div className="w-full pb-4">
      <Hero onTrade={trade} onOpenAgent={openAgent} />
      <Orders />
      <Prices />
      <Around />
      <LiquidityHub />
      <Developers />
      <Trust />
      <Faq />
      <Closing onTrade={trade} />
    </div>
  )
}
