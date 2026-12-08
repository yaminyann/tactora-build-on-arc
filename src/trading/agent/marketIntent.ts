/**
 * Plain wording about markets, read into the read-only commands `markets`, `market` and `compare` (English, Banglish, Hindi, Hinglish).
 * Free and on the device: fixed word lists, no model. It only ever returns a look-up. An action word anywhere in the message
 * ("buy", "sell", "dca" ...) makes it step aside, so a trade is always read by the strict grammar and confirmed in the wallet.
 *
 * `tokens` are the markets' symbols and names (this network's and the Arc pools'), so "bitcoin vs ether" finds cirBTC and WETH.
 */
import type { Intent } from './parser'
import { normalizeForRules } from './lang'
import { resolveTokenWord, type ChatToken } from './chat'

const ACTION = /\b(buy|sell|swap|limit|stop|stoploss|dca|oco|trailing|cancel|pause|resume|bridge|deposit|withdraw|send)\b/

const GAINERS = /\b(gainers?|winners?|top performers?|best performers?|best performing|biggest (?:gains?|risers?|movers?|winners?)|pumping|most up|rising fastest|going up|zyada badh|beshi ber|bere geche|bere gese|sabse (?:zyada )?(?:badha|upar)|upar gaya)\b/
const LOSERS = /\b(losers?|worst performers?|worst performing|biggest (?:losses|fallers?|droppers?|losers?)|dumping|most down|falling fastest|crashing|going down|beshi kome|kome geche|kome gese|sabse (?:zyada )?(?:gira|neeche)|gir gaya)\b/
const BUSIEST = /\b(most traded|highest volume|volume leaders?|busiest|most active|top volume|biggest volume|most liquid|deepest pools?|beshi trade|zyada trade)\b/
const NEWEST = /\b(new (?:tokens|coins|pools|listings|markets)|newly listed|latest (?:tokens|coins|listings)|recently (?:added|listed)|notun (?:token|coin))\b/
const OVERVIEW = /\b(market overview|markets overview|market summary|market snapshot|market today|markets today|how(?:'s| is| are) the (?:market|markets)|what(?:'s| is) (?:moving|happening|trending)|trending|top markets|top coins|top tokens|show (?:me )?(?:the )?markets|market (?:kemon|kaisa|obostha|haal)|bazar (?:kemon|kaisa)|bajar (?:kemon|kaisa)|aaj market|ajker market)\b/
const COMPARE = /\b(compare|comparison|versus|vs|difference between|tulona|tulna|muqabla|and which is better)\b/
const WHICH = /\b(better|best|stronger|safer|which|konta|kon ta|kaun sa|kaunsa|bhalo)\b/
const ASKING = /\b(how(?:'s| is| are| was)?|doing|today|trend|performance|24h|24 hours|stats|market data|liquidity|volume of|up or down|kemon|ki obostha|obostha|kaisa|kaisi|haal|chal raha|aaj|ajke|ajker|what about|tell me about)\b/
const PERSONAL = /\b(my|mine|amar|amader|mera|meri|mere|balance|holding|holdings|order|orders|profit|pnl|fees?)\b/

const clean = (raw: string) => ` ${normalizeForRules(raw).toLowerCase().replace(/[?!.,;:()]/g, ' ').replace(/\s+/g, ' ')} `

const COMMON: Record<string, string> = { bitcoin: 'btc', btc: 'btc', ether: 'eth', ethereum: 'eth', eth: 'eth', solana: 'sol', sol: 'sol' }

/** A word's market: the chat's own matching, then a wrapped or Circle-issued form (cirBTC for bitcoin, WETH for ether). */
function resolve(word: string, tokens: ChatToken[]): ChatToken | null {
  const direct = resolveTokenWord(word, tokens)
  if (direct) return direct
  const base = COMMON[word]
  return base ? (tokens.find((t) => t.symbol.toLowerCase().replace(/^(cir|w|t|c)/, '') === base) ?? null) : null
}

/** The distinct markets a message names, in the order they appear. */
function mentioned(t: string, tokens: ChatToken[]): ChatToken[] {
  const out: ChatToken[] = []
  for (const w of t.trim().split(' ')) {
    if (!w || w.length < 2 || /^\d/.test(w)) continue
    const hit = resolve(w, tokens)
    if (hit && !out.some((o) => o.symbol === hit.symbol)) out.push(hit)
  }
  return out
}

export function readMarketLookup(raw: string, tokens: ChatToken[]): Intent | null {
  const t = clean(raw)
  if (t.length > 200 || ACTION.test(t)) return null

  const names = mentioned(t, tokens)

  if (COMPARE.test(t) && names.length >= 2) return { kind: 'compare', a: names[0].symbol, b: names[1].symbol }
  if (names.length === 2 && WHICH.test(t) && /\b(or|and|ar|aur|na|ba|ya)\b/.test(t) && !PERSONAL.test(t)) return { kind: 'compare', a: names[0].symbol, b: names[1].symbol }

  // Lists. These words are about the market, so a personal word ("my") sends it elsewhere.
  if (!PERSONAL.test(t)) {
    if (GAINERS.test(t)) return { kind: 'markets', view: 'gainers' }
    if (LOSERS.test(t)) return { kind: 'markets', view: 'losers' }
    if (BUSIEST.test(t)) return { kind: 'markets', view: 'volume' }
    if (NEWEST.test(t)) return { kind: 'markets', view: 'new' }
    if (OVERVIEW.test(t) && names.length === 0) return { kind: 'markets', view: 'top' }
  }

  // One market: "how is btc doing", "sol today", "eth kemon ache". A plain "price" question is left to the price look-up.
  if (names.length === 1 && ASKING.test(t) && !PERSONAL.test(t) && !/\bprice\b|\bdam\b|\bdaam\b|\bkimat\b|\bbhav\b/.test(t)) return { kind: 'market', token: names[0].symbol }
  return null
}
