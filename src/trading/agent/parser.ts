/**
 * Turns a typed command into a structured intent. No model is involved: the grammar is small, the same
 * text always gives the same result, and anything it cannot read is refused with an example instead of
 * being guessed. Token names stay as typed here; the engine resolves them against the real token list.
 */
export type Amount = { kind: 'usdc'; value: string } | { kind: 'token'; value: string } | { kind: 'percent'; value: number } | { kind: 'all' }
export type Frequency = 'hourly' | 'daily' | 'weekly' | 'monthly'
export type Side = 'buy' | 'sell'

export type Intent =
  | { kind: 'help' }
  | { kind: 'balance' }
  | { kind: 'orders' }
  | { kind: 'price'; token: string }
  | { kind: 'history'; page: number }
  | { kind: 'fees'; page: number }
  | { kind: 'pnl' }
  | { kind: 'volume' }
  | { kind: 'allocation' }
  | { kind: 'order_info'; id: number }
  | { kind: 'why'; id?: number }
  | { kind: 'tokens' }
  | { kind: 'status' }
  | { kind: 'holding'; token: string }
  | { kind: 'dcas' }
  | { kind: 'markets'; view: MarketsView }
  | { kind: 'market'; token: string }
  | { kind: 'compare'; a: string; b: string }
  | { kind: 'estimate'; side: Side; token: string; amount: Amount }
  | { kind: 'swap'; side: Side; token: string; amount: Amount }
  | { kind: 'limit'; side: Side; token: string; amount: Amount; price: string }
  | { kind: 'stop_loss'; token: string; amount: Amount; price: string }
  | { kind: 'take_profit'; token: string; amount: Amount; price: string }
  | { kind: 'stop_limit'; token: string; amount: Amount; stop: string; limit: string }
  | { kind: 'trailing'; token: string; amount: Amount; trailPct: string }
  | { kind: 'oco'; token: string; amount: Amount; stop: string; take: string }
  | { kind: 'dca'; token: string; perBuy: string; frequency: Frequency; days: number; cap?: string }
  | { kind: 'cancel_order'; id: number }
  | { kind: 'manage_dca'; action: 'pause' | 'resume' | 'cancel'; id: number }
  | { kind: 'cancel_all'; scope: 'orders' | 'dca' | 'all'; where?: { relation: 'below' | 'above'; price?: string; token?: string; type?: 'limit'; side?: Side } }
  | { kind: 'bracket'; token: string; amount: string; entry: BracketEntry; tp: LevelSpec; sl: LevelSpec }
  | { kind: 'twap'; token: string; total: string; spanSeconds?: number; buys?: number; everySeconds?: number }
  | { kind: 'ladder'; side: Side; token: string; amount: Amount; from: string; to: string; count: number }
  | { kind: 'reduce'; token: string; amount: Amount; stopAt: 'breakeven' | { abs: string } }
  | { kind: 'bridge'; amount: string | null; source: string | null }

/** Where a bracket buys: now at market, at a price, or on a dip of a percentage below the price when the plan is made. */
/** Which list of Arc markets `markets` shows. */
export type MarketsView = 'top' | 'gainers' | 'losers' | 'volume' | 'new'

export type BracketEntry = { mode: 'market' } | { mode: 'limit'; price: string } | { mode: 'dip'; pct: number }
/** One exit of a bracket: a price, or a percentage move from the entry price. */
export type LevelSpec = { abs: string } | { pct: number }

export type ParseResult = { ok: true; intent: Intent } | { ok: false; error: string; example?: string }

/** Commands that only read: answered at once from live data, nothing to confirm and nothing to sign. */
export const READ_ONLY_KINDS: readonly Intent['kind'][] = ['help', 'balance', 'orders', 'price', 'history', 'fees', 'pnl', 'volume', 'allocation', 'order_info', 'why', 'tokens', 'status', 'holding', 'dcas', 'estimate', 'bridge', 'markets', 'market', 'compare']
export const isReadOnly = (i: Intent) => READ_ONLY_KINDS.includes(i.kind)

export const EXAMPLES = {
  buy: 'buy 10 USDC of cirBTC',
  sell: 'sell 50% of cirBTC',
  limit: 'limit buy cirBTC 5 USDC at 70000',
  stopLoss: 'stop loss 0.001 cirBTC at 80000',
  takeProfit: 'take profit 0.001 cirBTC at 100000',
  stopLimit: 'stop limit 0.001 cirBTC stop 80000 limit 79000',
  trailing: 'trailing stop 0.001 cirBTC 5%',
  oco: 'oco 0.001 cirBTC sl 80000 tp 100000',
  dca: 'dca 5 USDC into cirBTC daily for 7 days',
  cancel: 'cancel order 12',
  dcaManage: 'pause dca 3',
  orderInfo: 'order 12',
  why: 'why order 12',
  holding: 'holding cirBTC',
  markets: 'markets · top gainers · top losers · most traded',
  market: 'market WETH',
  compare: 'compare cirBTC WETH',
  estimate: 'estimate buy 100 USDC of cirBTC',
  cancelAll: 'cancel all orders',
  bracket: 'bracket buy 2000 USDC of WETH dip 4% tp +12% sl -3%',
  twap: 'twap buy 10000 USDC of WETH over 2 hours',
  ladder: 'ladder buy 3000 USDC of cirBTC from 88000 to 91000 in 5 orders',
  reduce: 'close 50% of WETH and move stop to breakeven',
  cancelWhere: 'cancel limit orders below market',
  bridge: 'bridge 1000 USDC from arbitrum',
} as const

const FILLERS = new Set(['of', 'with', 'into', 'in', 'using', 'to', 'the', 'a', 'an', 'my', 'worth', 'on', 'per', 'each', 'please', 'now', 'market', 'token', 'tokens', 'coin', 'coins', 'some', 'just', 'me', 'i', 'want', 'wanna', 'would', 'like', 'can', 'you', 'could', 'kindly', 'and', 'then'])
const NUM = /^\d+(?:\.\d+)?$/
const PCT = /^\d+(?:\.\d+)?%$/
const SYMBOL = /^(?:[a-z][a-z0-9]{1,15}|0x[0-9a-f]{40})$/
const QUOTE_WORDS = new Set(['usdc', 'usd'])
const FREQ: Record<string, Frequency> = { hourly: 'hourly', hour: 'hourly', daily: 'daily', day: 'daily', weekly: 'weekly', week: 'weekly', monthly: 'monthly', month: 'monthly' }
const PRICE_MARKERS = new Set(['dip', 'at', 'stop', 'limit', 'sl', 'tp', 'stoploss', 'takeprofit', 'target', 'cap', 'max', 'below', 'under', 'trail', 'by', 'distance'])
const RESERVED = new Set([
  ...PRICE_MARKERS,
  'for', 'every', 'days', 'weeks', 'months', 'buy', 'sell', 'dca', 'all', 'half', 'order', 'price', 'orders', 'plan', 'id', 'why', 'status', 'tokens', 'estimate', 'holding', 'dcas', 'markets', 'market', 'compare', 'gainers', 'losers', 'movers', 'top', 'versus', 'vs', 'list', 'plans', 'details', 'info', 'over', 'buys', 'parts', 'slices', 'equal', 'from', 'between', 'across', 'rungs', 'steps', 'breakeven', 'entry', 'hours', 'hour', 'hr', 'hrs', 'minutes', 'minute', 'min', 'mins', 'day', 'week', 'bracket', 'twap', 'ladder', 'reduce', 'close', 'bridge', 'split', 'spread', 'scale', 'grid', 'deposit', 'below', 'above', 'move', 'open', 'set', 'place', 'create', 'make', 'new', 'pending', 'current', 'stops', 'stop',
  ...Object.keys(FREQ),
  ...QUOTE_WORDS,
])

function fail(error: string, example?: string): ParseResult {
  return { ok: false, error, example }
}

/** Lower-cases and unifies spellings, so "Stop-Loss", "stop loss" and "SL" read the same. */
export function normalize(text: string): string[] {
  const t = text
    .toLowerCase()
    // 95,000 is one number; $10 means 10 USDC.
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/\$\s*(\d+(?:\.\d+)?)/g, '$1 usdc ')
    .replace(/#(?=\d)/g, ' ')
    .replace(/[,$]/g, ' ')
    .replace(/@/g, ' at ')
    .replace(/stop[\s_-]*limit/g, 'stoplimit')
    .replace(/stop[\s_-]*loss/g, 'stoploss')
    .replace(/take[\s_-]*profit/g, 'takeprofit')
    .replace(/trailing[\s_-]*(?:stop)?/g, 'trailing ')
    .replace(/\bkino\b|\bpurchase\b/g, 'buy')
    .replace(/\bbecho\b/g, 'sell')
    .replace(/\bsl\b/g, 'stoploss')
    .replace(/\btp\b/g, 'takeprofit')
    .replace(/break[\s_-]*even/g, 'breakeven')
    // "tp +12%" and "sl -3%": the word already says which way, so the sign is dropped
    .replace(/(takeprofit|stoploss)\s+[+-](?=\d)/g, '$1 ')
    .replace(/(\d)\s+%/g, '$1%')
    .replace(/[?!.;]+$/g, '')
  return t.split(/\s+/).filter((w) => w && !FILLERS.has(w))
}

interface Slots {
  /** marker -> the number that follows it (a price, a percent for trail, a duration). */
  marked: Map<string, string>
  /** word indexes that belong to a marker, so they are not read as the amount. */
  used: Set<number>
}

function readSlots(words: string[]): Slots {
  const marked = new Map<string, string>()
  const used = new Set<number>()
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (!PRICE_MARKERS.has(w) && w !== 'for') continue
    let j = i + 1
    if (QUOTE_WORDS.has(words[j] ?? '')) j++
    const v = words[j]
    if (v && (NUM.test(v) || PCT.test(v))) {
      // The first marker wins: "stop loss ... at 80000" must keep 80000 for stoploss, not for "at".
      if (!marked.has(w)) marked.set(w, v)
      used.add(j)
    }
  }
  return { marked, used }
}

interface Found {
  amount: Amount | null
  token: string | null
  /** True when more than one distinct token name or amount was typed. */
  conflict?: string
}

function findAmountAndToken(words: string[], slots: Slots, defaultUnit: 'usdc' | 'token'): Found {
  let amount: Amount | null = null
  let unitWord: string | null = null
  for (let i = 0; i < words.length && !amount; i++) {
    const w = words[i]
    if (slots.used.has(i)) continue
    if (w === 'all') amount = { kind: 'all' }
    else if (w === 'half') amount = { kind: 'percent', value: 50 }
    else if (PCT.test(w)) amount = { kind: 'percent', value: Number(w.slice(0, -1)) }
    else if (NUM.test(w)) {
      const next = words[i + 1]
      if (next && QUOTE_WORDS.has(next)) amount = { kind: 'usdc', value: w }
      else if (next && SYMBOL.test(next) && !RESERVED.has(next)) {
        amount = { kind: 'token', value: w }
        unitWord = next
      } else amount = defaultUnit === 'usdc' ? { kind: 'usdc', value: w } : { kind: 'token', value: w }
    }
  }
  // The token is the first real name that is not a keyword, a number or the quote currency.
  const names = words.filter((w, i) => !slots.used.has(i) && SYMBOL.test(w) && !RESERVED.has(w) && !NUM.test(w))
  const distinct = [...new Set(names)]
  if (distinct.length > 1) return { amount, token: distinct[0], conflict: `I read more than one token name (${distinct.join(', ')}). Use one token per command.` }
  return { amount, token: distinct[0] ?? unitWord }
}

function amountError(a: Amount | null, example: string): ParseResult | null {
  if (!a) return fail('I could not find an amount.', example)
  if (a.kind === 'percent' && !(a.value > 0 && a.value <= 100)) return fail('A percentage must be above 0 and at most 100.', example)
  if ((a.kind === 'usdc' || a.kind === 'token') && !(Number(a.value) > 0)) return fail('The amount must be above zero.', example)
  return null
}

function price(slots: Slots, keys: string[]): string | null {
  for (const k of keys) {
    const v = slots.marked.get(k)
    if (v && NUM.test(v) && Number(v) > 0) return v
  }
  return null
}

/** "history page 3" or "history 3": the page asked for, at least 1. */
function pageArg(rest: string[]): number {
  for (let i = 0; i < rest.length; i++) {
    const n = rest[i] === 'page' ? rest[i + 1] : /^\d{1,4}$/.test(rest[i]) ? rest[i] : undefined
    if (n && /^\d{1,4}$/.test(n)) return Math.max(1, Number(n))
  }
  return 1
}

const TOKEN_LIST = /^\s*(tokens?|coins?|pairs|token list|list tokens|list coins)\s*[?!.]*\s*$/i

/** Words that choose the list `markets` shows. */
function marketsView(words: string[]): MarketsView {
  if (words.some((w) => ['gainers', 'gainer', 'winners', 'up', 'best', 'pumping', 'rising'].includes(w))) return 'gainers'
  if (words.some((w) => ['losers', 'loser', 'down', 'worst', 'dumping', 'falling'].includes(w))) return 'losers'
  if (words.some((w) => ['volume', 'traded', 'busiest', 'active', 'liquid'].includes(w))) return 'volume'
  if (words.some((w) => ['new', 'newest', 'latest', 'fresh'].includes(w))) return 'new'
  return 'top'
}

const SYMBOL_WORD = /^(?:[a-z][a-z0-9]{1,15}|0x[0-9a-f]{40})$/
const LIST_WORDS = ['top', 'gainers', 'losers', 'movers', 'volume', 'new', 'overview', 'list', 'markets', 'tokens', 'coins', 'by', 'most', 'traded']

/** `market WETH`, `compare A B`, `A vs B`, `markets gainers`: read before the filler words (market, token) are dropped. */
function parseMarketCommand(text: string): ParseResult | null {
  const t = text.toLowerCase().replace(/[?!.;]+$/g, '').trim()
  const w = t.split(/\s+/)
  if (w[0] === 'market' && w.length >= 2 && !LIST_WORDS.includes(w[1])) {
    const token = w.slice(1).find((x) => SYMBOL_WORD.test(x) && !['of', 'for', 'the', 'my', 'data', 'info', 'stats', 'price'].includes(x))
    return token ? { ok: true, intent: { kind: 'market', token } } : null
  }
  if (w[0] === 'markets' || w[0] === 'market' || w[0] === 'movers' || w[0] === 'gainers' || w[0] === 'losers' || (w[0] === 'top' && w.length >= 2 && ['gainers', 'losers', 'movers', 'markets', 'tokens', 'coins'].includes(w[1]))) {
    // `markets` alone, or `markets gainers`, `top gainers`: a list. Anything else after it is not part of this command.
    if (w.slice(1).every((x) => LIST_WORDS.includes(x))) return { ok: true, intent: { kind: 'markets', view: marketsView(w) } }
    return null
  }
  if (w[0] === 'compare') {
    const names = [...new Set(w.slice(1).filter((x) => SYMBOL_WORD.test(x) && !['and', 'with', 'vs', 'versus', 'to', 'the', 'of', 'price', 'prices'].includes(x)))]
    if (names.length === 2) return { ok: true, intent: { kind: 'compare', a: names[0], b: names[1] } }
    return fail('Name two tokens to compare, for example: ' + EXAMPLES.compare, EXAMPLES.compare)
  }
  const vs = /^([a-z][a-z0-9]{1,15})\s+(?:vs\.?|versus)\s+([a-z][a-z0-9]{1,15})$/.exec(t)
  if (vs && vs[1] !== vs[2]) return { ok: true, intent: { kind: 'compare', a: vs[1], b: vs[2] } }
  return null
}

// ---------- strategies: bracket, TWAP, ladder, reduce, cancel by price, bridge ----------

const UNIT_SECONDS: Record<string, number> = { minute: 60, minutes: 60, min: 60, mins: 60, hour: 3_600, hours: 3_600, hr: 3_600, hrs: 3_600, day: 86_400, days: 86_400, week: 604_800, weeks: 604_800 }

/** "2 hours", "30 minutes", "hour" (one) as seconds, from the words starting at `i`. Null when it is not a duration. */
function durationAt(words: string[], i: number): number | null {
  const first = words[i]
  if (first === undefined) return null
  if (first in UNIT_SECONDS) return UNIT_SECONDS[first]
  if (NUM.test(first) && words[i + 1] !== undefined && words[i + 1] in UNIT_SECONDS) {
    const s = Number(first) * UNIT_SECONDS[words[i + 1]]
    return Number.isFinite(s) && s > 0 ? Math.round(s) : null
  }
  return null
}

function levelFrom(v: string | undefined): LevelSpec | null {
  if (!v) return null
  if (PCT.test(v)) return Number(v.slice(0, -1)) > 0 ? { pct: Number(v.slice(0, -1)) } : null
  return NUM.test(v) && Number(v) > 0 ? { abs: v } : null
}

function parseBracket(rest: string[]): ParseResult {
  const slots = readSlots(rest)
  const f = findAmountAndToken(rest, slots, 'usdc')
  if (f.conflict) return fail(f.conflict, EXAMPLES.bracket)
  if (!f.token) return fail('Which token?', EXAMPLES.bracket)
  const err = amountError(f.amount, EXAMPLES.bracket)
  if (err) return err
  if (f.amount!.kind !== 'usdc') return fail('A bracket entry needs the USDC to spend.', EXAMPLES.bracket)
  const tp = levelFrom(slots.marked.get('takeprofit'))
  const sl = levelFrom(slots.marked.get('stoploss'))
  if (!tp || !sl) return fail('A bracket needs both a take-profit and a stop-loss, as a price or a percentage.', EXAMPLES.bracket)
  let entry: BracketEntry = { mode: 'market' }
  const dip = slots.marked.get('dip')
  const at = slots.marked.get('at')
  if (dip !== undefined) {
    if (!PCT.test(dip) || !(Number(dip.slice(0, -1)) > 0 && Number(dip.slice(0, -1)) < 100)) return fail('A dip is a percentage between 0 and 100, for example dip 4%.', EXAMPLES.bracket)
    entry = { mode: 'dip', pct: Number(dip.slice(0, -1)) }
  } else if (at !== undefined) {
    if (!NUM.test(at) || !(Number(at) > 0)) return fail('The entry price must be a number.', EXAMPLES.bracket)
    entry = { mode: 'limit', price: at }
  }
  if ('abs' in tp && 'abs' in sl && Number(tp.abs) <= Number(sl.abs)) return fail('The take-profit must be above the stop-loss.', EXAMPLES.bracket)
  return { ok: true, intent: { kind: 'bracket', token: f.token, amount: f.amount!.value, entry, tp, sl } }
}

function parseTwap(rest: string[]): ParseResult {
  const slots = readSlots(rest)
  const f = findAmountAndToken(rest, slots, 'usdc')
  if (f.conflict) return fail(f.conflict, EXAMPLES.twap)
  if (!f.token) return fail('Which token?', EXAMPLES.twap)
  const err = amountError(f.amount, EXAMPLES.twap)
  if (err) return err
  if (f.amount!.kind !== 'usdc') return fail('A TWAP spends USDC, so give the total in USDC.', EXAMPLES.twap)
  let span: number | undefined
  let every: number | undefined
  let buys: number | undefined
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === 'over') span ??= durationAt(rest, i + 1) ?? undefined
    if (rest[i] === 'every') every ??= durationAt(rest, i + 1) ?? undefined
    if ((rest[i] === 'buys' || rest[i] === 'parts' || rest[i] === 'slices') && i > 0) {
      const back = rest[i - 1] === 'equal' ? rest[i - 2] : rest[i - 1]
      if (back && /^\d{1,4}$/.test(back)) buys ??= Number(back)
    }
  }
  if (span === undefined && !(buys !== undefined && every !== undefined)) return fail('Say how long to spread it ("over 2 hours"), or how many buys and how often ("10 buys every 4 hours").', EXAMPLES.twap)
  return { ok: true, intent: { kind: 'twap', token: f.token, total: f.amount!.value, spanSeconds: span, buys, everySeconds: every } }
}

function parseLadder(rest: string[]): ParseResult {
  const side: Side = rest.includes('sell') ? 'sell' : 'buy'
  const slots = readSlots(rest)
  const f = findAmountAndToken(rest, slots, side === 'buy' ? 'usdc' : 'token')
  if (f.conflict) return fail(f.conflict, EXAMPLES.ladder)
  if (!f.token) return fail('Which token?', EXAMPLES.ladder)
  const err = amountError(f.amount, EXAMPLES.ladder)
  if (err) return err
  const amount = f.amount!
  if (side === 'buy' && amount.kind !== 'usdc') return fail('A buy ladder spends USDC, so give the total in USDC.', EXAMPLES.ladder)
  if (side === 'sell' && amount.kind === 'usdc') return fail('A sell ladder needs an amount of the token, a percentage or "all".', EXAMPLES.ladder)
  const at = rest.findIndex((w) => w === 'from' || w === 'between')
  const prices: string[] = []
  if (at >= 0) for (let i = at + 1; i < rest.length && prices.length < 2; i++) if (NUM.test(rest[i])) prices.push(rest[i])
  if (prices.length < 2) return fail('Give the price range: "from 88000 to 91000".', EXAMPLES.ladder)
  let count = 0
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === 'orders' || rest[i] === 'rungs' || rest[i] === 'steps') {
      const back = rest[i - 1] === 'limit' ? rest[i - 2] : rest[i - 1]
      if (back && /^\d{1,3}$/.test(back)) count = Number(back)
    }
  }
  if (count < 2 || count > 20) return fail('A ladder has 2 to 20 orders, for example "in 5 orders".', EXAMPLES.ladder)
  if (!(Number(prices[0]) > 0) || !(Number(prices[1]) > 0)) return fail('Prices must be above zero.', EXAMPLES.ladder)
  if (prices[0] === prices[1]) return fail('The two prices of a ladder must differ.', EXAMPLES.ladder)
  return { ok: true, intent: { kind: 'ladder', side, token: f.token, amount, from: prices[0], to: prices[1], count } }
}

function parseReduce(verb: string, rest: string[], slots: Slots): ParseResult {
  const f = findAmountAndToken(rest, slots, 'token')
  if (f.conflict) return fail(f.conflict, EXAMPLES.reduce)
  if (!f.token) return fail('Which token?', EXAMPLES.reduce)
  const err = amountError(f.amount, EXAMPLES.reduce)
  if (err) return err
  const amount = f.amount!
  if (amount.kind === 'usdc') return fail('Closing takes an amount of the token, a percentage, or "all".', EXAMPLES.reduce)
  const breakeven = rest.includes('breakeven')
  const stop = slots.marked.get('stoploss')
  if (breakeven) return { ok: true, intent: { kind: 'reduce', token: f.token, amount, stopAt: 'breakeven' } }
  if (stop !== undefined && NUM.test(stop) && Number(stop) > 0) return { ok: true, intent: { kind: 'reduce', token: f.token, amount, stopAt: { abs: stop } } }
  // Without a stop to move it is just a market sell of that part.
  void verb
  return { ok: true, intent: { kind: 'swap', side: 'sell', token: f.token, amount } }
}

function parseBridge(rest: string[]): ParseResult {
  // "bridge 1000 USDC from arbitrum and set a limit buy ..." is two requests: the chat layer reads it, not this one-line command.
  if (rest.some((w) => ['limit', 'buy', 'sell', 'order', 'orders', 'stoploss', 'takeprofit', 'dca', 'oco', 'trailing'].includes(w))) return fail('Say the deposit on its own, for example: bridge 1000 USDC from arbitrum. Then place the order once the USDC has arrived.', EXAMPLES.bridge)
  const amount = rest.find((w) => NUM.test(w) && Number(w) > 0) ?? null
  const from = rest.indexOf('from')
  const source = from >= 0 ? (rest.slice(from + 1).find((w) => /^[a-z][a-z0-9-]{1,20}$/.test(w) && !QUOTE_WORDS.has(w)) ?? null) : null
  return { ok: true, intent: { kind: 'bridge', amount, source } }
}

export function parseCommand(text: string): ParseResult {
  // "token" and "coins" are filler words in a trade ("buy 5 USDC of token WETH"), so the bare word is read before they are dropped.
  if (TOKEN_LIST.test(text)) return { ok: true, intent: { kind: 'tokens' } }
  const market = parseMarketCommand(text)
  if (market) return market
  const words = normalize(text)
  if (words.length === 0) return fail('Type a command, for example: ' + EXAMPLES.buy)
  const verb = words[0]
  const rest = words.slice(1)
  const slots = readSlots(rest)

  switch (verb) {
    case 'help':
    case 'commands':
    case '?':
      return { ok: true, intent: { kind: 'help' } }
    case 'balance':
    case 'balances':
    case 'portfolio':
      return { ok: true, intent: { kind: 'balance' } }
    case 'orders':
    case 'positions':
      return { ok: true, intent: { kind: 'orders' } }
    case 'order':
    case 'details':
    case 'detail':
    case 'info': {
      const id = rest.find((w) => /^\d{1,9}$/.test(w))
      if (!id) return verb === 'order' && rest.length === 0 ? { ok: true, intent: { kind: 'orders' } } : fail('Which order? For example: ' + EXAMPLES.orderInfo, EXAMPLES.orderInfo)
      return { ok: true, intent: { kind: 'order_info', id: Number(id) } }
    }
    case 'why':
    case 'explain': {
      const id = rest.find((w) => /^\d{1,9}$/.test(w))
      return { ok: true, intent: { kind: 'why', id: id ? Number(id) : undefined } }
    }
    case 'tokens':
    case 'coins':
    case 'markets':
    case 'pairs':
      return { ok: true, intent: { kind: 'tokens' } }
    case 'status':
    case 'health':
    case 'system':
      return { ok: true, intent: { kind: 'status' } }
    case 'holdings':
      return { ok: true, intent: { kind: 'balance' } }
    case 'holding':
    case 'have': {
      const token = rest.find((w) => SYMBOL.test(w) && !RESERVED.has(w))
      return token ? { ok: true, intent: { kind: 'holding', token } } : fail('Which token? For example: ' + EXAMPLES.holding, EXAMPLES.holding)
    }
    case 'dcas':
      return { ok: true, intent: { kind: 'dcas' } }
    case 'estimate':
    case 'simulate':
    case 'preview': {
      const side: Side = rest[0] === 'sell' ? 'sell' : 'buy'
      const body = rest[0] === 'buy' || rest[0] === 'sell' ? rest.slice(1) : rest
      const f = findAmountAndToken(body, readSlots(body), side === 'buy' ? 'usdc' : 'token')
      if (f.conflict) return fail(f.conflict, EXAMPLES.estimate)
      if (!f.token) return fail('Which token?', EXAMPLES.estimate)
      const err = amountError(f.amount, EXAMPLES.estimate)
      if (err) return err
      const amount = f.amount!
      if (side === 'buy' && amount.kind !== 'usdc') return fail('An estimate for a buy needs the USDC to spend.', EXAMPLES.estimate)
      if (side === 'sell' && amount.kind === 'usdc') return fail('An estimate for a sell needs an amount of the token, a percentage, or "all".', 'estimate sell 0.001 cirBTC')
      return { ok: true, intent: { kind: 'estimate', side, token: f.token, amount } }
    }
    case 'history':
    case 'trades':
    case 'activity':
    case 'transactions':
      return { ok: true, intent: { kind: 'history', page: pageArg(rest) } }
    case 'fees':
    case 'fee':
    case 'costs':
      return { ok: true, intent: { kind: 'fees', page: pageArg(rest) } }
    case 'pnl':
    case 'profit':
    case 'performance':
      return { ok: true, intent: { kind: 'pnl' } }
    case 'volume':
      return { ok: true, intent: { kind: 'volume' } }
    case 'allocation':
      return { ok: true, intent: { kind: 'allocation' } }
    case 'price':
    case 'quote': {
      const token = rest.find((w) => SYMBOL.test(w) && !RESERVED.has(w))
      return token ? { ok: true, intent: { kind: 'price', token } } : fail('Which token? For example: price cirBTC')
    }

    case 'buy':
    case 'sell': {
      const f = findAmountAndToken(rest, slots, verb === 'buy' ? 'usdc' : 'token')
      if (f.conflict) return fail(f.conflict, verb === 'buy' ? EXAMPLES.buy : EXAMPLES.sell)
      if (!f.token) return fail('Which token?', verb === 'buy' ? EXAMPLES.buy : EXAMPLES.sell)
      const err = amountError(f.amount, verb === 'buy' ? EXAMPLES.buy : EXAMPLES.sell)
      if (err) return err
      const amount = f.amount!
      if (verb === 'buy' && amount.kind !== 'usdc') return fail('A market buy needs the USDC to spend, so the result is exact.', EXAMPLES.buy)
      if (verb === 'sell' && amount.kind === 'usdc') return fail('A market sell needs an amount of the token, a percentage, or "all".', EXAMPLES.sell)
      return { ok: true, intent: { kind: 'swap', side: verb, token: f.token, amount } }
    }

    case 'limit': {
      const side = rest[0]
      if (side !== 'buy' && side !== 'sell') return fail('Say whether it is a limit buy or a limit sell.', EXAMPLES.limit)
      const body = rest.slice(1)
      const s = readSlots(body)
      const f = findAmountAndToken(body, s, side === 'buy' ? 'usdc' : 'token')
      if (f.conflict) return fail(f.conflict, EXAMPLES.limit)
      if (!f.token) return fail('Which token?', EXAMPLES.limit)
      const err = amountError(f.amount, EXAMPLES.limit)
      if (err) return err
      const p = price(s, ['at', 'limit', 'below', 'under', 'target'])
      if (!p) return fail('A limit order needs a price: "at 70000".', EXAMPLES.limit)
      const amount = f.amount!
      if (side === 'buy' && amount.kind !== 'usdc') return fail('A limit buy needs the USDC to spend.', EXAMPLES.limit)
      if (side === 'sell' && amount.kind === 'usdc') return fail('A limit sell needs an amount of the token, a percentage, or "all".', 'limit sell 0.001 cirBTC at 95000')
      return { ok: true, intent: { kind: 'limit', side, token: f.token, amount, price: p } }
    }

    case 'stoploss':
    case 'takeprofit': {
      const ex = verb === 'stoploss' ? EXAMPLES.stopLoss : EXAMPLES.takeProfit
      const f = findAmountAndToken(rest, slots, 'token')
      if (f.conflict) return fail(f.conflict, ex)
      if (!f.token) return fail('Which token?', ex)
      const err = amountError(f.amount, ex)
      if (err) return err
      if (f.amount!.kind === 'usdc') return fail('Stops sell the token, so give an amount of the token, a percentage, or "all".', ex)
      const p = price(slots, ['at', 'stop', 'target', 'stoploss', 'takeprofit'])
      if (!p) return fail('This needs a trigger price: "at 80000".', ex)
      return { ok: true, intent: verb === 'stoploss' ? { kind: 'stop_loss', token: f.token, amount: f.amount!, price: p } : { kind: 'take_profit', token: f.token, amount: f.amount!, price: p } }
    }

    case 'stoplimit': {
      const f = findAmountAndToken(rest, slots, 'token')
      if (f.conflict) return fail(f.conflict, EXAMPLES.stopLimit)
      if (!f.token) return fail('Which token?', EXAMPLES.stopLimit)
      const err = amountError(f.amount, EXAMPLES.stopLimit)
      if (err) return err
      if (f.amount!.kind === 'usdc') return fail('Stops sell the token, so give an amount of the token, a percentage, or "all".', EXAMPLES.stopLimit)
      const stop = price(slots, ['stop', 'at'])
      const limit = price(slots, ['limit'])
      if (!stop || !limit) return fail('A stop-limit needs both prices: "stop 80000 limit 79000".', EXAMPLES.stopLimit)
      return { ok: true, intent: { kind: 'stop_limit', token: f.token, amount: f.amount!, stop, limit } }
    }

    case 'trailing': {
      // A trailing stop has two percentages at most: the amount and the distance. The distance follows "trail" or "by", or is the last one.
      const pcts = rest.filter((w) => PCT.test(w))
      const marked = slots.marked.get('trail') ?? slots.marked.get('by') ?? slots.marked.get('distance')
      const trail = marked && PCT.test(marked) ? marked : pcts[pcts.length - 1]
      if (!trail) return fail('A trailing stop needs a distance: "5%".', EXAMPLES.trailing)
      const trailIdx = rest.lastIndexOf(trail)
      const used = new Set([...slots.used, trailIdx])
      const f = findAmountAndToken(rest, { marked: slots.marked, used }, 'token')
      if (f.conflict) return fail(f.conflict, EXAMPLES.trailing)
      if (!f.token) return fail('Which token?', EXAMPLES.trailing)
      const err = amountError(f.amount, EXAMPLES.trailing)
      if (err) return err
      if (f.amount!.kind === 'usdc') return fail('Stops sell the token, so give an amount of the token, a percentage, or "all".', EXAMPLES.trailing)
      const pct = Number(trail.slice(0, -1))
      if (!(pct >= 0.1 && pct <= 50)) return fail('The trailing distance must be between 0.1% and 50%.', EXAMPLES.trailing)
      return { ok: true, intent: { kind: 'trailing', token: f.token, amount: f.amount!, trailPct: trail.slice(0, -1) } }
    }

    case 'oco': {
      const f = findAmountAndToken(rest, slots, 'token')
      if (f.conflict) return fail(f.conflict, EXAMPLES.oco)
      if (!f.token) return fail('Which token?', EXAMPLES.oco)
      const err = amountError(f.amount, EXAMPLES.oco)
      if (err) return err
      if (f.amount!.kind === 'usdc') return fail('An OCO sells the token, so give an amount of the token, a percentage, or "all".', EXAMPLES.oco)
      const stop = price(slots, ['stoploss', 'stop'])
      const take = price(slots, ['takeprofit', 'target'])
      if (!stop || !take) return fail('An OCO needs both a stop-loss and a take-profit price.', EXAMPLES.oco)
      return { ok: true, intent: { kind: 'oco', token: f.token, amount: f.amount!, stop, take } }
    }

    case 'dca': {
      if (rest.length === 0 || rest.every((w) => w === 'list' || w === 'plans' || w === 'status' || w === 'all')) return { ok: true, intent: { kind: 'dcas' } }
      const f = findAmountAndToken(rest, slots, 'usdc')
      if (f.conflict) return fail(f.conflict, EXAMPLES.dca)
      if (!f.token) return fail('Which token?', EXAMPLES.dca)
      const err = amountError(f.amount, EXAMPLES.dca)
      if (err) return err
      if (f.amount!.kind !== 'usdc') return fail('A DCA plan spends USDC each time: "dca 5 USDC into cirBTC daily for 7 days".', EXAMPLES.dca)
      const forIdx = rest.indexOf('for')
      // The unit after "for 7 days" is a duration, not the frequency.
      const freqWord = rest.find((w, i) => FREQ[w] && !(forIdx >= 0 && i === forIdx + 2))
      if (!freqWord) return fail('How often? hourly, daily, weekly or monthly.', EXAMPLES.dca)
      const durNum = forIdx >= 0 ? rest[forIdx + 1] : undefined
      if (!durNum || !NUM.test(durNum)) return fail('For how long? For example "for 7 days".', EXAMPLES.dca)
      const unit = rest[forIdx + 2] ?? 'days'
      const mult = /^week/.test(unit) ? 7 : /^month/.test(unit) ? 30 : 1
      const days = Number(durNum) * mult
      if (!Number.isInteger(days) || days < 1) return fail('The duration must be a whole number of days or more.', EXAMPLES.dca)
      const cap = price(slots, ['cap', 'max', 'below', 'under'])
      return { ok: true, intent: { kind: 'dca', token: f.token, perBuy: f.amount!.value, frequency: FREQ[freqWord], days, cap: cap ?? undefined } }
    }

    case 'bracket':
      return parseBracket(rest)
    case 'twap':
      return parseTwap(rest)
    case 'split':
    case 'spread':
      return rest.includes('buys') || rest.includes('over') ? parseTwap(rest) : fail('Say how to split it: "split 5000 USDC into 10 buys of WETH every 4 hours".', EXAMPLES.twap)
    case 'ladder':
    case 'scale':
    case 'grid':
      return parseLadder(rest)
    case 'reduce':
    case 'close':
      return parseReduce(verb, rest, slots)
    case 'bridge':
    case 'deposit':
      return parseBridge(rest)
    case 'cancel':
    case 'pause':
    case 'resume': {
      // A number that follows "below" or "above" is a price, not an order id.
      if (verb === 'cancel' && !rest.some((w, i) => /^\d+$/.test(w) && !slots.used.has(i)) && (rest.includes('below') || rest.includes('above'))) {
        const relation = rest.includes('below') ? 'below' : 'above'
        const price = slots.marked.get(relation)
        const token = rest.find((w) => SYMBOL.test(w) && !RESERVED.has(w) && !NUM.test(w))
        const side: Side | undefined = rest.includes('buy') ? 'buy' : rest.includes('sell') ? 'sell' : undefined
        return { ok: true, intent: { kind: 'cancel_all', scope: 'orders', where: { relation, price: price && NUM.test(price) ? price : undefined, token, type: rest.includes('limit') ? 'limit' : undefined, side } } }
      }
      if (verb === 'cancel' && rest.includes('all') && !rest.some((w) => /^\d+$/.test(w))) {
        const scope = rest.includes('dca') || rest.includes('plan') ? 'dca' : rest.includes('order') || rest.includes('orders') ? 'orders' : 'all'
        return { ok: true, intent: { kind: 'cancel_all', scope } }
      }
      const target = rest.find((w) => w === 'order' || w === 'dca' || w === 'plan')
      const id = rest.find((w) => /^\d+$/.test(w))
      if (!id) return fail(`Which one? For example: ${verb === 'cancel' ? EXAMPLES.cancel : EXAMPLES.dcaManage}`)
      const n = Number(id)
      if (verb === 'cancel' && (target === 'order' || target === undefined)) return { ok: true, intent: { kind: 'cancel_order', id: n } }
      if (target === 'dca' || target === 'plan') return { ok: true, intent: { kind: 'manage_dca', action: verb, id: n } }
      return fail(`Say "${verb} order <id>" or "${verb} dca <id>".`, EXAMPLES.cancel)
    }

    default:
      return fail(`I do not know "${verb}". Type "help" to see what I understand.`, EXAMPLES.buy)
  }
}

/** The lines shown under "help". */
export const HELP_LINES: [string, string][] = [
  ['Market buy', EXAMPLES.buy],
  ['Market sell', EXAMPLES.sell + '  (or: sell all cirBTC, sell 0.001 cirBTC)'],
  ['Limit order', EXAMPLES.limit],
  ['Stop-loss', EXAMPLES.stopLoss],
  ['Take-profit', EXAMPLES.takeProfit],
  ['Stop-limit', EXAMPLES.stopLimit],
  ['Trailing stop', EXAMPLES.trailing],
  ['OCO', EXAMPLES.oco],
  ['DCA', EXAMPLES.dca + '  (optional: cap 90000)'],
  ['Cancel an order', EXAMPLES.cancel],
  ['Pause, resume or cancel a DCA', EXAMPLES.dcaManage],
  ['Look things up', 'price cirBTC · balance · orders · dcas · tokens · status'],
  ['Arc markets (real pool data)', EXAMPLES.markets],
  ['One market, or two side by side', EXAMPLES.market + ' · ' + EXAMPLES.compare + '  (add "as a table", "as json", "in bullets" or "short" to any answer)'],
  ['One order, and why it waits', 'order 12 · why order 12 · holding cirBTC'],
  ['Estimate a swap', 'estimate buy 100 USDC of cirBTC'],
  ['Cancel everything', 'cancel all orders · cancel all dca'],
  ['Cancel by price', EXAMPLES.cancelWhere + '  (or: above market, or below 90000)'],
  ['Bracket (entry, take-profit, stop-loss)', EXAMPLES.bracket],
  ['TWAP (spread a buy over time)', EXAMPLES.twap + '  (or: 10 buys every 4 hours)'],
  ['Ladder of limit orders', EXAMPLES.ladder],
  ['Close part and move the stop', EXAMPLES.reduce],
  ['Bring USDC in from another chain', EXAMPLES.bridge],
  ['Trade history and fees', 'history · fees · history page 2'],
  ['Profit, volume and allocation', 'pnl · volume · allocation'],
]
