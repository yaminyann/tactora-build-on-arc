/** Finding the listed token a word refers to. Kept apart from chat.ts so the look-up rules in lang.ts can use it too. */

export interface ChatToken {
  symbol: string
  name: string
}

const ALIASES: Record<string, string> = { bitcoin: 'btc', btc: 'btc', wbtc: 'btc', xbt: 'btc', ether: 'eth', ethereum: 'eth', eth: 'eth', weth: 'eth', solana: 'sol', sol: 'sol', euro: 'eurc', eur: 'eurc', sola: 'sol', bitcoins: 'btc', ethers: 'eth' }

/** On Arc the big coins trade in a wrapped or Circle-issued form, so "btc" means cirBTC and "eth" means WETH. */
const WRAPPED: Record<string, string[]> = { btc: ['cirbtc', 'cbbtc', 'wbtc'], eth: ['weth'], sol: ['wsol'] }

/** Finds the listed token a word refers to: by symbol, by common name (bitcoin, ether), or by a unique name match. */
export function resolveTokenWord(word: string, tokens: ChatToken[]): ChatToken | null {
  const w = word.toLowerCase()
  const exact = tokens.find((t) => t.symbol.toLowerCase() === w)
  if (exact) return exact
  const base = ALIASES[w] ?? w
  for (const symbol of [base, ...(WRAPPED[base] ?? [])]) {
    const hit = tokens.find((t) => t.symbol.toLowerCase() === symbol)
    if (hit) return hit
  }
  const named = tokens.find((t) => {
    const s = t.symbol.toLowerCase()
    return s === base || s === `t${base}` || s === `c${base}` || s.replace(/^[tc]/, '') === base
  })
  if (named) return named
  if (w.length >= 4) {
    const byName = tokens.filter((t) => t.name.toLowerCase().split(/\s+/).includes(w))
    if (byName.length === 1) return byName[0]
  }
  return null
}

