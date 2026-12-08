import { describe, expect, test } from 'bun:test'
import { NETWORKS } from '../src/trading/networks'
import { applyFormat, executionSteps, extractFormat, pipeTable, walletPrompt, type FormattableAnswer } from '../src/trading/agent/formats'
import { findMarket } from '../src/trading/agent/marketData'
import { compareAnswer, marketAnswer, marketsAnswer } from '../src/trading/agent/marketAnswers'
import { readLookup } from '../src/trading/agent/lang'
import { readMarketLookup } from '../src/trading/agent/marketIntent'
import { isReadOnly, parseCommand, type Intent } from '../src/trading/agent/parser'
import { afterFor } from '../src/trading/agent/chips'
import { buildRows, tradeRoute, type MarketRow } from '../src/trading/markets'

const testnet = NETWORKS['arc-testnet']
const mainnet = NETWORKS.arc

const row = (o: Partial<MarketRow> & { symbol: string }): MarketRow => ({
  key: `arc-mainnet:${o.symbol}`,
  name: o.symbol,
  logoURI: null,
  address: `0x${[...o.symbol].map((c) => c.charCodeAt(0).toString(16)).join('').padEnd(40, '0').slice(0, 40)}`,
  source: 'arc-mainnet',
  price: 1,
  change24hPct: 0,
  volume24hUsd: 1000,
  liquidityUsd: 5000,
  high24h: null,
  low24h: null,
  ...o,
})

const mainnetRows = [
  row({ symbol: 'cirBTC', name: 'Circle Wrapped Bitcoin', price: 47000, change24hPct: 2.5, volume24hUsd: 27_000_000, liquidityUsd: 10_000_000 }),
  row({ symbol: 'WETH', name: 'Wrapped Ether', price: 1450, change24hPct: 0.9, volume24hUsd: 950_000, liquidityUsd: 180_000 }),
  row({ symbol: 'PANCHU', name: 'Pacharan', price: 0.00001686, change24hPct: 9.1, volume24hUsd: 12_000, liquidityUsd: 40_000 }),
  row({ symbol: 'ARGUS', name: 'Argus', price: 0.002849, change24hPct: -6.9, volume24hUsd: 13_000, liquidityUsd: 252_000 }),
]
const testRows: MarketRow[] = [
  row({ symbol: 'tBTC', name: 'Test Bitcoin', source: 'arc-testnet', key: 'arc-testnet:tbtc', price: 47100, change24hPct: 2.6, volume24hUsd: null, liquidityUsd: null, high24h: 48000, low24h: 45000 }),
  row({ symbol: 'tETH', name: 'Test Ether', source: 'arc-testnet', key: 'arc-testnet:teth', price: 1451, change24hPct: 1.1, volume24hUsd: null, liquidityUsd: null, high24h: 1500, low24h: 1400 }),
]

const ok = (t: string): Intent => {
  const r = parseCommand(t)
  if (!r.ok) throw new Error(`"${t}" failed: ${r.error}`)
  return r.intent
}

describe('market commands in the strict grammar', () => {
  test('markets lists, with an optional view', () => {
    expect(ok('markets')).toEqual({ kind: 'markets', view: 'top' })
    expect(ok('market')).toEqual({ kind: 'markets', view: 'top' })
    expect(ok('top gainers')).toEqual({ kind: 'markets', view: 'gainers' })
    expect(ok('top losers')).toEqual({ kind: 'markets', view: 'losers' })
    expect(ok('markets volume')).toEqual({ kind: 'markets', view: 'volume' })
    expect(ok('markets new')).toEqual({ kind: 'markets', view: 'new' })
  })
  test('market <token> and compare', () => {
    expect(ok('market WETH')).toEqual({ kind: 'market', token: 'weth' })
    expect(ok('compare cirBTC WETH')).toEqual({ kind: 'compare', a: 'cirbtc', b: 'weth' })
    expect(ok('compare cirBTC and WETH')).toEqual({ kind: 'compare', a: 'cirbtc', b: 'weth' })
    expect(ok('btc vs eth')).toEqual({ kind: 'compare', a: 'btc', b: 'eth' })
    expect(parseCommand('compare btc').ok).toBe(false)
  })
  test('they only read: nothing to confirm or sign', () => {
    for (const c of ['markets', 'market weth', 'compare btc eth']) expect(isReadOnly(ok(c))).toBe(true)
  })
  test('the old token list words still list tokens', () => {
    expect(ok('tokens')).toEqual({ kind: 'tokens' })
    expect(ok('coins')).toEqual({ kind: 'tokens' })
  })
  test('a trade is not mistaken for a market question', () => {
    expect(ok('buy 10 USDC of weth').kind).toBe('swap')
    expect(ok('estimate buy 100 USDC of weth').kind).toBe('estimate')
  })
  test('follow-up buttons exist for the new answers', () => {
    expect(afterFor({ kind: 'markets', view: 'top' })).toBe('markets')
    expect(afterFor({ kind: 'market', token: 'weth' })).toBe('market')
    expect(afterFor({ kind: 'compare', a: 'a', b: 'b' })).toBe('compare')
  })
})

describe('plain wording about markets', () => {
  const toks = [...testRows, ...mainnetRows].map((r) => ({ symbol: r.symbol, name: r.name }))
  const read = (t: string) => readMarketLookup(t, toks)
  test('lists', () => {
    expect(read('what are the top gainers today?')).toEqual({ kind: 'markets', view: 'gainers' })
    expect(read('show me the biggest losers')).toEqual({ kind: 'markets', view: 'losers' })
    expect(read('which coin has the highest volume')).toEqual({ kind: 'markets', view: 'volume' })
    expect(read('any new tokens?')).toEqual({ kind: 'markets', view: 'new' })
  })
  test('market overview', () => {
    expect(read("what's moving today")).toEqual({ kind: 'markets', view: 'top' })
    expect(read('how is the market')).toEqual({ kind: 'markets', view: 'top' })
  })
  test('one market', () => {
    expect(read('how is bitcoin doing today')).toEqual({ kind: 'market', token: 'tBTC' })
    expect(read('is WETH up or down')).toEqual({ kind: 'market', token: 'WETH' })
  })
  test('two markets', () => {
    expect(read('compare bitcoin and ether')).toEqual({ kind: 'compare', a: 'tBTC', b: 'tETH' })
    expect(read('bitcoin vs ether')).toEqual({ kind: 'compare', a: 'tBTC', b: 'tETH' })
    expect(read('which is better, WETH or cirBTC?')).toEqual({ kind: 'compare', a: 'WETH', b: 'cirBTC' })
  })
  test('Banglish and Hinglish', () => {
    expect(read('aaj market kemon')).toEqual({ kind: 'markets', view: 'top' })
    expect(read('bitcoin kemon ache')).toEqual({ kind: 'market', token: 'tBTC' })
  })
  test('actions and personal questions step aside', () => {
    expect(read('buy bitcoin today')).toBeNull()
    expect(read('sell my eth')).toBeNull()
    expect(read('how is my bitcoin doing')).toBeNull()
    expect(read('my top gainers')).toBeNull()
  })
  test('a plain price question is left to the price look-up', () => {
    expect(read('price of bitcoin')).toBeNull()
  })
})

describe('answer formats', () => {
  test('the wording is found and taken out', () => {
    expect(extractFormat('show my orders as a table')).toEqual({ text: 'show my orders', format: 'table', reformatLast: false })
    expect(extractFormat('balance in json')).toMatchObject({ text: 'balance', format: 'json' })
    expect(extractFormat('markets in bullet points')).toMatchObject({ text: 'markets', format: 'bullets' })
    expect(extractFormat('top gainers, briefly')).toMatchObject({ text: 'top gainers', format: 'summary' })
    expect(extractFormat('buy 10 USDC of weth step by step')).toMatchObject({ text: 'buy 10 USDC of weth', format: 'steps' })
    expect(extractFormat('markets table e dekhao')).toMatchObject({ format: 'table' })
  })
  test('no wording, no change', () => {
    expect(extractFormat('balance')).toEqual({ text: 'balance', format: null, reformatLast: false })
    expect(extractFormat('list tokens')).toMatchObject({ format: null })
    expect(extractFormat('stop loss 0.001 tBTC at 80000')).toMatchObject({ format: null })
  })
  test('a message that is only a format reformats the last answer', () => {
    expect(extractFormat('as json')).toMatchObject({ text: '', format: 'json', reformatLast: true })
    expect(extractFormat('show that as a table')).toMatchObject({ reformatLast: true, format: 'table' })
    expect(extractFormat('make it short please')).toMatchObject({ reformatLast: true, format: 'summary' })
  })
  test('the leftover text still parses as the command', () => {
    const e = extractFormat('show my orders as a table')
    expect(readLookup(e.text, [])).toEqual({ kind: 'orders' })
    expect(parseCommand(extractFormat('markets as json').text).ok).toBe(true)
  })

  const lines: [string, string][] = [['Account value', '120.50 USDC'], ['Available', '100.00 USDC'], ['In orders', '20.50 USDC']]
  const answer: FormattableAnswer = { lines, text: 'Your balance' }
  test('table', () => {
    const t = applyFormat(answer, 'table')
    expect(t.lines).toEqual([])
    expect(t.table?.head).toEqual(['Item', 'Value'])
    expect(t.table?.rows).toEqual(lines)
  })
  test('bullets', () => {
    const b = applyFormat(answer, 'bullets')
    expect(b.text).toContain('- **Available:** 100.00 USDC')
    expect(b.lines).toEqual([])
  })
  test('steps', () => {
    expect(applyFormat(answer, 'steps').text).toContain('2. Available: 100.00 USDC')
  })
  test('summary is one short passage', () => {
    const s = applyFormat(answer, 'summary')
    expect(s.text).toBe('Your balance. Account value: 120.50 USDC; Available: 100.00 USDC; In orders: 20.50 USDC.')
  })
  test('json is valid and holds only the answer data', () => {
    const j = applyFormat(answer, 'json')
    const body = /```json\n([\s\S]*)\n```/.exec(j.text ?? '')?.[1]
    expect(body).toBeDefined()
    expect(JSON.parse(body as string)).toEqual({ title: 'Your balance', data: { 'Account value': '120.50 USDC', Available: '100.00 USDC', 'In orders': '20.50 USDC' } })
  })
  test('a table keeps its own columns in json and bullets', () => {
    const tbl: FormattableAnswer = { lines: [], text: 'Markets', table: { head: ['#', 'Pair', 'Price'], rows: [['1', 'WETH', '$1,450'], ['2', 'cirBTC', '$47,000']], page: 1, pages: 1, total: 2, kind: 'data' } }
    const j = applyFormat(tbl, 'json')
    expect(JSON.parse(/```json\n([\s\S]*)\n```/.exec(j.text ?? '')?.[1] as string).data[1]).toEqual({ '#': '2', Pair: 'cirBTC', Price: '$47,000' })
    expect(applyFormat(tbl, 'bullets').text).toContain('- **WETH:** Price $1,450')
  })
  test('an answer with no data is returned unchanged, and so is no format', () => {
    const sentence: FormattableAnswer = { lines: [], text: 'No open orders.' }
    expect(applyFormat(sentence, 'json')).toBe(sentence)
    expect(applyFormat(answer, null)).toBe(answer)
  })
  test('pipe tables are safe to draw', () => {
    expect(pipeTable(['A', 'B'], [['x|y', '2']])).toBe('| A | B |\n| --- | --- |\n| x/y | 2 |')
  })
})

describe('what the wallet will ask', () => {
  const gasless = { title: 'Limit buy', lines: [['Network fee', 'Paid by Tactora (gasless: you sign, nothing is sent from your wallet)'] as [string, string]] }
  const normal = { title: 'Limit buy', lines: [['Spend', '10 USDC'] as [string, string]], warnings: ['The price is above the oracle.'] }
  test('a gasless plan says one signature, a normal one says transactions', () => {
    expect(walletPrompt(gasless).headline).toBe('One gasless signature')
    expect(walletPrompt(normal).headline).toBe('A normal wallet transaction')
  })
  test('the steps include the warnings only when there are some', () => {
    expect(executionSteps(gasless).length).toBe(4)
    expect(executionSteps(normal).length).toBe(5)
    expect(executionSteps(normal)[1]).toContain('price is above')
  })
})

describe('market answers are written from the rows', () => {
  const rows = buildRows(testnet, mainnetRows, testRows)
  test('on Testnet the test tokens come first and Mainnet markets are marked', () => {
    const a = marketsAnswer(rows, 'top', testnet)
    expect(a.table?.rows[0][1]).toBe('tBTC')
    expect(a.table?.rows.some((r) => r[6] === 'Mainnet')).toBe(true)
    expect(a.note).toContain('cannot be traded here')
    // A Mainnet market with the same symbol as a test token is not repeated.
    expect(buildRows(testnet, [row({ symbol: 'tBTC' })], testRows).filter((r) => r.symbol === 'tBTC').length).toBe(1)
  })
  test('on Mainnet there is no mainnet warning', () => {
    const a = marketsAnswer(mainnetRows, 'top', mainnet)
    expect(a.table?.rows[0][1]).toBe('cirBTC')
    expect(a.note).not.toContain('cannot be traded')
  })
  test('gainers and losers only hold the right side', () => {
    expect(marketsAnswer(mainnetRows, 'gainers', mainnet).table?.rows.map((r) => r[1])).toEqual(['PANCHU', 'cirBTC', 'WETH'])
    expect(marketsAnswer(mainnetRows, 'losers', mainnet).table?.rows.map((r) => r[1])).toEqual(['ARGUS'])
  })
  test('an empty side says so, with no invented rows', () => {
    const a = marketsAnswer([row({ symbol: 'X', change24hPct: 1 })], 'losers', mainnet)
    expect(a.table).toBeUndefined()
    expect(a.text).toContain('No market is down')
  })
  test('one market names its source and whether it can be traded here', () => {
    const a = marketAnswer(mainnetRows[2], { high: 0.00002, low: 0.00001 }, testnet)
    const get = (k: string) => a.lines.find(([x]) => x === k)?.[1]
    expect(get('Data')).toContain('Arc Mainnet pool')
    expect(get('Can I trade it here?')).toContain('No')
    expect(a.note).toContain('real Arc Mainnet numbers')
    expect(marketAnswer(testRows[0], { high: 48000, low: 45000 }, testnet).lines.find(([x]) => x === 'Can I trade it here?')?.[1]).toContain('Yes')
  })
  test('an unknown figure is a dash, never a guess', () => {
    const a = marketAnswer(row({ symbol: 'Z', volume24hUsd: null, liquidityUsd: null }), { high: null, low: null }, mainnet)
    expect(a.lines.find(([k]) => k === '24h high')?.[1]).toBe('-')
    expect(a.lines.find(([k]) => k === '24h volume')?.[1]).toBe('-')
  })
  test('compare puts two markets side by side and states only what the numbers show', () => {
    const a = compareAnswer(mainnetRows[0], mainnetRows[1], { high: null, low: null }, { high: null, low: null }, mainnet)
    expect(a.table?.head).toEqual(['Metric', 'cirBTC', 'WETH'])
    expect(a.note).toContain('cirBTC did better over 24 hours')
    expect(a.note).toContain('cirBTC has the deeper pool')
    expect(a.note).toContain('not advice')
  })
  test('a trade on a Mainnet-only market while on Testnet opens the prompt, never a silent trade', () => {
    expect(tradeRoute(mainnetRows[2], testnet).kind).toBe('mainnet-prompt')
    expect(tradeRoute(testRows[0], testnet).kind).toBe('trade')
    expect(tradeRoute(mainnetRows[2], mainnet).kind).toBe('trade')
  })
  test('markets are found by symbol, by common name and by address', () => {
    expect(findMarket(rows, 'weth', testnet)?.symbol).toBe('WETH')
    expect(findMarket(rows, 'bitcoin', testnet)?.symbol).toBe('tBTC') // this network's own market first
    expect(findMarket(rows, 'bitcoin', mainnet)?.symbol).toBe('cirBTC')
    expect(findMarket(rows, mainnetRows[2].address, testnet)?.symbol).toBe('PANCHU')
    expect(findMarket(rows, 'nothing', testnet)).toBeNull()
  })
})
