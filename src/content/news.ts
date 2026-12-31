/*
 * Announcements and the changelog, one shape for both. The site reads them from the backend (GET /api/news), where a platform
 * admin writes them; BUILTIN_NEWS is what the backend starts with and what the pages show when it cannot be reached. Every
 * entry here comes from the project notes: dates are the days the work landed, and nothing promises a date.
 *
 * Shared by the browser and the server, so it holds no browser or server code.
 */

export type NewsKind = 'announcement' | 'changelog'

export const ANNOUNCEMENT_CATEGORIES = ['Product', 'Agent', 'Developers', 'Brand', 'Security'] as const
export const CHANGE_TAGS = ['Feature', 'Improvement', 'Fix', 'Reliability', 'Contracts', 'Design'] as const

export interface NewsLink {
  label: string
  href: string
}

export interface NewsInput {
  kind: NewsKind
  /** The day it is about, as YYYY-MM-DD. */
  date: string
  title: string
  summary: string
  /** An announcement category, or a changelog tag. */
  category: string
  /** Changelog bullet points. */
  points: string[]
  link: NewsLink | null
  /** Announced but not live yet. */
  soon: boolean
  /** Shown first. */
  pinned: boolean
  /** A draft is only visible in the admin. */
  published: boolean
}

export interface NewsPost extends NewsInput {
  id: string
  updatedAt: number
}

export const categoriesFor = (kind: NewsKind): readonly string[] => (kind === 'announcement' ? ANNOUNCEMENT_CATEGORIES : CHANGE_TAGS)

export const NEWS_LIMITS = { title: 140, summary: 1200, points: 12, point: 300, linkLabel: 40, href: 300 } as const

/** A link we are willing to publish: a page of this site, or an https address. */
export function safeHref(href: string): boolean {
  if (href.length > NEWS_LIMITS.href) return false
  // A browser drops tabs and newlines from an address, so "/<tab>/evil.example" would leave the site: no control characters or spaces at all.
  if (/[\u0000-\u0020\u007f]/.test(href)) return false
  if (href.startsWith('/')) return !href.startsWith('//') && !href.includes('\\')
  return /^https:\/\/[^\s]+$/.test(href)
}

const realDay = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(`${s}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}

const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : '')

/** Checks what an admin sends before it is saved. Unknown fields are ignored; anything out of range is refused with a reason. */
export function parseNewsInput(raw: unknown): { ok: true; value: NewsInput } | { ok: false; message: string } {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const no = (message: string) => ({ ok: false as const, message })
  const kind = o.kind === 'announcement' || o.kind === 'changelog' ? o.kind : null
  if (!kind) return no('Choose announcement or changelog.')
  const date = text(o.date)
  if (!realDay(date)) return no('The date must be a real day written as YYYY-MM-DD.')
  const title = text(o.title)
  if (title.length < 3 || title.length > NEWS_LIMITS.title) return no(`The title needs 3 to ${NEWS_LIMITS.title} characters.`)
  const summary = text(o.summary)
  if (summary.length < 1 || summary.length > NEWS_LIMITS.summary) return no(`The text needs 1 to ${NEWS_LIMITS.summary} characters.`)
  const category = text(o.category)
  if (!categoriesFor(kind).includes(category)) return no(`Choose one of: ${categoriesFor(kind).join(', ')}.`)
  const rawPoints = Array.isArray(o.points) ? o.points : []
  const points = rawPoints.map(text).filter(Boolean)
  if (points.length > NEWS_LIMITS.points || points.some((p) => p.length > NEWS_LIMITS.point)) return no(`At most ${NEWS_LIMITS.points} points of ${NEWS_LIMITS.point} characters each.`)
  let link: NewsLink | null = null
  if (o.link !== null && o.link !== undefined) {
    const l = o.link as Record<string, unknown>
    const label = text(l.label)
    const href = text(l.href)
    if (label || href) {
      if (label.length < 1 || label.length > NEWS_LIMITS.linkLabel) return no(`The link label needs 1 to ${NEWS_LIMITS.linkLabel} characters.`)
      if (!safeHref(href)) return no('The link must be a page of this site (starting with /) or an https address.')
      link = { label, href }
    }
  }
  return { ok: true, value: { kind, date, title, summary, category, points, link, soon: o.soon === true, pinned: o.pinned === true, published: o.published !== false } }
}

/** Newest first; pinned announcements lead. The changelog is a timeline, so pinning does not reorder it. */
export function sortNews(list: NewsPost[]): NewsPost[] {
  return [...list].sort((a, b) => (a.kind === 'announcement' && b.kind === 'announcement' ? Number(b.pinned) - Number(a.pinned) : 0) || b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

const at = (date: string) => Date.parse(`${date}T12:00:00Z`)

const announce = (id: string, date: string, category: (typeof ANNOUNCEMENT_CATEGORIES)[number], title: string, summary: string, link: NewsLink | null, extra: Partial<Pick<NewsPost, 'soon' | 'pinned'>> = {}): NewsPost => ({
  id,
  kind: 'announcement',
  date,
  title,
  summary,
  category,
  points: [],
  link,
  soon: false,
  pinned: false,
  published: true,
  updatedAt: at(date),
  ...extra,
})

const change = (id: string, date: string, category: (typeof CHANGE_TAGS)[number], title: string, summary: string, points: string[]): NewsPost => ({
  id,
  kind: 'changelog',
  date,
  title,
  summary,
  category,
  points,
  link: null,
  soon: false,
  pinned: false,
  published: true,
  updatedAt: at(date),
})

export const BUILTIN_NEWS: NewsPost[] = [
  announce('a-ask-ai', '2026-12-28', 'Agent', 'Ask AI, on every page', 'The Agent opens beside any page, reads what is on your screen and answers with live market figures. It still builds a plan, reads it back and waits for your yes before anything is signed.', { label: 'Open the Agent', href: '/agent' }),
  announce('a-mainnet', '2026-12-27', 'Product', 'Tactora runs on Arc with real funds', 'Market swaps, orders, DCA plans and the bridge work with real USDC on Arc. The order contract is unaudited, so start small and risk only what you can lose.', { label: 'Read the docs', href: '/docs' }),
  announce('a-brand-kit', '2026-12-20', 'Brand', 'A new logo, a new typeface and a brand kit', 'The mark is redrawn as clean vectors, the interface uses Geist, and the brand has its own page with downloads and colour values.', { label: 'Open the brand kit', href: '/brand-kit' }),
  announce('a-docs-api', '2026-12-20', 'Developers', 'Docs and API reference', 'The user docs and the reference for the HTTP API behind the app are live.', { label: 'Open the API reference', href: '/api-reference' }),
  announce('a-liquidity-hub', '2026-12-20', 'Product', 'Liquidity Hub is coming', 'A place to provide liquidity on Arc from your own wallet and follow your position next to your orders. It is not live yet.', null, { soon: true }),
  announce('a-five-languages', '2026-12-10', 'Agent', 'The Agent answers in five languages', 'English, Bangla, Banglish, Hindi and Hinglish. It still reads every plan back and waits for your yes, in any of them.', { label: 'About the Agent', href: '/docs/agent' }),

  change('c-site-polish', '2026-12-29', 'Design', 'A cleaner site: header, settings, markets and news', 'The pages you use most are tidier, and news now comes from the admin.', [
    'Settings open in a side panel over the page you are on.',
    'Bigger dialogs, a new More menu and a notification bell for announcements.',
    'The Markets page starts with live figures instead of a banner.',
    'The API reference can send real read requests from the page. The SDK preview is gone.',
    'A shorter brand kit and a new site icon: the white mark on indigo.',
  ]),
  change('c-context-agent', '2026-12-28', 'Feature', 'An Agent that knows what you are looking at', 'Answers use the page you are on, live market data and, if you allow it, your rounded account figures.', [
    'Suggested trades fill the order form. Nothing runs without your confirmation and your wallet.',
    'A second model provider takes over when the first one fails.',
    'Without a model key on the server, the built-in rules still answer.',
  ]),
  change('c-terminal-dashboard', '2026-12-28', 'Design', 'New Trade, Dashboard and Agent screens', 'A tighter terminal and a dashboard built from your own trade log.', [
    'Trade has a market list, the pool trades and the order panel side by side.',
    'The Dashboard shows profit and loss, fees, allocation and history.',
    'The Agent page is restructured, with a panel beside every other page.',
  ]),
  change('c-mainnet-only', '2026-12-27', 'Improvement', 'Arc only, with real funds', 'The test network and its tools are gone. Tactora runs on Arc with real USDC.', [
    'The network switch, the faucet, the test tokens and the test routers are removed.',
    'The order, forwarder and bridge contracts are deployed on Arc. They are unaudited.',
    'Charts stay inside the free data limit, and a chart that has to wait shows as loading instead of failing.',
    'In the Agent, "btc" and "eth" mean cirBTC and WETH.',
  ]),
  change('c-brand', '2026-12-20', 'Design', 'A new logo, the Geist typeface and a brand kit', 'The mark is redrawn as clean vectors and the whole interface moves to Geist.', [
    'A vector logo with colour, one-colour and reversed versions, and app icons that stay readable at 16 px.',
    'Geist and Geist Mono replace DM Sans, so columns of prices line up.',
    'New Docs, API reference, Changelog and Announcements pages, and a cleaner mobile bottom bar.',
  ]),
  change('c-wording', '2026-12-10', 'Improvement', 'The Agent understands far more wording', 'Plain sentences, typos and mixed languages now turn into the same strict commands.', [
    'Wider reading of English, Bangla, Banglish, Hindi and Hinglish, number words, swap and convert, and "between X and Y".',
    'A short answer continues the question the Agent just asked.',
    'A "Not quite? Change it" button on every "I read that as".',
  ]),
  change('c-strategy-studio', '2026-12-09', 'Feature', 'Strategy Studio and a steadier backend', 'Write a strategy as a sentence or build it with a form, check it, and activate it with one confirmation.', [
    'Strategies are checked before activation and run as one combined confirmation, never by themselves.',
    'Saved in the browser and, after sign-in, in the database, with a log of every status change.',
    'The keeper and indexer retry with growing pauses and restart a stalled loop.',
  ]),
  change('c-markets', '2026-12-08', 'Feature', 'Markets page, bridge both ways and backup market data', 'A board of Arc markets and a second source for pool data.', [
    'Markets lists Arc pools with price, change, volume and liquidity.',
    'The bridge moves USDC from other chains to Arc and back. The fee is read from the contract.',
    'A second pool source keeps the board filled when one service is down.',
  ]),
  change('c-gasless', '2026-12-04', 'Contracts', 'Gasless orders and the CCTP bridge', 'Sign a request and let the relayer pay the gas, and move USDC to Arc with Circle CCTP V2.', [
    'Create and cancel can be signed as typed requests, with daily and per-wallet limits.',
    'Agent strategies: bracket, TWAP, ladder, close part with the stop moved, cancel by price, deposit.',
  ]),
  change('c-agent-page', '2026-12-03', 'Feature', 'The Agent page grows up', 'A saved conversation, voice, reports and a longer list of things it can answer.', [
    'One saved conversation per wallet, with older messages on request.',
    'Voice input and spoken replies, muted by default. Audio is never stored.',
    'Reports for profit and loss, volume, fees and allocation, drawn from live data.',
  ]),
  change('c-contract-v3', '2026-12-01', 'Contracts', 'Order contract v3', 'Every fee in USDC, a flat keeper fee, and every operating setting behind a ceiling and a timelock.', [
    'A protocol fee and a flat keeper fee, both paid in USDC only.',
    'Raises of fees and cuts of the delay wait behind the timelock. Drops are instant.',
    'Unaudited.',
  ]),
  change('c-kyber', '2026-11-12', 'Feature', 'Market swaps routed through KyberSwap on Arc', 'The quote gateway reaches KyberSwap on Arc without a key, and checks every transaction before you sign.', [
    'The browser decodes the transaction and refuses anything that does not match your request.',
    'The gateway ranks providers by guaranteed output and drops ones that fail or time out.',
  ]),
]
