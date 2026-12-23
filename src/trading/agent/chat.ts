/**
 * The conversational layer in front of the command grammar. It costs nothing to run: no network call, no model.
 *
 * It does three things:
 *  1. Reads plain wording ("sell half my bitcoin if it falls to 80k") and rewrites it into one command of the
 *     fixed grammar. The rewrite is shown to the user, and the normal parser, plan, readback and wallet
 *     confirmation still follow. Nothing here can send a transaction.
 *  2. Answers questions about the order types and the agent from a fixed set of explanations.
 *  3. Suggests setups from what the user holds, using simple risk rules. These are not forecasts.
 *
 * Anything it cannot read returns `none`, and the caller may then ask an optional language model, which is
 * held to the same rule: it may only produce text that the strict parser accepts.
 */
import { parseCommand, type Intent } from './parser'
import { detectLanguage, normalizeForRules, tr } from './lang'
import { resolveTokenWord, type ChatToken } from './tokenWords'

export { resolveTokenWord }
export type { ChatToken }


export interface Holding {
  symbol: string
  /** Wallet balance plus anything escrowed, in whole tokens. */
  amount: number
  /** Oracle price in the quote currency, or null when the token has no feed. */
  price: number | null
}

export interface ChatContext {
  tokens: ChatToken[]
  quote: string
  connected: boolean
  holdings: Holding[]
  /** Oracle price per tradable token symbol, in the quote currency. */
  prices: Record<string, number>
  /** Free quote currency in the wallet (USDC). */
  freeQuote: number
  /** Tokens that already have an open stop-loss, OCO, trailing or stop-limit order. */
  protectedSymbols: string[]
  activeDca: number
  /** The chain has not answered yet, so the holdings and balances above are not facts. */
  unread?: boolean
}

export interface Suggestion {
  label: string
  command: string
  why: string
  /** `fill` puts the command in the input so the user can edit numbers; `run` sends it for a readback. */
  mode: 'run' | 'fill'
}

export type ChatResult =
  | { kind: 'command'; command: string; note: string }
  | { kind: 'reply'; text: string; suggestions?: Suggestion[]; /** The reply asks for a missing detail, so a short answer next continues this request. */ asks?: boolean }
  | { kind: 'none' }

// ---------- small helpers ----------

/** A price printed so it reads naturally at any size, with no thousands separators (the parser wants plain numbers). */
export function fmtPrice(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1000) return String(Math.round(n))
  if (n >= 1) return String(Number(n.toFixed(2)))
  return String(Number(n.toPrecision(4)))
}

const fmtAmount = (n: number) => String(Number(n.toFixed(6)))
const usd = (n: number) => String(Math.floor(n * 100) / 100)

const BUY_WORDS = new Set(['buy', 'purchase', 'get', 'accumulate', 'invest', 'long', 'grab', 'stack'])
const SELL_WORDS = new Set(['sell', 'dump', 'exit', 'offload', 'liquidate', 'close'])
const PROTECT_WORDS = new Set(['protect', 'safeguard', 'secure', 'hedge', 'insure', 'stoploss', 'sl'])
const DOWN_WORDS = new Set(['drops', 'drop', 'falls', 'fall', 'dips', 'dip', 'below', 'under', 'crashes', 'decline', 'declines', 'down', 'lower'])
const UP_WORDS = new Set(['rises', 'rise', 'pumps', 'pump', 'above', 'over', 'reaches', 'reach', 'hits', 'hit', 'target', 'up', 'higher', 'exceeds', 'climbs'])
const PRICE_PREPS = new Set(['at', 'to', 'below', 'under', 'above', 'over', 'reaches', 'reach', 'hits', 'hit', 'target', 'around', 'near', 'than', 'exceeds', 'of'])
const QUOTE_NOUNS = new Set(['usdc'])
const DURATION: Record<string, number> = { day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30 }
const ALL_WORDS = new Set(['all', 'everything', 'whole', 'entire', 'full'])

function prep(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/(\d+(?:\.\d+)?)\s*k\b/g, (_m, n: string) => String(Number(n) * 1000))
    .replace(/\$\s*(\d+(?:\.\d+)?)/g, '$1 usdc ')
    .replace(/\b(dollars?|bucks?|usd|usdt|usdc)\b/g, 'usdc')
    .replace(/(\d)\s*(%|percent|pct)/g, '$1%')
    .replace(/\busdc\s+(?:a|per|each)\s+(day|week|month|hour)\b/g, 'usdc every $1')
    .replace(/\b(a|an|one)\s+(day|week|month)\b/g, '1 $2')
    .replace(/stop[\s_-]*loss/g, 'stoploss')
    .replace(/take[\s_-]*profit/g, 'takeprofit')
    .replace(/trailing[\s_-]*stop|trail\b/g, 'trailing')
    .replace(/[^\w.%@\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

interface Slots {
  words: string[]
  token: ChatToken | null
  tokenWord: string | null
  usdc: number | null
  tokenAmount: number | null
  pcts: number[]
  prices: number[]
  days: number | null
  /** Numbers that no other rule claimed, such as the 130 in "set stop loss all sol 130". */
  bare: number[]
  all: boolean
  half: boolean
}

function readSlots(text: string, tokens: ChatToken[]): Slots {
  const words = prep(text).split(' ').filter(Boolean)
  const s: Slots = { words, token: null, tokenWord: null, usdc: null, tokenAmount: null, pcts: [], prices: [], days: null, bare: [], all: false, half: false }
  for (const w of words) {
    if (/^\d/.test(w) || QUOTE_NOUNS.has(w) || BUY_WORDS.has(w) || SELL_WORDS.has(w)) continue
    const t = resolveTokenWord(w, tokens)
    if (t && !s.token) {
      s.token = t
      s.tokenWord = w
    }
  }
  let between = 0
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w === 'between') between = 2
    if (ALL_WORDS.has(w)) s.all = true
    if (w === 'half') s.half = true
    if (!/^\d+(?:\.\d+)?%?$/.test(w)) continue
    const prev = words[i - 1] ?? ''
    const next = words[i + 1] ?? ''
    if (w.endsWith('%')) {
      s.pcts.push(Number(w.slice(0, -1)))
      continue
    }
    const n = Number(w)
    if (between > 0) {
      s.prices.push(n)
      between -= 1
    } else if (next in DURATION) s.days = (s.days ?? 0) + n * DURATION[next]
    else if (PRICE_PREPS.has(prev) && !(prev === 'of' && QUOTE_NOUNS.has(next))) s.prices.push(n)
    else if (QUOTE_NOUNS.has(next) || QUOTE_NOUNS.has(prev)) s.usdc ??= n
    else if (resolveTokenWord(next, tokens)) s.tokenAmount ??= n
    else if (prev === 'for' || next === 'times') s.days ??= n
    else s.bare.push(n)
  }
  return s
}

const has = (words: string[], set: Set<string>) => words.some((w) => set.has(w))

function frequency(words: string[]): 'hourly' | 'daily' | 'weekly' | 'monthly' | null {
  const t = words.join(' ')
  if (/\b(hourly|every hour|each hour|per hour)\b/.test(t)) return 'hourly'
  if (/\b(daily|every day|each day|per day|everyday)\b/.test(t) || /\busdc 1 day\b/.test(t)) return 'daily'
  if (/\b(weekly|every week|each week|per week)\b/.test(t) || /\busdc 1 week\b/.test(t)) return 'weekly'
  if (/\b(monthly|every month|each month|per month)\b/.test(t) || /\busdc 1 month\b/.test(t)) return 'monthly'
  return null
}

// ---------- fixed explanations ----------

interface Topic {
  match: RegExp
  title: string
  text: string
  example: string
}

const TOPICS: Topic[] = [
  {
    match: /(lose|loss|lost).*(more than|extra|beyond)|more than (i|you|my) (put|invest|deposit)|negative balance|\bowe\b|go below zero/,
    title: 'Losing more than you put in',
    text: 'No. There is no leverage or borrowing, and an order only holds what you escrowed, so you can never owe more than you put in. A stop-loss is not a guaranteed price though: in a fast fall it can fill below your stop, up to the slippage limit you set, or not fill if the market is past it.',
    example: 'orders',
  },
  {
    match: /(cancel|cancelling|canceling).*(fee|cost|charge|pay)|(fee|cost|charge).*(cancel)/,
    title: 'Cancel fee',
    text: 'The platform and keeper fees are taken when an order fills, not when you cancel. Cancelling returns the escrow in full and costs only the network gas, which on Arc is paid in USDC.',
    example: 'orders',
  },
  {
    match: /stop[\s-]*limit/,
    title: 'Stop-limit',
    text: 'A stop-limit has two prices. When the oracle price reaches the stop price the order activates, and it then sells only at your limit price or better. That avoids a bad fill in a sudden drop, but if the market is already below your limit it may not fill at all.',
    example: 'stop limit 0.001 tBTC stop 80000 limit 79000',
  },
  {
    match: /(which|what) (network|chain)s?\b|arc (testnet|mainnet) (or|vs)|testnet (or|vs) mainnet/,
    title: 'Networks',
    text: 'Tactora runs on Arc. Arc Testnet uses test tokens with no value, and Arc Mainnet uses real funds. Use the network switch in the app to change between them. Orders and DCA need the order contract on that network.',
    example: 'status',
  },
  {
    match: /deposit|withdraw|top up|add funds|fund my|move (my )?(funds|money)/,
    title: 'Deposit and withdraw',
    text: 'There is no deposit. Your funds stay in your own wallet, and Tactora only holds the escrow of an open order or DCA plan, which you can cancel to get back at any time. To add funds, send USDC to your wallet address on Arc; to move funds out, send them from your wallet as usual.',
    example: 'balance',
  },
  {
    match: /contact|customer support|discord|telegram|twitter|where (is|are) (the )?(community|socials|links)/,
    title: 'Official links',
    text: 'The official links, when the operator has set them, are on the Home page. I will not guess a handle or an address from memory, so check the site itself before you trust a link.',
    example: 'help',
  },
  {
    match: /(not|never|didnt|doesnt|isnt|wont)\s+(\w+\s+)?(execut|fill|trigger|run)|\b(stuck|pending)\b|ready to execute|waiting for trigger|(execute|fill|trigger)\w*\s+(hoy|hocche|hoyni|hoinai|hobe)|hoy\s*nai|hoyni|hocche na|hoche na|\bkeno\b.*\b(order|execute|fill)|when (will|does|is) (my |the |it )?.*(execut|fill|trigger)|\bkokhon\b.*(execut|fill|trigger)/,
    title: 'Why an order is waiting',
    text: 'Waiting for trigger means the oracle price has not reached your level. Ready to execute means it has, and a keeper has not filled it yet, or the market is worse than your limit or minimum output. The trigger uses the contract oracle, not the chart, so the two can differ (on testnet the oracle is a test price you can move in Testnet tools). You can cancel any open order and get the escrow back.',
    example: 'orders',
  },
  {
    match: /oracle|chart price|reference price|price (is )?(different|mismatch|not same)|dam (alada|mile)/,
    title: 'Oracle price',
    text: 'The oracle is the on-chain price feed the order contract reads to decide when an order triggers (Chainlink on mainnet, a test feed on testnet). The chart is a reference price from Coinbase or a DEX pool, so it can differ from the oracle. An order always follows the oracle.',
    example: 'price tBTC',
  },
  {
    match: /what is tactora|about tactora|tactora (ki|kya)|what does tactora/,
    title: 'Tactora',
    text: 'Tactora is a non-custodial trading terminal on Arc. You swap at market, set limit, stop-loss, take-profit, trailing and OCO orders, run DCA, and watch your portfolio. Your wallet signs everything and orders are escrowed in a contract only you can cancel. The Agent page lets you type these in plain words.',
    example: 'help',
  },
  {
    match: /leverage|margin|futures|perp|bridge|bridging|lend|borrow|loan|fiat|credit card|bank transfer|buy with card/,
    title: 'Not offered',
    text: 'Tactora does not offer lending, bridging, leverage, futures or buying with a card. It is a swap and order terminal: market swaps, limit, stop-loss, take-profit, trailing, OCO and DCA.',
    example: 'help',
  },
  {
    match: /predict|prediction|will .*(go up|pump|moon|dump|crash)|best coin|which coin (to|should)|should i (buy|sell|invest)|financial advice/,
    title: 'Advice',
    text: 'I cannot predict prices or tell you what to buy or sell, and I am not a financial adviser. I can set up the order you decide on, such as a stop-loss or a DCA, or suggest risk rules from what you hold.',
    example: 'what should i do',
  },
  {
    match: /stoploss|stop loss/,
    title: 'Stop-loss',
    text: 'A stop-loss sells your token when the price falls to a level you choose, to limit a loss. Here it is an escrowed order: the tokens sit in the contract until a keeper fills it. It follows the contract oracle, which can lag the market, and a triggered order is not guaranteed to fill.',
    example: 'stop loss 0.001 tBTC at 80000',
  },
  {
    match: /takeprofit|take profit/,
    title: 'Take-profit',
    text: 'A take-profit sells when the price rises to your target, so a gain is locked in without watching the screen. Same mechanics as a stop-loss: escrow, oracle price, keeper.',
    example: 'take profit 0.001 tBTC at 100000',
  },
  {
    match: /trailing/,
    title: 'Trailing stop',
    text: 'A trailing stop follows the highest price by a percentage you choose. If the price rises the stop rises with it; if it falls by that percentage the order triggers. A keeper has to record each new high, so it can lag.',
    example: 'trailing stop 0.001 tBTC 5%',
  },
  {
    match: /\boco\b|one cancels/,
    title: 'OCO',
    text: 'OCO is one escrow with two exits: a stop-loss below and a take-profit above. Whichever price is hit first runs and the other can never run.',
    example: 'oco 0.001 tBTC sl 80000 tp 100000',
  },
  {
    match: /\bdca\b|dollar cost|recurring|averag/,
    title: 'DCA',
    text: 'DCA buys a fixed amount on a schedule (hourly, daily, weekly or monthly) instead of all at once, so you do not depend on one price. The budget is escrowed up front; you can pause, resume or cancel and take back what is left. An optional price cap skips buys above it.',
    example: 'dca 1 USDC into tBTC daily for 7 days',
  },
  {
    match: /\blimit\b/,
    title: 'Limit order',
    text: 'A limit order waits for your price. A limit buy spends your USDC only when the price is at or below the level; a limit sell sells your token only at or above it. It is escrowed until a keeper fills it or you cancel.',
    example: 'limit buy tBTC 5 USDC at 70000',
  },
  {
    match: /slippage/,
    title: 'Slippage',
    text: 'Slippage is how much worse than the quote you accept. The readback shows the minimum you will receive, and the router rejects the swap if the output is lower. The default comes from Settings > Trading.',
    example: 'buy 10 USDC of tBTC',
  },
  {
    match: /keeper/,
    title: 'Keepers',
    text: 'A keeper is any wallet that calls execute on an order whose condition is met. It earns a small fee in USDC for its gas (a flat amount per execution, shown in the order form, capped by the contract). Orders do not run if no keeper is running.',
    example: 'orders',
  },
  {
    match: /testnet|test token|test usdc|faucet|fake money|demo|practice/,
    title: 'Testnet',
    text: 'Arc Testnet uses test tokens (tBTC, tETH, tSOL) and test USDC with no value. Get test USDC with the Get test USDC button (faucet.circle.com) and use Testnet tools on the Trade page to move the test price and trigger orders. Switch networks in the header; mainnet uses real funds.',
    example: 'balance',
  },
  {
    match: /mainnet|real money|real funds|live trading/,
    title: 'Mainnet',
    text: 'Arc Mainnet uses real funds. Market swaps route through KyberSwap or 0x and need nothing else. Orders and DCA need the order contract to be deployed on that network, which is unaudited, so start small. Use the header switch to move between Testnet and Mainnet.',
    example: 'price tBTC',
  },
  {
    match: /connect|metamask|passkey|fingerprint|face id|login|log in|sign in|sign up|create (a )?wallet/,
    title: 'Wallet',
    text: 'Press Connect in the header. Use a browser wallet such as MetaMask, or a passkey wallet (fingerprint or Face ID) if it is offered. Tactora never sees a key and your wallet approves every transaction. Gas is paid in USDC.',
    example: 'balance',
  },
  {
    match: /refund|expire|expiry|escrow|cancel(l)?ing|how (do i|to|can i) cancel|get my (money|funds|tokens|usdc) back/,
    title: 'Cancel and refund',
    text: 'Only you can cancel an open order or DCA. Cancelling returns the escrow in full; an expired order can be refunded the same way. Use the Cancel button in the orders table, or type cancel order and its number.',
    example: 'orders',
  },
  {
    match: /minimum|min order|too small|smallest|dust/,
    title: 'Minimum order size',
    text: 'The contract owner sets a minimum order size, and an order below it is refused with a clear message in the form. Market swaps are not limited by it.',
    example: 'limit buy tBTC 5 USDC at 70000',
  },
  {
    match: /\bgas\b|network fee|transaction fee/,
    title: 'Gas',
    text: 'On Arc, gas is paid in USDC, so there is no other token to hold. One USDC balance covers trades and fees. On testnet gas can be sponsored for passkey wallets.',
    example: 'balance',
  },
  {
    match: /which (tokens|coins)|what (tokens|coins)|supported (tokens|coins)|token list|coin list/,
    title: 'Tokens',
    text: 'The token picker on Trade lists what you can trade on the selected network. On mainnet market swaps work for any token the aggregator can route; orders need a price feed on the contract for that token. On testnet the tokens are tBTC, tETH and tSOL.',
    example: 'price tBTC',
  },
  {
    match: /dashboard|admin|shortcut|where (is|do i find|can i find)/,
    title: 'Where things are',
    text: 'Trade has the swap and order forms, chart and orders table. Dashboard shows your portfolio and positions. Agent is this chat. Settings has theme, slippage, expiry and a privacy mode that blurs balances. Admin is for the operator. Press g then t, d, a or s to jump between pages.',
    example: 'help',
  },
  {
    match: /\bfees?\b|cost|charge/,
    title: 'Fees',
    text: 'Orders pay a small flat keeper fee and a platform fee when they fill, both in USDC; the order form shows them before you confirm. Market swaps may carry the platform fee too, as a line in the readback. Gas is paid in USDC.',
    example: 'buy 10 USDC of tBTC',
  },
  {
    match: /safe|custody|trust|rug|audit|hack|secure/,
    title: 'Safety',
    text: 'Non-custodial: market swaps go from your wallet through an aggregator router, and orders are escrowed in a contract that only you can cancel. The contract is unaudited, the oracle can lag, and your wallet approves every transaction. Size your risk accordingly.',
    example: 'balance',
  },
  {
    match: /permission|grant|allow|limits?\b/,
    title: 'Permission',
    text: 'You grant the agent permission once, with a duration, a largest command, a daily total and which actions it may take. It never sees a key and your wallet still signs every transaction. Revoke any time on the right.',
    example: 'help',
  },
  {
    match: /\bai\b|llm|chatgpt|model|bot|how do you work|are you/,
    title: 'How I work',
    text: 'I read your message with fixed rules first, which costs nothing and always gives the same answer. If the operator has switched on a language model, wording the rules cannot read may be sent to it. Either way I can only produce a command from the fixed grammar. It is read back with exact numbers, and nothing is sent until you say yes and your wallet signs.',
    example: 'help',
  },
]

const CAPABILITIES = 'I can swap at market, set limit, stop-loss, take-profit, trailing and OCO orders, run a DCA, cancel or pause things, show your balance, orders and prices, and suggest setups from what you hold. Write it in your own words or use a command.'

// ---------- suggestions ----------

/** Setups from simple risk rules on what the user holds. They are not predictions. */
export function buildSuggestions(ctx: ChatContext): { text: string; suggestions: Suggestion[] } {
  const q = ctx.quote
  const first = ctx.tokens[0]
  if (!ctx.connected) {
    const sym = first?.symbol ?? 'tBTC'
    return {
      text: 'Connect your wallet and I can base ideas on what you hold. Until then, here are common setups with sample numbers. Tap one to put it in the box and change the numbers.',
      suggestions: [
        { label: 'Spread a buy over a week', command: `dca 1 ${q} into ${sym} daily for 7 days`, why: 'Buys a little each day instead of all at one price.', mode: 'fill' },
        { label: 'Buy only on a dip', command: `limit buy ${sym} 5 ${q} at 70000`, why: 'Spends your USDC only if the price falls to your level.', mode: 'fill' },
        { label: 'Protect a position', command: `oco 0.001 ${sym} sl 80000 tp 100000`, why: 'One escrow with a stop-loss below and a take-profit above.', mode: 'fill' },
      ],
    }
  }
  if (ctx.unread) return { text: 'I have not been able to read your account from the chain yet, so I cannot base ideas on it. Ask again in a moment.', suggestions: [] }
  const out: Suggestion[] = []
  const priced = ctx.holdings.filter((h) => h.price !== null && h.amount * (h.price ?? 0) >= 1)
  for (const h of priced) {
    if (out.length >= 3) break
    if (ctx.protectedSymbols.includes(h.symbol)) continue
    const p = h.price as number
    const sl = fmtPrice(p * 0.95)
    const tp = fmtPrice(p * 1.1)
    out.push({
      label: `Protect your ${h.symbol} with an OCO`,
      command: `oco all ${h.symbol} sl ${sl} tp ${tp}`,
      why: `You hold about ${fmtAmount(h.amount)} ${h.symbol} (price ${fmtPrice(p)}) with no stop. This sells if the price falls 5% to ${sl} or rises 10% to ${tp}, whichever comes first. The tokens are held in the contract until it runs or you cancel.`,
      mode: 'run',
    })
    if (out.length < 3) {
      out.push({
        label: `Trail ${h.symbol} by 5%`,
        command: `trailing stop all ${h.symbol} 5%`,
        why: `The stop rises with the highest price and sells if it drops 5% from that high. It lets a gain run, but a keeper must record each new high.`,
        mode: 'run',
      })
    }
  }
  const target = priced[0]?.symbol ?? first?.symbol
  const targetPrice = (target ? ctx.prices[target] : undefined) ?? null
  if (target && ctx.freeQuote >= 5 && ctx.activeDca === 0) {
    const per = Math.floor(((ctx.freeQuote * 0.5) / 7) * 100) / 100
    if (per >= 0.5) {
      out.push({
        label: `DCA into ${target} for a week`,
        command: `dca ${usd(per)} ${q} into ${target} daily for 7 days`,
        why: `Spreads ${usd(per * 7)} ${q} of buying over 7 days (half of your free ${usd(ctx.freeQuote)} ${q}) instead of one price.`,
        mode: 'run',
      })
    }
  }
  if (target && targetPrice && ctx.freeQuote >= 5 && out.length < 4) {
    const amt = Math.floor(ctx.freeQuote * 0.3 * 100) / 100
    out.push({
      label: `Buy ${target} on a 3% dip`,
      command: `limit buy ${target} ${usd(amt)} ${q} at ${fmtPrice(targetPrice * 0.97)}`,
      why: `Buys only if ${target} falls 3% from ${fmtPrice(targetPrice)}. Your ${usd(amt)} ${q} is escrowed until it fills or you cancel.`,
      mode: 'run',
    })
  }
  if (out.length === 0) {
    return {
      text: ctx.holdings.length === 0 && ctx.freeQuote < 1 ? `You have no ${q} or tokens on this network yet. On testnet, the faucet tool gives you test funds. Then ask me again.` : 'Nothing stands out from simple rules right now: your tokens already have stops, or the amounts are very small. You can still ask for any order in your own words.',
      suggestions: [],
    }
  }
  return {
    text: 'Here are setups based on what you hold. They come from simple risk rules, not predictions, and are not financial advice. Tap one and I will read the exact terms back before anything is sent.',
    suggestions: out.slice(0, 4),
  }
}

// ---------- reading a message ----------

function explain(topic: Topic): ChatResult {
  return {
    kind: 'reply',
    text: `${topic.title}. ${topic.text}`,
    suggestions: [{ label: `Try: ${topic.example}`, command: topic.example, why: 'Sample numbers. Change them before sending.', mode: 'fill' }],
  }
}

function ask(text: string, example?: string): ChatResult {
  return { kind: 'reply', text, asks: true, suggestions: example ? [{ label: example, command: example, why: 'Edit the numbers, then send.', mode: 'fill' }] : undefined }
}

/**
 * The Agent asked for a missing detail ("How much USDC?") and the trader answers in a few words ("100 usdc", "half", "eth"). The answer is
 * joined to the sentence that started the request, and the fixed rules read the two together. Null when the new message is not a short
 * answer, for example a new buy or sell, a command word, or a question.
 */
export function mergeFollowUp(previous: string, text: string): string | null {
  const t = text.trim()
  if (!t || t.length > 60 || t.split(/\s+/).length > 6 || /[?]/.test(t)) return null
  const lower = normalizeForRules(t).toLowerCase()
  if (/\b(buy|sell|dca|oco|cancel|balance|orders|price|history|fees|help|stop|take|limit|trailing)\b/.test(lower)) return null
  if (!/[0-9]|\b(all|half|eth|btc|sol|eurc|usdc)\b|%|\b(hourly|daily|weekly|monthly)\b/.test(lower) && !/^t?[a-z]{2,6}$/i.test(lower)) return null
  return `${previous.trim()} ${t}`
}

const done = (command: string, note?: string): ChatResult => {
  const parsed = parseCommand(command)
  if (!parsed.ok) return { kind: 'none' }
  return { kind: 'command', command, note: note ? `I read that as: ${command}. ${note}` : `I read that as: ${command}` }
}

/** Rewrites a plain-words trading request into a command, or asks for what is missing. */
function composeAction(s: Slots, ctx: ChatContext, price: (sym: string) => number | null): ChatResult | null {
  const w = s.words
  const buy = has(w, BUY_WORDS)
  const sell = has(w, SELL_WORDS)
  const protect = has(w, PROTECT_WORDS)
  const trailing = w.includes('trailing')
  const freq = frequency(w)
  const down = has(w, DOWN_WORDS)
  const up = has(w, UP_WORDS)
  const dca = w.includes('dca')
  const oco = w.includes('oco')
  if (!buy && !sell && !protect && !trailing && !freq && !dca && !oco) return null

  // Management commands are left to the strict parser; this layer only reads trades.
  let tok = s.token
  if (!tok && ctx.tokens.length === 1) tok = ctx.tokens[0]
  if (!tok) return ask(`Which token? I can use: ${ctx.tokens.slice(0, 6).map((t) => t.symbol).join(', ')}${ctx.tokens.length > 6 ? ', ...' : ''}.`)
  const sym = tok.symbol
  const cur = price(sym)
  const q = ctx.quote

  const sellAmount = (): string | null => {
    if (s.all) return 'all'
    if (s.half) return '50%'
    if (s.tokenAmount !== null) return fmtAmount(s.tokenAmount)
    if (s.pcts.length > 0 && !trailing && (s.prices.length > 0 || !(down || up))) return `${s.pcts[0]}%`
    return null
  }

  // "DCA $500 into ETH over the next 7 days": no schedule word, a total budget and a length. Read it as daily buys.
  if (dca && !freq && s.usdc !== null && s.days !== null && s.days >= 1 && (w.includes('over') || w.includes('next') || w.includes('within'))) {
    const days = Math.round(s.days)
    const per = Math.floor((s.usdc * 100) / days) / 100
    if (per > 0) return done(`dca ${per} ${q} into ${sym} daily for ${days} days`, `I took ${s.usdc} ${q} as the total budget, so each daily buy is ${per} ${q} (${(per * days).toFixed(2)} ${q} in all).`)
  }
  if (dca && !freq) {
    return ask(`How often should it buy, and how much each time? For example: dca 5 ${q} into ${sym} daily for 7 days`, `dca 5 ${q} into ${sym} daily for 7 days`)
  }

  // DCA
  if (freq) {
    if (s.usdc === null) return ask(`How much ${q} should each buy spend? For example: dca 2 ${q} into ${sym} ${freq} for 7 days`)
    if (s.days === null || s.days < 1) return ask(`For how long? For example: dca ${s.usdc} ${q} into ${sym} ${freq} for 7 days`)
    const cap = s.prices.length > 0 && (down || w.includes('cap') || w.includes('max')) ? ` cap ${s.prices[0]}` : ''
    return done(`dca ${s.usdc} ${q} into ${sym} ${freq} for ${Math.round(s.days)} days${cap}`)
  }

  // Trailing stop
  if (trailing) {
    const pct = s.pcts[s.pcts.length - 1]
    if (pct === undefined) return ask('How far behind the highest price should the stop trail? For example 5%.', `trailing stop all ${sym} 5%`)
    return done(`trailing stop ${sellAmount() ?? 'all'} ${sym} ${pct}%`)
  }

  // A percentage move from the current price, when the price is known: "if it drops 5%".
  let prices = [...s.prices]
  if (prices.length === 0 && s.pcts.length === 0 && s.bare.length === 1 && protect) prices = [s.bare[0]]
  if (prices.length === 0 && s.pcts.length > 0 && cur !== null && (down || up)) {
    prices = [down ? cur * (1 - s.pcts[0] / 100) : cur * (1 + s.pcts[0] / 100)].map((p) => Number(fmtPrice(p)))
  }

  // An OCO with no levels: ask for them, and offer the usual ones when the price is known.
  if (oco && prices.length < 2) {
    if (cur === null) return ask(`An OCO needs two prices: a stop-loss below and a take-profit above. For example: oco all ${sym} sl 80000 tp 100000`, `oco all ${sym} sl 80000 tp 100000`)
    const sl = fmtPrice(cur * 0.95)
    const tp = fmtPrice(cur * 1.1)
    return {
      kind: 'reply',
      text: `An OCO needs a stop-loss price below and a take-profit price above. ${sym} is at ${fmtPrice(cur)}, so a common pair is ${sl} and ${tp}. Tell me your own levels, or edit this one.`,
      suggestions: [{ label: `OCO all ${sym}: ${sl} down, ${tp} up`, command: `oco ${sellAmount() ?? 'all'} ${sym} sl ${sl} tp ${tp}`, why: 'One escrow with a stop-loss below and a take-profit above.', mode: 'fill' }],
    }
  }

  // Sell side: stop-loss, take-profit, OCO, limit sell, market sell.
  if (sell || protect || oco) {
    const amt = sellAmount() ?? (protect ? 'all' : null)
    if (prices.length >= 2) {
      const [lo, hi] = [Math.min(...prices.slice(0, 2)), Math.max(...prices.slice(0, 2))]
      return done(`oco ${amt ?? 'all'} ${sym} sl ${lo} tp ${hi}`)
    }
    if (prices.length === 1) {
      if (!amt) return ask(`How much ${sym}? You can say all, half, a percentage or an amount.`, `sell all ${sym} at ${prices[0]}`)
      const p = prices[0]
      const isStop = protect || (down && !up) || (!up && cur !== null && p < cur)
      if (isStop) return done(`stop loss ${amt} ${sym} at ${p}`)
      if (up && !down) return done(`take profit ${amt} ${sym} at ${p}`)
      return done(`limit sell ${amt} ${sym} at ${p}`)
    }
    if (protect) {
      if (cur === null) return ask(`At what price should the stop sell your ${sym}? For example: stop loss all ${sym} at 80000`, `stop loss all ${sym} at 80000`)
      const sl = fmtPrice(cur * 0.95)
      return {
        kind: 'reply',
        text: `${sym} is at ${fmtPrice(cur)} on the oracle. A common starting point is a stop 5% below, at ${sl}. Tell me your own level, or take this one and I will read it back.`,
        suggestions: [
          { label: `Stop-loss all ${sym} at ${sl}`, command: `stop loss all ${sym} at ${sl}`, why: 'Sells everything you hold if the price falls to this level.', mode: 'run' },
          { label: `OCO: ${sl} down, ${fmtPrice(cur * 1.1)} up`, command: `oco all ${sym} sl ${sl} tp ${fmtPrice(cur * 1.1)}`, why: 'A stop-loss and a take-profit in one escrow.', mode: 'run' },
        ],
      }
    }
    const a = amt
    if (!a) return ask(`How much ${sym} should I sell? You can say all, half, a percentage or an amount.`, `sell 50% of ${sym}`)
    return done(`sell ${a} ${sym}`)
  }

  // Buy side: limit buy or market buy.
  if (buy) {
    let spend = s.usdc
    let note: string | undefined
    if (spend === null && s.tokenAmount !== null && cur !== null) {
      spend = Math.ceil(s.tokenAmount * cur * 100) / 100
      note = `Market buys are sized in ${q}, so ${fmtAmount(s.tokenAmount)} ${sym} at the current ${fmtPrice(cur)} is about ${spend} ${q}.`
    }
    if (spend === null) return ask(`How much ${q} should I spend on ${sym}? For example: buy 10 ${q} of ${sym}`, `buy 10 ${q} of ${sym}`)
    if (prices.length >= 1) return done(`limit buy ${sym} ${spend} ${q} at ${prices[0]}`, note)
    return done(`buy ${spend} ${q} of ${sym}`, note)
  }
  return null
}

const KIND_TEXT: Record<string, string> = {
  market: 'A market swap trades right now at the best quote, within your slippage limit. Nothing waits and nothing is escrowed.',
  limit: 'A limit order waits for your price: a buy spends USDC only at or below it, a sell sells only at or above it. It is escrowed until a keeper fills it.',
  dca: 'DCA buys a fixed amount on a schedule (hourly to monthly) so you do not depend on one price. The whole budget is escrowed and each buy runs when it is due.',
  stoploss: 'A stop-loss sells when the price falls to your level, to limit a loss.',
  takeprofit: 'A take-profit sells when the price rises to your target, to lock in a gain.',
  trailing: 'A trailing stop follows the highest price by a percentage and sells if the price falls that far from the high.',
  oco: 'An OCO is one escrow with a stop-loss below and a take-profit above. Whichever price is hit first runs and the other can never run.',
  stoplimit: 'A stop-limit activates at a stop price and then sells only at your limit price or better, so it can avoid a bad fill but may not fill at all.',
}
const KIND_NAME: Record<string, string> = { market: 'Market swap', limit: 'Limit order', dca: 'DCA', stoploss: 'Stop-loss', takeprofit: 'Take-profit', trailing: 'Trailing stop', oco: 'OCO', stoplimit: 'Stop-limit' }
const COMPARE_WORD = /\b(difference|differences|differ|versus|vs|compare|comparison|better|moddhe|parthokko|fark|antar)\b/

/** "difference between dca and limit": both explanations side by side, from fixed text. Null unless two different order types are named. */
function compareKinds(lower: string): string[] {
  if (!COMPARE_WORD.test(lower)) return []
  let t = ` ${lower.replace(/stop[\s_-]*limit/g, ' stoplimit ').replace(/stop[\s_-]*loss/g, ' stoploss ').replace(/take[\s_-]*profit/g, ' takeprofit ')} `
  const found: string[] = []
  const check = (kind: string, re: RegExp) => {
    if (re.test(t) && !found.includes(kind)) {
      found.push(kind)
      t = t.replace(new RegExp(re.source, 'g'), ' ')
    }
  }
  check('stoplimit', /\bstoplimit\b/)
  check('stoploss', /\bstoploss\b|\bstop\b/)
  check('takeprofit', /\btakeprofit\b/)
  check('trailing', /\btrailing\b/)
  check('oco', /\boco\b/)
  check('dca', /\bdca\b|\brecurring\b|\bdollar cost\b/)
  check('limit', /\blimit\b/)
  check('market', /\bmarket\b|\bswap\b|\binstant\b|\bnormal buy\b/)
  return found.slice(0, 2)
}

const KNOWN_VERBS = ['help', 'balance', 'orders', 'order', 'history', 'fees', 'pnl', 'volume', 'allocation', 'price', 'buy', 'sell', 'limit', 'stop', 'trailing', 'oco', 'dca', 'dcas', 'cancel', 'pause', 'resume', 'why', 'tokens', 'status', 'holding', 'estimate', 'portfolio', 'quote']

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)] as number[])
  for (let j = 1; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return dp[a.length][b.length]
}

/** The typed verb when it is a known command word. A command that failed for another reason (a missing amount) keeps its own error message. */
export function startsWithCommandWord(text: string): boolean {
  const first = text.trim().toLowerCase().split(/\s+/)[0] ?? ''
  return KNOWN_VERBS.includes(first)
}

/** "balnce" to "balance": the command the user probably meant when the first word is one or two typos away from a known one, and the result parses. */
export function didYouMean(text: string): string | null {
  const words = text.trim().split(/\s+/)
  const first = (words[0] ?? '').toLowerCase()
  if (first.length < 3 || KNOWN_VERBS.includes(first)) return null
  let best: string | null = null
  let bestD = first.length >= 6 ? 2 : 1
  for (const v of KNOWN_VERBS) {
    const d = editDistance(first, v)
    if (d <= bestD && (d < bestD || best === null)) {
      best = v
      bestD = d
    }
  }
  if (!best) return null
  const candidate = [best, ...words.slice(1)].join(' ')
  return parseCommand(candidate).ok ? candidate : null
}

// ---------- strategies in plain words ----------

const CHAINS = ['arbitrum', 'base', 'optimism', 'op', 'ethereum', 'polygon', 'sepolia']
const UNITS = new Set(['minute', 'minutes', 'min', 'mins', 'hour', 'hours', 'hr', 'hrs', 'day', 'days', 'week', 'weeks'])

/** The first number (or percentage) after `keyword`, skipping small words: "take profit at +12%" gives "12%", "stop loss at 2900" gives "2900". */
function levelAfter(words: string[], keyword: string): string | null {
  const i = words.indexOf(keyword)
  if (i < 0) return null
  for (let j = i + 1; j < Math.min(words.length, i + 5); j++) {
    if (/^\d+(?:\.\d+)?%?$/.test(words[j])) return words[j]
    if (['at', 'of', 'to', 'plus', 'minus', 'up', 'down', 'by', 'around', 'near', 'usdc'].includes(words[j])) continue
    break
  }
  return null
}

/** "2 hours", "4 hours": the number and unit that follow `keyword`, as the text the command grammar reads. "every hour" has an implied one. */
function spanAfter(words: string[], keyword: string): string | null {
  const i = words.indexOf(keyword)
  if (i < 0) return null
  const a = words[i + 1]
  const b = words[i + 2]
  if (a && /^\d+(?:\.\d+)?$/.test(a) && b && UNITS.has(b)) return `${a} ${b}`
  if (a && UNITS.has(a)) return `1 ${a}`
  return null
}

/**
 * The multi-order strategies, from plain wording to one command of the grammar: a bracket, a TWAP, a ladder, closing part of a position
 * with the stop moved to break-even, cancelling by price, and bringing USDC in from another chain. Each returns a command that the strict
 * parser then reads back with every number, so nothing here is trusted: it only saves the trader from learning the grammar.
 */
function composeStrategy(raw: string, ctx: ChatContext): ChatResult | null {
  const text = prep(raw)
  const words = text.split(' ').filter(Boolean)
  const slots = readSlots(raw, ctx.tokens)
  const sym = slots.token?.symbol
  const q = ctx.quote
  const usdc = slots.usdc
  const done = (command: string, note: string): ChatResult => ({ kind: 'command', command, note })
  const has = (re: RegExp) => re.test(text)

  // Bring USDC in from another chain (and, if asked, the order that follows once it has arrived)
  if (has(/\b(bridge|deposit|bring|move|transfer)\b/) && has(/\bfrom\b/) && CHAINS.some((c) => words.includes(c))) {
    const chain = CHAINS.find((c) => words.includes(c)) as string
    const amount = usdc ?? slots.words.map(Number).find((n) => Number.isFinite(n) && n > 0) ?? null
    const command = `bridge ${amount ?? ''} usdc from ${chain === 'op' ? 'optimism' : chain}`.replace('bridge  usdc', 'bridge')
    // The chain's name must not be mistaken for a token of the same name ("from Arbitrum" is not "ARB").
    const rest = readSlots(raw.replace(/\bfrom\s+[a-z]+/i, ' '), ctx.tokens)
    const bridgeSym = rest.token?.symbol
    const limit = has(/\blimit\b/) && bridgeSym && rest.prices.length > 0
    const after = limit ? `limit buy ${bridgeSym} ${amount ?? 100} ${q} at ${rest.prices[rest.prices.length - 1]}` : null
    return {
      kind: 'reply',
      text: `I can open the deposit for you${amount ? ` with ${amount} ${q} from ${chain}` : ''}. The deposit is signed in your wallet on that chain and takes seconds on Fast or about 15 to 20 minutes on Standard.${after ? ' Funds are not on Arc until it lands, so the limit order below is ready to run once they are.' : ''}`,
      suggestions: [
        { label: `Deposit ${amount ?? ''} ${q} from ${chain}`.replace('  ', ' '), command, why: 'Opens the deposit panel with these values filled in. Nothing is sent until you confirm in your wallet.', mode: 'run' },
        ...(after ? [{ label: 'Then: the limit buy', command: after, why: 'Put in the box now, run it after the USDC has arrived.', mode: 'fill' as const }] : []),
      ],
    }
  }

  // Cancel by price: "cancel all open limit orders below the current price"
  if (has(/\bcancel\b/) && has(/\borders?\b/) && (words.includes('below') || words.includes('above')) && has(/\b(market|current|price|now)\b/)) {
    const rel = words.includes('below') ? 'below' : 'above'
    return done(`cancel ${has(/\blimit\b/) ? 'limit ' : ''}${words.includes('buy') ? 'buy ' : words.includes('sell') ? 'sell ' : ''}orders ${rel} market${sym ? ` ${sym}` : ''}`, `I read that as cancelling your open ${has(/\blimit\b/) ? 'limit ' : ''}orders priced ${rel} the current price${sym ? ` for ${sym}` : ''}. The card lists exactly which ones.`)
  }

  // Close part of a position and move the stop to break-even
  const toBreakeven = has(/\b(breakeven|break even|entry|cost)\b/)
  const stopAtPrice = levelAfter(words, 'stoploss')
  const stopPrice = stopAtPrice && !stopAtPrice.endsWith('%') ? stopAtPrice : null
  if (sym && has(/\bstop/) && (toBreakeven ? has(/\b(close|reduce|trim|sell|take off)\b/) : has(/\b(close|reduce|trim|take off)\b/) && stopPrice !== null)) {
    const part = slots.all ? 'all' : slots.half ? '50%' : slots.pcts[0] !== undefined ? `${slots.pcts[0]}%` : slots.tokenAmount !== null ? fmtAmount(slots.tokenAmount) : null
    if (!part) return ask(`How much of your ${sym} should I close? For example: close 50% of ${sym} and move stop to breakeven`, `close 50% of ${sym} and move stop to breakeven`)
    if (!toBreakeven && stopPrice !== null) return done(`close ${part} of ${sym} sl ${stopPrice}`, `I read that as closing ${part === 'all' ? 'all' : part} of your ${sym} and replacing your stop with one at ${stopPrice}.`)
    return done(`close ${part} of ${sym} and move stop to breakeven`, `I read that as closing ${part === 'all' ? 'all' : part} of your ${sym} and replacing your stop with one at your break-even price (what you paid on average). Break-even comes from your trade history; if it cannot be worked out I will say so.`)
  }

  // Bracket: "buy $2,000 ETH if it dips 4%, take profit +12%, stop loss -3%"
  if (sym && usdc !== null && has(/\b(buy|long|get|enter)\b/) && words.includes('takeprofit') && words.includes('stoploss')) {
    const tp = levelAfter(words, 'takeprofit')
    const sl = levelAfter(words, 'stoploss')
    if (!tp || !sl) return ask('Give both exits as a price or a percentage, for example: take profit +12% and stop loss -3%.')
    const dipAt = words.findIndex((w) => ['dip', 'dips', 'drop', 'drops', 'fall', 'falls', 'dropped'].includes(w))
    const dipPct = dipAt >= 0 ? words.slice(dipAt, dipAt + 4).find((w) => /^\d+(?:\.\d+)?%$/.test(w)) : undefined
    const atPrice = dipPct ? undefined : s_priceAfterAt(words)
    const entry = dipPct ? `dip ${dipPct}` : atPrice ? `at ${atPrice}` : ''
    return done(`bracket buy ${usdc} ${q} of ${sym} ${entry} tp ${tp} sl ${sl}`.replace(/\s+/g, ' '), `I read that as a bracket: buy ${usdc} ${q} of ${sym}${dipPct ? ` when it is ${dipPct} lower` : atPrice ? ` at ${atPrice}` : ' now'}, then a take-profit at ${tp.endsWith('%') ? `+${tp} from the entry` : tp} and a stop-loss at ${sl.endsWith('%') ? `-${sl} from the entry` : sl}. The exits are placed once you own the coins, and you confirm them then.`)
  }

  // TWAP: "TWAP buy $10k ETH over 2 hours", "split $5,000 into 10 equal buys of ARB every 4 hours"
  if (sym && usdc !== null && (words.includes('twap') || ((words.includes('split') || words.includes('spread')) && (words.includes('buys') || words.includes('over'))))) {
    const over = spanAfter(words, 'over')
    const every = spanAfter(words, 'every')
    const bi = words.indexOf('buys')
    const buysWord = bi > 0 ? (words[bi - 1] === 'equal' ? words[bi - 2] : words[bi - 1]) : undefined
    const buys = buysWord && /^\d{1,4}$/.test(buysWord) ? buysWord : undefined
    if (over) return done(`twap buy ${usdc} ${q} of ${sym} over ${over}`, `I read that as spreading ${usdc} ${q} of ${sym} over ${over}, as DCA buys (the first now, then evenly spaced). The contract spaces buys at least an hour apart; the card shows the exact schedule.`)
    if (buys && every) return done(`twap buy ${usdc} ${q} of ${sym} ${buys} buys every ${every}`, `I read that as ${buys} equal buys of ${sym} spending ${usdc} ${q} in all, one every ${every}.`)
    return ask(`Over how long, or how many buys and how often? For example: twap buy ${usdc} ${q} of ${sym} over 2 hours`, `twap buy ${usdc} ${q} of ${sym} over 2 hours`)
  }

  // Ladder: "scale into $3,000 BTC between $88,000 and $91,000 across 5 limit orders"
  if (sym && has(/\b(scale|ladder|grid)\b/) && words.includes('between') && has(/\b(orders|rungs|steps)\b/)) {
    const nums = slots.prices.length >= 2 ? slots.prices : words.slice(words.indexOf('between') + 1).filter((w) => /^\d+(?:\.\d+)?$/.test(w)).map(Number)
    const lo = nums[0]
    const hi = nums[1]
    const oi = words.findIndex((w) => w === 'orders' || w === 'rungs' || w === 'steps')
    const countWord = oi > 0 ? (words[oi - 1] === 'limit' ? words[oi - 2] : words[oi - 1]) : undefined
    const count = countWord && /^\d{1,3}$/.test(countWord) ? countWord : undefined
    const side = has(/\b(sell|out|exit|offload)\b/) ? 'sell' : 'buy'
    const total = side === 'buy' ? usdc : slots.all ? 'all' : slots.tokenAmount
    if (lo === undefined || hi === undefined || !count || total === null || total === undefined) return ask(`Give the total, the price range and the number of orders. For example: ladder buy 3000 ${q} of ${sym} from 88000 to 91000 in 5 orders`)
    return done(`ladder ${side} ${side === 'buy' ? `${total} ${q}` : total} of ${sym} from ${lo} to ${hi} in ${count} orders`, `I read that as ${count} limit ${side} orders of ${sym}, evenly spaced from ${lo} to ${hi}, sharing ${side === 'buy' ? `${total} ${q}` : String(total)} equally. The card lists every rung.`)
  }
  return null
}

function s_priceAfterAt(words: string[]): string | null {
  const i = words.findIndex((w) => w === 'at' || w === 'falls' || w === 'to')
  for (let j = i + 1; i >= 0 && j < Math.min(words.length, i + 3); j++) if (/^\d+(?:\.\d+)?$/.test(words[j])) return words[j]
  return null
}

const QUESTION_START = /^(what|how|why|when|which|who|explain|tell me|define|difference|is |are |does |do |can i|should i|meaning)/
/** Bangla written in Latin letters: "keno execute hocche na", "kivabe cancel korbo", "fee koto". */
const BANGLISH_QUESTION = /\b(keno|kenno|kivabe|kibhabe|kemne|kemon kore|koto|kothay|kon ta|ki kore|ki hoy|kokhon|kno)\b/
const SUGGEST =/\b(suggest|suggestion|suggestions|idea|ideas|recommend|recommendation|advice|advise|what should i|what can i do|what to do|help me trade|any trade|good trade|opportunit)/
const GREETING = /^(hi|hello|hey|hola|yo|salam|assalamu alaikum|assalamualaikum|good (morning|evening|afternoon)|namaste|kemon acho|kemon achen|ki khobor|kya haal|kaise ho|how are you|how r u|what'?s up|sup)\b/
const GREETING_SCRIPT = /^(হ্যালো|হাই|আসসালামু আলাইকুম|সালাম|নমস্কার|নমস্তে|কেমন আছ|नमस्ते|हैलो|हेलो|हाय|सलाम|कैसे हो)/
const THANKS = /^(thanks|thank you|thank u|thx|ty|dhonnobad|dhanyabad|shukriya|shukria|thanks a lot)\b/
const THANKS_SCRIPT = /^(ধন্যবাদ|শুকরিয়া|धन्यवाद|शुक्रिया)/
const JOKE = /\b(joke|jokes|funny|hasao|tell me something fun|sing a song)\b/
const BYE = /^(bye|goodbye|see you|cya|good night|allah hafez|khoda hafez|alvida)\b/
const ACK = /^(ok|okay|cool|nice|great|got it|alright|fine|thik ache|accha|theek hai)\b/

/** Understands one chat message. Returns `none` when the rules cannot read it. */
export function interpretChat(text: string, ctx: ChatContext): ChatResult {
  // Bangla and Hindi words for buy, sell and dollars, and non-Latin digits, are rewritten to the words the rules know.
  const raw = normalizeForRules(text.trim())
  if (!raw) return { kind: 'none' }
  const lower = raw.toLowerCase().replace(/\s+/g, ' ')
  const price = (sym: string) => ctx.prices[sym] ?? null

  const lang = detectLanguage(text)
  if ((GREETING.test(lower) || GREETING_SCRIPT.test(text.trim())) && lower.split(' ').length <= 4) return { kind: 'reply', text: tr(lang, 'greet'), suggestions: [] }
  if (THANKS.test(lower) || THANKS_SCRIPT.test(text.trim())) return { kind: 'reply', text: tr(lang, 'thanks') }
  if (JOKE.test(lower)) return { kind: 'reply', text: 'I do not do jokes, but I am good with numbers. Try "price tBTC", or ask me what a stop-loss is.' }
  if (BYE.test(lower)) return { kind: 'reply', text: 'See you. Open orders keep working while you are away: a keeper fills each one when its price is reached, and you can cancel any time.' }
  if (ACK.test(lower) && lower.split(' ').length <= 3 && !/[0-9]/.test(lower)) return { kind: 'reply', text: 'Got it. Type help to see everything I can do.' }

  const pair = compareKinds(lower)
  if (pair.length === 2) {
    return { kind: 'reply', text: `${KIND_NAME[pair[0]]}: ${KIND_TEXT[pair[0]]}\n\n${KIND_NAME[pair[1]]}: ${KIND_TEXT[pair[1]]}` }
  }
  if (/^(what can you do|who are you|what are you|what do you do|capabilities)\b/.test(lower)) return { kind: 'reply', text: CAPABILITIES }

  if (SUGGEST.test(lower) && !/[0-9]/.test(lower)) {
    const s = buildSuggestions(ctx)
    return { kind: 'reply', text: s.text, suggestions: s.suggestions }
  }
  if (/^(suggest|recommend|ideas?)\b/.test(lower)) {
    const s = buildSuggestions(ctx)
    return { kind: 'reply', text: s.text, suggestions: s.suggestions }
  }

  const prepped = prep(raw)
  if (QUESTION_START.test(lower) || BANGLISH_QUESTION.test(lower) || COMPARE_WORD.test(lower) || lower.endsWith('?')) {
    const topic = TOPICS.find((t) => t.match.test(prepped) || t.match.test(lower))
    // "can you buy 10 usdc of btc" is a request, not a question about buying.
    const slots = readSlots(raw, ctx.tokens)
    const looksLikeOrder = (slots.usdc !== null || slots.tokenAmount !== null || slots.prices.length > 0) && (has(slots.words, BUY_WORDS) || has(slots.words, SELL_WORDS) || slots.words.includes('dca'))
    if (topic && !looksLikeOrder) return explain(topic)
  }

  const strategy = composeStrategy(raw, ctx)
  if (strategy) return strategy

  const slots = readSlots(raw, ctx.tokens)
  const action = composeAction(slots, ctx, price)
  if (action) return action

  // Look-ups in plain words.
  const w = slots.words
  if (/\b(balance|balances|portfolio|holdings|how much do i (have|own)|what do i (have|own)|my tokens|my wallet)\b/.test(lower)) return done('balance')
  if (/\b(my orders|open orders|my positions|my plans|orders i have|active orders)\b/.test(lower)) return done('orders')
  if (slots.token && (/\b(price|rate|worth|trading|quote|how much is)\b/.test(lower) || (w.length <= 3 && /\bprice\b/.test(lower)))) return done(`price ${slots.token.symbol}`)

  const topic = TOPICS.find((t) => t.match.test(prepped))
  if (topic && w.length <= 4) return explain(topic)
  return { kind: 'none' }
}

/**
 * Lets "buy 10 usdc of bitcoin" through the strict parser: if the typed token is not a listed symbol but is a
 * common name for exactly one listed token, the intent is changed to that symbol. Anything else is untouched.
 */
export function canonicalizeIntent<T extends Intent>(intent: T, tokens: ChatToken[]): T {
  if (!('token' in intent) || typeof intent.token !== 'string') return intent
  const name = intent.token
  if (/^0x[0-9a-fA-F]{40}$/.test(name)) return intent
  const hit = resolveTokenWord(name, tokens)
  return hit ? { ...intent, token: hit.symbol } : intent
}

/**
 * The strict grammar reads "buy 5 usdc of btc every day for 10 days" as a plain market buy and ignores the rest. When a plain swap
 * still carries a price level or a schedule, the fixed rules read the whole sentence instead: they give the limit, stop, take-profit
 * or DCA command, or ask for what is missing. Null means the strict reading stands.
 */
export function refineStrict(text: string, intent: Intent, ctx: ChatContext): ChatResult | null {
  if (intent.kind !== 'swap') return null
  const t = ` ${normalizeForRules(text).toLowerCase()} `
  const extra = /\b(at|when|if|every|each|daily|weekly|hourly|monthly|over|within|below|above|under|drops?|falls?|rises?|reaches|hits|dips?|until|once)\b/.test(t) || /\ba (day|week|month|hour)\b/.test(t) || /\bfor\s+\d+\s*(days?|weeks?|months?|hours?)\b/.test(t)
  if (!extra) return null
  const r = interpretChat(text, ctx)
  if (r.kind === 'reply') return r
  if (r.kind !== 'command') return null
  const p = parseCommand(r.command)
  if (!p.ok) return null
  const same = JSON.stringify(canonicalizeIntent(p.intent, ctx.tokens)) === JSON.stringify(canonicalizeIntent(intent, ctx.tokens))
  return same ? null : r
}
