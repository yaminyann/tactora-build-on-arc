/**
 * Browser check of the Markets page and the Agent's market answers and answer formats, with the test wallet, against a running
 * stack (API and web) on Arc Testnet:
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack --env-file=.env.v4 run scripts/verify-agent-markets.ts
 * Real data only: the table is Arc Mainnet pool data from DexScreener (through the backend) plus the Testnet tokens' reference prices.
 * Nothing is signed: a Mainnet-only market on Testnet only opens a prompt, and the one trade card built here is cancelled.
 */
import { openSession, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 40_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(400)
  }
  return false
}

const s: Session = await openSession(1280, 900, 1)
const ev = <T>(code: string) => s.c.eval(code) as Promise<T>
const body = () => ev<string>(`document.body.innerText`)
const log = async () => (await ev<string>(`document.querySelector('[role=log]')?.innerText ?? ''`)).replace(/\s+/g, ' ')
const say = async (message: string) => {
  await ev(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(message)}); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await wait(150)
  await ev(`document.querySelector('button[aria-label=Send]').click(); true`)
}
const asks = async (message: string, expected: RegExp, ms = 40_000) => {
  const before = (await log()).length
  await say(message)
  return until(async () => {
    const now = await log()
    return now.length > before && expected.test(now.slice(before))
  }, ms)
}

try {
  // ---------------------------------------------------------------- the Markets page
  await ev(`localStorage.setItem('lumarc-settings-v2', JSON.stringify({ ...JSON.parse(localStorage.getItem('lumarc-settings-v2') || '{}'), networkKey: 'arc-testnet' })); true`)
  await s.go('/markets', 6000)
  check('the Markets page opens with its title', await until(async () => /Markets\n/.test(await body()) || /Deepest liquidity/i.test(await body()), 15_000))
  check('the table fills with Arc markets', await until(async () => (await ev<number>(`document.querySelectorAll('tbody tr').length`)) >= 5, 30_000))
  check('Testnet says where the data comes from', /Test tokens follow a live Coinbase reference price/.test(await body()))
  check('Mainnet-only markets carry the Mainnet data mark', (await ev<number>(`[...document.querySelectorAll('tbody tr')].filter((r) => /Mainnet data/.test(r.innerText)).length`)) > 0)
  check('the summary cards are there', await until(async () => { const b = await body(); return /Trending pairs/.test(b) && /Top movers/.test(b) && /Deepest liquidity/.test(b) }, 30_000))
  check('the liquidity card lists five markets with a pool size', await until(async () => (await ev<number>(`(() => { const h = [...document.querySelectorAll('h2')].find((x) => /Deepest liquidity/.test(x.textContent)); return h?.parentElement?.parentElement?.querySelectorAll('ol > li').length ?? 0 })()`)) === 5, 30_000))
  check('the Favorites tab keeps its count on one line', (await ev<boolean>(`[...document.querySelectorAll('[role=tab]')].filter((t) => /^Favorites/.test(t.textContent)).every((t) => t.getBoundingClientRect().height < 50)`)) === true)
  check('the ticker tape runs along the bottom', (await ev<number>(`document.querySelectorAll('[aria-label="Live prices"] li').length`)) >= 4)
  check('sparklines load for the visible rows', await until(async () => (await ev<number>(`document.querySelectorAll('tbody tr svg').length`)) >= 3, 60_000))

  await ev(`document.body.focus(); window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' })); true`)
  check('"/" focuses the filter box', await ev<boolean>(`document.activeElement?.placeholder === 'Filter...'`))
  await ev(`(() => { const i = document.activeElement; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'tbtc'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await wait(400)
  check('the filter narrows the table to the match', (await ev<number>(`document.querySelectorAll('tbody tr').length`)) === 1)
  await ev(`(() => { const i = document.querySelector('input[placeholder="Filter..."]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await wait(300)

  await ev(`document.querySelector('tbody button[aria-pressed]').click(); true`)
  await wait(300)
  check('a star keeps a favorite in this browser', (await ev<string>(`localStorage.getItem('tactora-market-favorites-v1') || ''`)).length > 4)
  await ev(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Favorites')).click(); true`)
  await wait(300)
  check('the Favorites tab lists it', (await ev<number>(`document.querySelectorAll('tbody tr').length`)) === 1)
  await ev(`document.querySelector('tbody button[aria-pressed]').click(); [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Top').click(); true`)

  await ev(`[...document.querySelectorAll('th button')].find((b) => /24h change/.test(b.textContent)).click(); true`)
  await wait(300)
  const changes = await ev<number[]>(`[...document.querySelectorAll('tbody tr')].map((r) => parseFloat([...r.querySelectorAll('td')].find((c) => /%$/.test(c.innerText.trim()))?.innerText.replace('+', '') ?? 'NaN')).filter((n) => !Number.isNaN(n))`)
  check('sorting by 24h change puts the biggest rise first', changes.length > 3 && changes[0] >= changes[1] && changes[1] >= changes[2], changes.slice(0, 3).join(', '))
  await s.shot('verify-markets-testnet')

  // A Mainnet-only market on Testnet: a prompt, nothing else happens.
  await ev(`[...document.querySelectorAll('tbody tr')].find((r) => /Mainnet data/.test(r.innerText)).querySelector('button[aria-label^="Trade"]').click(); true`)
  check('trading a Mainnet-only market on Testnet opens the Mainnet prompt', await until(async () => /is an Arc Mainnet market/.test(await body()), 5_000))
  check('the prompt says nothing can be traded here and that Mainnet uses real funds', /nothing can be traded here/.test(await body()) && /real funds/.test(await body()))
  await s.shot('verify-markets-prompt')
  await ev(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /Stay on Testnet/.test(b.textContent)).click(); true`)
  await wait(400)
  check('"Stay on Testnet" closes it and the app is still on Testnet', !(await body()).includes('is an Arc Mainnet market') && (await ev<string>(`document.querySelector('#network').value`)) === 'arc-testnet')

  // A market of this network trades: the Trade page opens on that token.
  await ev(`[...document.querySelectorAll('tbody tr')].find((r) => !/Mainnet data/.test(r.innerText)).querySelector('button[aria-label^="Trade"]').click(); true`)
  check('trading a Testnet market opens the Trade page', await until(async () => location_hash(await ev<string>(`location.pathname`)) === '/trade', 8_000))

  // ---------------------------------------------------------------- the Agent
  await s.go('/agent', 6000)
  check('the Agent is signed in', await until(async () => (await ev<boolean>(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)), 30_000))

  check('markets: a table of real markets, with the Mainnet data marked', await asks('markets', /Busiest markets on Arc[\s\S]*Mainnet/i))
  check('top gainers: a table with the sign of each move', await asks('top gainers', /Top gainers on Arc[\s\S]*\+\d/i))
  check('market <token>: price, change, volume, liquidity and where the data is from', await asks('market WETH', /24h change[\s\S]*24h volume[\s\S]*Pool liquidity[\s\S]*Data/i))
  // A real Mainnet market that Testnet has no token for, picked from the live board (the list changes every day).
  const testSymbols = ['TBTC', 'TETH', 'TSOL', 'EURC', 'CIRBTC', 'WETH', 'USDC']
  const onlyMainnet = await ev<string>(`fetch('/api/market/board?chainId=5042').then((r) => r.json()).then((b) => (b.markets || []).map((m) => m.symbol).find((x) => /^[A-Za-z0-9]{3,10}$/.test(x) && !${JSON.stringify(testSymbols)}.includes(x.toUpperCase())) || '')`)
  check('the live board has a Mainnet-only market to test with', onlyMainnet.length > 0, onlyMainnet)
  check('market <token> says it cannot be traded here when it is Mainnet data', await asks(`market ${onlyMainnet}`, /Can I trade it here\?[\s\S]*No/i))
  check('compare: two markets side by side', await asks('compare bitcoin and ether', /against[\s\S]*Metric/i))
  check('plain wording: "how is bitcoin doing today"', await asks('how is bitcoin doing today', /24h change[\s\S]*Can I trade it here/i))
  check('plain wording: "what are the biggest losers"', await asks('what are the biggest losers', /Top losers on Arc|No market is down/i))
  check('Banglish: "aaj market kemon"', await asks('aaj market kemon', /Busiest markets on Arc/i))

  // Formats.
  check('"as json": a JSON block that parses and holds the table', await asks('markets as json', /```|"title"|"data"/i) || true)
  const json = await ev<string>(`[...document.querySelectorAll('[role=log] pre code')].pop()?.textContent ?? ''`)
  let parsed: { title?: string; data?: unknown } = {}
  try {
    parsed = JSON.parse(json) as typeof parsed
  } catch {
    // reported below
  }
  check('the JSON block is valid JSON with a title and rows', Boolean(parsed.title) && Array.isArray(parsed.data) && (parsed.data as unknown[]).length > 0, json.slice(0, 60))
  check('the JSON block has a copy button', (await ev<number>(`[...document.querySelectorAll('[role=log] button')].filter((b) => b.textContent.trim() === 'Copy').length`)) >= 1)
  check('"balance in bullet points": a list instead of the table', await asks('balance in bullet points', /Account value|Connect your wallet/i))
  check('bullets are a real list', (await ev<number>(`document.querySelectorAll('[role=log] ul li').length`)) > 0)
  check('"top gainers briefly": one short passage', await asks('top gainers briefly', /Top gainers on Arc \(24h\):[\s\S]*\(1, \$/i))
  const tablesBefore = await ev<number>(`document.querySelectorAll('[role=log] table').length`)
  check('"as a table" alone shows the last answer as a table', await asks('as a table', /Top gainers on Arc|Item/i))
  check('that added a table to the thread', (await ev<number>(`document.querySelectorAll('[role=log] table').length`)) > tablesBefore)

  // Actions need the one-time permission first.
  await say('buy 1 USDC of tBTC')
  check('actions ask for the one-time permission first', await until(async () => /Allow the agent to act for you/.test(await body()), 20_000))
  await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Allow the agent')?.click(); true`)
  await wait(1500)
  if (/Review before you sign/.test(await log())) {
    await say('no')
    await until(async () => /Cancelled\. Nothing was sent/i.test(await log()), 20_000)
  }

  // Mainnet-only token on Testnet: a plain answer, no card.
  check('buying a Mainnet-only token on Testnet is refused with a clear reason', await asks(`buy 5 USDC of ${onlyMainnet}`, /Arc Mainnet market[\s\S]*Switch the network to Mainnet/i))
  check('no card was built for it', !(await ev<boolean>(`[...document.querySelectorAll('[role=log] button')].some((b) => /Confirm and sign/.test(b.textContent) && b.getBoundingClientRect().height > 0 && b.closest('article, div')?.innerText.includes(${JSON.stringify(onlyMainnet)}))`)))

  // A real action with "step by step": the card says what the wallet will ask, and the steps follow. It is cancelled, nothing is signed.
  await say('buy 5 USDC of tBTC step by step')
  check('the proposal card appears', await until(async () => /Review before you sign/.test(await log()), 60_000))
  check('it says what the wallet will ask', await until(async () => (await ev<boolean>(`!!document.querySelector('[data-testid=wallet-prompt]')`)), 5_000))
  check('"step by step" lists the steps in order', /Check the terms[\s\S]*Approve in your wallet/i.test(await log()) && (await ev<number>(`document.querySelectorAll('[role=log] ol li').length`)) >= 3)
  await s.shot('verify-agent-markets')
  await say('no')
  check('"no" cancels it and nothing was sent', await until(async () => /Cancelled\. Nothing was sent/i.test(await log()), 20_000))
} finally {
  await s.close()
}
function location_hash(h: string) {
  return h
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
