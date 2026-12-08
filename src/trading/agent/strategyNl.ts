/**
 * Reads a plain sentence (English, Bangla, Banglish, Hindi, Hinglish) as a structured strategy proposal.
 *
 * Fixed word lists and fixed rules, on the device, no model: the same sentence always gives the same strategy. The result is never a trade.
 * It is a draft that goes through validateStrategy (so an impossible request is refused with a reason), then the preview card, and only then,
 * on the trader's tap, through the normal plan and wallet signature. A sentence the rules cannot read is not guessed at: the answer says what
 * is missing.
 *
 * Words are first rewritten to a few marker tokens (~dip~, ~rise~, ~tp~, ~sl~, ~daily~ ...) in every supported script. Each marker then claims
 * the percentage next to it, so "5% komle", "dips 5%", "५% गिरे" and "5% কমলে" all give a 5% dip.
 */
import { detectLanguage, normalizeForRules, type Lang } from './lang'
import { autoName, blankStrategy, deriveMode, scheduleRuns, trimNum, validateStrategy, type Entry, type Frequency, type Strategy } from './strategy'

export interface NlContext {
  tokens: { symbol: string; name?: string }[]
  quote: string
  /** The trader's Settings slippage in percent, used when the sentence names none. */
  slippagePct: number
  expiryDays: number
}

export type Proposal = { kind: 'proposal'; strategy: Strategy; lang: Lang; assumptions: string[] } | { kind: 'error'; message: string; lang: Lang }

// ---------------------------------------------------------------- vocabulary (all scripts)

const MARKERS: [RegExp, string][] = [
  // multi-word forms first
  [/take[\s_-]*profit|profit[\s_-]*target|(?<![\p{L}])tp(?![\p{L}])|লাভে|লাভ|মুনাফা|मुनाफ़ा|मुनाफा|लाभ|प्रॉफिट|প্রফিট|\bmunafa\b|\blabh\b|\blav\b|\bnafa\b|\bprofit\b|\btarget\b/giu, ' ~tp~ '],
  [/stop[\s_-]*loss|(?<![\p{L}])sl(?![\p{L}])|স্টপ\s*লস|ক্ষতি|লসে|লস|स्टॉप\s*लॉस|नुकसान|लॉस|\bnuksan\b|\bloksan\b|\bkhoti\b|\bloss\b|\bstop\b/giu, ' ~sl~ '],
  [/\bdips?\b|\bdipped\b|\bdrops?\b|\bdropped\b|\bfalls?\b|\bfell\b|\bfallen\b|\bdeclines?d?\b|\bdown\b|\bpullback\b|\bcorrection\b|\bcrash(?:es)?\b|কমলে|কমে|নামলে|নামে|পড়লে|পতন|ডিপ|\bkomle\b|\bkome\b|\bnamle\b|\bporle\b|गिरे|गिरने|गिरता|गिरावट|गिर|घटे|घटने|\bgire\b|\bgirne\b|\bgirta\b|\bgirawat\b|\bghate\b|\bghatne\b/giu, ' ~dip~ '],
  [/at\s+or\s+below|less\s+than|\bbelow\b|\bunder\b|\bceiling\b|\bcap\b|max(?:imum)?\s+price|নিচে|नीचे|\bniche\b/giu, ' ~below~ '],
  [/at\s+or\s+above|more\s+than|\babove\b|উপরে|ऊपर|\bupore\b|\buper\b/giu, ' ~above~ '],
  [/max(?:imum)?\s+total|total\s+budget|total\s+cap|\bbudget\b|\bmaximum\b|up\s+to|বাজেট|সর্বোচ্চ|बजट|अधिकतम|\bsorboccho\b/giu, ' ~budget~ '],
  [/\brises?\b|\brose\b|\bpumps?\b|\bclimbs?\b|\bincreases?\b|\bsurges?\b|\bup\b|বাড়লে|বাড়ে|উঠলে|\bbarle\b|\buthle\b|बढ़े|बढ़ने|चढ़े|बढ़ता|\bbadhe\b|\bbadhne\b|\bchadhe\b|\bbarhe\b/giu, ' ~rise~ '],
  [/every\s+hour|\bhourly\b|প্রতি\s*ঘ[ণন]্টা|हर\s*घंटे|\bhar\s+ghante\b|\bprotighonta\b/giu, ' ~hourly~ '],
  [/every\s+day|each\s+day|per\s+day|\bdaily\b|প্রতিদিন|প্রতি\s*দিন|রোজ|रोज़|रोज|हर\s*दिन|प्रतिदिन|\bprotidin\b|\broj\b|\broz\b|\brozana\b|\bhar\s+din\b/giu, ' ~daily~ '],
  [/every\s+week|each\s+week|\bweekly\b|প্রতি\s*সপ্তাহ|সাপ্তাহিক|हर\s*हफ्ते|साप्ताहिक|प्रति\s*सप्ताह|\bprotisoptaho\b|\bsaptahik\b|\bhar\s+hafte\b|\bhar\s+haphte\b/giu, ' ~weekly~ '],
  [/every\s+month|each\s+month|\bmonthly\b|প্রতি\s*মাস|हर\s*महीने|\bhar\s+mahine\b/giu, ' ~monthly~ '],
  [/\bslippage\b|স্লিপেজ|स्लिपेज/giu, ' ~slip~ '],
  [/\bexpires?\b|\bexpiry\b|\bvalid\s+for\b|মেয়াদ|वैधता/giu, ' ~exp~ '],
  [/\bhalf\b|অর্ধেক|आधा|\badha\b|\bordhek\b/giu, ' 50% '],
  [/\btrim\b|\bexit\b/giu, ' sell '],
  [/\baccumulate\b/giu, ' buy '],
  [/\bat\b|@/giu, ' ~at~ '],
]

/** Rewrites money, percent and duration words to one spelling. */
function prepare(text: string): string {
  let t = normalizeForRules(text).toLowerCase()
  t = t
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/\$\s*(\d+(?:\.\d+)?)/g, ' $1 usdc ')
    .replace(/(\d+(?:\.\d+)?)\s*(?:usdc|usd|dollars?)\b/g, ' $1 usdc ')
    .replace(/(\d+(?:\.\d+)?)\s*(?:%|percent|per\s*cent|pct|শতাংশ|প্রতিশত|प्रतिशत|\bpratishat\b|\bshotangsho\b)/g, ' $1% ')
    .replace(/(\d+)\s*(?:days?|din|দিন|दिन)(?![\p{L}])/gu, ' $1d ')
    .replace(/(\d+)\s*(?:weeks?|soptaho|saptah|hafte|সপ্তাহ|हफ्ते?|सप्ताह)(?![\p{L}])/gu, ' $1w ')
    .replace(/(\d+)\s*(?:months?|mash|মাস|महीने?)(?![\p{L}])/gu, ' $1m ')
    .replace(/\b(?:for\s+)?(?:a|one|1)\s+week\b/g, ' 7d ')
    .replace(/\b(?:for\s+)?(?:a|one|1)\s+month\b/g, ' 30d ')
  t = t.replace(/কিনো|কেনো|কিনলে|খরিদো|kinle/gu, ' buy ').replace(/বেচো|বেচে|বেচ(?![p{L}])|becho|bechun|beche|bech|becna/gu, ' sell ')
  for (const [re, to] of MARKERS) t = t.replace(re, to)
  return t.replace(/\s+/g, ' ').trim()
}

interface Tok {
  text: string
  /** A number with its unit, when it is one. */
  num?: { value: number; unit: '' | '%' | 'd' | 'w' | 'm' }
  mark?: string
  claimed?: string
}

function tokenize(t: string): Tok[] {
  const out: Tok[] = []
  for (const m of t.matchAll(/~[a-z]+~|[+-]?\d+(?:\.\d+)?(?:%|d|w|m)?(?![\p{L}\d])|[\p{L}\p{M}][\p{L}\p{M}\d]*/gu)) {
    const w = m[0]
    if (w.startsWith('~')) out.push({ text: w, mark: w.slice(1, -1) })
    else {
      const n = /^[+-]?(\d+(?:\.\d+)?)(%|d|w|m)?$/.exec(w)
      if (n) out.push({ text: w, num: { value: Number(n[1]), unit: (n[2] as '%' | 'd' | 'w' | 'm' | undefined) ?? '' } })
      else out.push({ text: w })
    }
  }
  return out
}

/** Marks that take a percentage next to them, and what they mean. */
const PCT_MARKS = ['dip', 'rise', 'tp', 'sl', 'slip']

function claim(toks: Tok[], pred: (t: Tok) => boolean, mark: string, from: number, after: boolean, reach: number): Tok | null {
  const order = after ? [1, -1] : [-1, 1]
  let best: { tok: Tok; dist: number } | null = null
  for (let d = 1; d <= reach; d++) {
    for (const dir of order) {
      const i = from + dir * d
      const t = toks[i]
      if (t && t.num && !t.claimed && pred(t)) {
        if (!best) best = { tok: t, dist: d }
      }
    }
    if (best) break
  }
  if (best) best.tok.claimed = mark
  return best?.tok ?? null
}

const SCHEDULE: Record<string, Frequency> = { hourly: 'hourly', daily: 'daily', weekly: 'weekly', monthly: 'monthly' }

const LEAD: Record<Lang, string> = {
  en: 'I read this as a strategy, not a single trade. Check every rule below. Nothing is sent until you activate it, review the plan and sign in your wallet.',
  bn: 'আমি এটাকে একটি স্ট্র্যাটেজি হিসেবে বুঝেছি, একটিমাত্র ট্রেড নয়। নিচের প্রতিটি নিয়ম দেখে নিন। আপনি অ্যাক্টিভেট করে প্ল্যান দেখে ওয়ালেটে সাইন না করা পর্যন্ত কিছুই পাঠানো হবে না।',
  banglish: 'Ami eta ekta strategy hishebe bujhechi, shudhu ekta trade na. Niche proti ta rule dekhe nin. Apni activate kore plan dekhe wallet e sign na kora porjonto kichu pathano hobe na.',
  hi: 'मैंने इसे एक स्ट्रैटेजी के रूप में समझा है, सिर्फ़ एक ट्रेड नहीं। नीचे हर नियम जाँच लें। जब तक आप इसे एक्टिवेट करके प्लान देखकर वॉलेट में साइन नहीं करते, कुछ भी नहीं भेजा जाएगा।',
  hinglish: 'Maine ise ek strategy ke roop mein samjha hai, sirf ek trade nahin. Neeche har rule check kar lein. Jab tak aap ise activate karke plan dekhkar wallet mein sign nahin karte, kuch nahin bheja jayega.',
}
export const strategyLead = (lang: Lang): string => LEAD[lang] ?? LEAD.en

const EXAMPLE = 'Buy 20 USDC of ETH if it drops 5%, take profit at +12%, stop loss at -4%'

/** True when a sentence carries more than one rule, so it is a strategy and not one command. Used only to decide whether to try. */
export function looksLikeStrategy(raw: string): boolean {
  const toks = tokenize(prepare(raw))
  const marks = new Set(toks.filter((t) => t.mark).map((t) => t.mark))
  const hasPct = toks.some((t) => t.num?.unit === '%')
  const schedule = [...marks].some((m) => m && m in SCHEDULE)
  const rules = ['dip', 'rise', 'tp', 'sl', 'budget'].filter((m) => marks.has(m)).length
  return /\bstrateg(y|ies)\b|স্ট্র্যাটেজি|स्ट्रैटेजी/i.test(raw) || schedule || (hasPct && rules >= 1) || rules >= 2 || marks.has('below') || marks.has('above')
}

/**
 * The strategy a sentence asks for. null when the sentence is not about a strategy at all (it can still be a command or a question).
 * `{kind: 'error'}` when it clearly is one but cannot be built, with the reason in the trader's language where there is one.
 */
export function proposeStrategy(raw: string, ctx: NlContext): Proposal | null {
  const text = raw.trim().slice(0, 600)
  if (!text) return null
  const lang = detectLanguage(text)
  if (!looksLikeStrategy(text)) return null
  const toks = tokenize(prepare(text))
  const fail = (message: string): Proposal => ({ kind: 'error', message, lang })
  const sov = lang !== 'en'

  // ---- each marker claims the percentage (or duration) that belongs to it
  for (let i = 0; i < toks.length; i++) {
    const m = toks[i].mark
    if (m && PCT_MARKS.includes(m)) claim(toks, (t) => t.num!.unit === '%', m, i, !sov, 3)
    if (m === 'exp') claim(toks, (t) => ['d', 'w', 'm'].includes(t.num!.unit), 'exp', i, true, 3)
  }
  const pctOf = (mark: string) => toks.find((t) => t.claimed === mark)?.num?.value ?? null

  // ---- money: an amount, a budget, a price level
  const money: { tok: Tok; i: number }[] = []
  toks.forEach((t, i) => {
    if (t.num && t.num.unit === '' && toks[i + 1]?.text === 'usdc') money.push({ tok: t, i })
  })
  const nearMark = (i: number, marks: string[], reach = 2): string | null => {
    for (let d = 1; d <= reach; d++) {
      for (const dir of sov ? [1, -1] : [-1, 1]) {
        const m = toks[i + dir * d]?.mark
        if (m && marks.includes(m)) return m
      }
    }
    return null
  }
  let amount: number | null = null
  let budget: number | null = null
  let below: number | null = null
  let above: number | null = null
  for (const { tok, i } of money) {
    const near = nearMark(i, ['budget', 'below', 'above'], 2)
    if (near === 'budget') budget ??= tok.num!.value
    else if (near === 'below') below ??= tok.num!.value
    else if (near === 'above') above ??= tok.num!.value
    else amount ??= tok.num!.value
    tok.claimed = 'money'
  }
  // plain numbers next to "below", "above" or "at" are price levels ("only below 60000")
  toks.forEach((t, i) => {
    if (!t.num || t.claimed || t.num.unit !== '') return
    const near = nearMark(i, ['below', 'above', 'at', 'budget'], 2)
    if (near === 'below') below ??= t.num.value
    else if (near === 'above') above ??= t.num.value
    else if (near === 'at') below ??= t.num.value
    else if (near === 'budget') budget ??= t.num.value
    if (near) t.claimed = near
  })

  const word = (w: string) => toks.some((t) => t.text === w)
  const freqMark = toks.find((t) => t.mark && t.mark in SCHEDULE)?.mark
  const sellWord = word('sell')
  const buyWord = word('buy')
  const dip = pctOf('dip')
  const rise = pctOf('rise')
  const tp = pctOf('tp')
  const sl = pctOf('sl')
  const slip = pctOf('slip')

  // A sentence with no buy, sell or schedule in it is a question or a look-up, not a strategy: leave it to the other readers.
  if (!sellWord && !buyWord && !freqMark) return null

  // ---- the token
  const found = new Map<string, string>()
  const lowerTokens = ctx.tokens.map((t) => ({ symbol: t.symbol, sym: t.symbol.toLowerCase(), name: (t.name ?? '').toLowerCase() }))
  for (const t of toks) {
    if (t.num || t.mark || t.text === 'usdc' || t.text === ctx.quote.toLowerCase()) continue
    const hit = lowerTokens.find((x) => x.sym === t.text || (x.name.length > 2 && x.name === t.text))
    if (hit) found.set(hit.symbol, hit.symbol)
  }
  // a name of several words ("Wrapped Ether") is matched as a phrase
  const phrase = ` ${toks.map((x) => x.text).join(' ')} `.toLowerCase()
  for (const x of lowerTokens) if (x.name.includes(' ') && phrase.includes(` ${x.name} `)) found.set(x.symbol, x.symbol)
  if (found.size === 0) {
    const sample = ctx.tokens.slice(0, 5).map((t) => t.symbol).join(', ')
    return fail(`I could not tell which token you mean. Name one that I can trade here${sample ? ` (${sample}${ctx.tokens.length > 5 ? ', ...' : ''})` : ''}. Example: ${EXAMPLE}`)
  }
  if (found.size > 1) return fail(`I read more than one token (${[...found.values()].join(', ')}). A strategy trades one token. Write one strategy for each.`)
  const token = [...found.values()][0]

  // ---- action and trigger
  const assumptions: string[] = []
  const s = blankStrategy({ quote: ctx.quote, token, slippagePct: ctx.slippagePct, expiryDays: ctx.expiryDays })
  s.source = 'chat'
  let entry: Entry = { type: 'immediate' }

  if (freqMark) {
    if (sellWord) return fail('A scheduled sell is not possible on chain: only buys can repeat on a schedule. Describe a scheduled buy, or a price-triggered sell.')
    const every = SCHEDULE[freqMark]
    const dur = toks.find((t) => t.num && ['d', 'w', 'm'].includes(t.num.unit) && t.claimed !== 'exp')?.num
    if (!dur) return fail(`For how long should it keep buying? Add a duration, for example: "${amountText(amount)} ${every} for 30 days".`)
    const days = Math.round(dur.value * (dur.unit === 'w' ? 7 : dur.unit === 'm' ? 30 : 1))
    if (amount === null) return fail(`How much per buy? Add an amount in USDC, for example: "5 USDC ${every} for 30 days".`)
    entry = { type: 'schedule', every, days, priceCeiling: below }
    s.action = 'dca'
    s.sizing = { unit: 'usdc', amount, maxPerTrigger: null, maxTotalBudget: budget ?? amount * scheduleRuns(every, days), buyAmount: null }
    if (budget === null) assumptions.push(`The total budget is the whole schedule: ${trimNum(amount * scheduleRuns(every, days), 2)} USDC.`)
  } else if (sellWord && !buyWord) {
    s.action = 'sell'
    s.pair = { tokenIn: token, tokenOut: ctx.quote }
    // the share to sell: a percentage no marker used, or a token amount
    const share = toks.find((t) => t.num?.unit === '%' && !t.claimed)
    const tokAmount = toks.find((t, i) => t.num && t.num.unit === '' && !t.claimed && toks[i + 1]?.text.toLowerCase() === token.toLowerCase())
    if (share) s.sizing = { unit: 'percent', amount: share.num!.value, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }
    else if (tokAmount) s.sizing = { unit: 'token', amount: tokAmount.num!.value, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }
    else if (word('all') || word('everything')) s.sizing = { unit: 'percent', amount: 100, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }
    else return fail(`How much of your ${token} should it sell? Say a percentage of your holding, for example: "sell 50% of ${token} if it rises 15%".`)
    if (rise !== null) entry = { type: 'pct_rise', pct: rise }
    else if (dip !== null) entry = { type: 'pct_drop', pct: dip }
    else if (tp !== null && sl !== null) {
      s.exitAndRisk.takeProfitPct = tp
      s.exitAndRisk.stopLossPct = sl
    } else if (tp !== null) entry = { type: 'pct_rise', pct: tp }
    else if (sl !== null) entry = { type: 'pct_drop', pct: sl }
    else if (above !== null) entry = { type: 'price_above', price: above }
    else if (below !== null) entry = { type: 'price_below', price: below }
  } else {
    // a buy, with or without a trigger and exits
    s.action = 'buy'
    if (amount === null) return fail(`How much should it spend? Add an amount in USDC. Example: ${EXAMPLE}`)
    s.sizing = { unit: 'usdc', amount, maxPerTrigger: null, maxTotalBudget: budget ?? amount, buyAmount: null }
    if (budget === null) assumptions.push(`The total budget is the buy itself: ${trimNum(amount, 2)} USDC.`)
    if (rise !== null && dip === null) return fail('Buying after a rise (a stop-buy) is not possible on chain. You can buy on a dip or at a price below, or sell on a rise.')
    if (dip !== null) entry = { type: 'pct_drop', pct: dip }
    else if (below !== null) entry = { type: 'price_below', price: below }
    s.exitAndRisk.takeProfitPct = tp
    s.exitAndRisk.stopLossPct = sl
    if (tp === null && sl === null && entry.type === 'immediate') return null
  }
  s.entryCondition = entry
  if (slip !== null) s.exitAndRisk.maxSlippagePct = slip
  else assumptions.push(`Max slippage ${trimNum(ctx.slippagePct, 4)}% comes from your Settings.`)
  const exp = toks.find((t) => t.claimed === 'exp')?.num
  if (exp) s.exitAndRisk.expiryDays = Math.round(exp.value * (exp.unit === 'w' ? 7 : exp.unit === 'm' ? 30 : 1))
  else if (entry.type !== 'schedule' && entry.type !== 'immediate') assumptions.push(`Orders expire after ${ctx.expiryDays} days (your Settings).`)
  s.executionMode = 'immediate'
  s.name = autoName(s)
  s.summary = summarize(s)
  s.assumptions = assumptions

  // The same gate as every strategy: a combination the contract cannot do is refused here with a reason.
  s.executionMode = deriveMode(s)
  const checked = validateStrategy(s, { quote: ctx.quote, tokens: ctx.tokens.map((t) => t.symbol) })
  if (!checked.ok) return fail(`${checked.errors.slice(0, 3).map((e) => e.message).join(' ')} Example: ${EXAMPLE}`)
  return { kind: 'proposal', strategy: checked.strategy, lang, assumptions }
}

const amountText = (n: number | null) => (n === null ? '5 USDC' : `${trimNum(n, 2)} USDC`)


/** One sentence that says what the strategy does, for the card header and the Active list. */
export function summarize(s: Strategy): string {
  const t = s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn
  const e = s.entryCondition
  const x = s.exitAndRisk
  const size = s.sizing.unit === 'usdc' ? `${trimNum(s.sizing.amount, 2)} USDC` : s.sizing.unit === 'percent' ? `${trimNum(s.sizing.amount, 4)}% of your ${t}` : `${trimNum(s.sizing.amount, 8)} ${t}`
  const exits = x.takeProfitPct !== null || x.stopLossPct !== null ? ` Exits: ${[x.takeProfitPct !== null ? `take profit +${trimNum(x.takeProfitPct, 4)}%` : '', x.stopLossPct !== null ? `stop loss -${trimNum(x.stopLossPct, 4)}%` : ''].filter(Boolean).join(', ')}.` : ''
  const verb = s.action === 'buy' || s.action === 'dca' ? 'Buys' : 'Sells'
  const when =
    e.type === 'immediate' ? 'now' : e.type === 'schedule' ? `${e.every} for ${e.days} days` : e.type === 'pct_drop' ? `when ${t} falls ${trimNum(e.pct, 4)}%` : e.type === 'pct_rise' ? `when ${t} rises ${trimNum(e.pct, 4)}%` : e.type === 'price_below' ? `when ${t} is at or below ${trimNum(e.price)}` : e.type === 'price_above' ? `when ${t} is at or above ${trimNum(e.price)}` : `across ${e.orders} limit orders`
  return `${verb} ${size} of ${t} ${when}.${exits}`
}
