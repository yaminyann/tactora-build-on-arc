/**
 * Browser check of the market cards under the chart on the Trade page, against a running stack:
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-market-strip.ts
 * Testnet: the test tokens, nothing else. Mainnet: exactly the tokens that have a pool on Arc (the backend's /market/top, live from
 * DexScreener), busiest first, with a line from the pool's candles. Either way the cards fill their row with no gap, never scroll, are
 * the same height, and are clickable: a card makes its token the current market. Needs no wallet and signs nothing.
 */
import { openSession, wait, type Session } from './social/session'

const SITE = process.env.SITE ?? 'http://localhost:5173'
let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 25_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(300)
  }
  return false
}
interface Geo { n: number; symbols: string[]; left: number[]; right: number[]; top: number[]; h: number[]; ulLeft: number; ulRight: number; ulScroll: boolean; docX: boolean; pressed: number; lines: number }
const geo = (s: Session) =>
  s.c.eval(`(() => {
    const ul = document.querySelector('ul[aria-label=Markets]'); if (!ul) return null; const u = ul.getBoundingClientRect();
    const b = [...ul.querySelectorAll('button')]; const r = b.map((x) => x.getBoundingClientRect());
    return { n: b.length, symbols: b.map((x) => x.querySelector('.truncate')?.textContent?.trim() ?? ''), left: r.map((x) => Math.round(x.left)), right: r.map((x) => Math.round(x.right)), top: r.map((x) => Math.round(x.top)), h: r.map((x) => Math.round(x.height)), ulLeft: Math.round(u.left), ulRight: Math.round(u.right), ulScroll: ul.scrollWidth > ul.clientWidth + 1, docX: document.documentElement.scrollWidth <= window.innerWidth + 1, pressed: ul.querySelectorAll('[aria-pressed=true]').length, lines: ul.querySelectorAll('svg path').length };
  })()`) as Promise<Geo | null>
const tile = (s: Session, text: string) =>
  s.c.eval(`(() => { const b = [...document.querySelectorAll('ul[aria-label=Markets] button')].find((x) => x.querySelector('.truncate')?.textContent?.trim() === ${JSON.stringify(text)}); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true })()`)
const heading = (s: Session) => s.c.eval(`document.querySelector('main')?.innerText.slice(0, 700) ?? ''`) as Promise<string>
const toMainnet = (s: Session) =>
  s.c.eval(`(() => { const sel = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'arc')); if (!sel) return false; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, 'arc'); sel.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)

// What the backend says has a pool on Arc, so the screen can be compared with it.
const top = (await (await fetch(`${SITE}/api/market/top?chainId=5042`)).json()) as { markets?: { symbol: string; priceUsd: number; volume24hUsd: number; liquidityUsd: number }[] }
const expected = (top.markets ?? []).map((m) => m.symbol)
console.log('pools on Arc mainnet:', expected.join(', ') || 'none')
check('the backend lists markets that have a pool, busiest first, with real liquidity and no stablecoin', expected.length > 0 && !expected.some((x) => /^(USDC|EURC|USDT)$/.test(x)) && (top.markets ?? []).every((m, i, a) => m.liquidityUsd >= 1000 && (i === 0 || a[i - 1].volume24hUsd >= m.volume24hUsd)))

for (const [w, h, label] of [[1440, 800, 'wide desktop'], [1100, 800, 'small laptop'], [800, 900, 'tablet'], [390, 844, 'phone']] as const) {
  for (const net of ['testnet', 'mainnet'] as const) {
    const tag = `${label}, ${net}`
    const s = await openSession(w, h, w < 500 ? 2 : 1)
    try {
      await s.go('#/trade', 5000)
      if (net === 'mainnet') {
        check(`${tag}: switched to Arc mainnet`, (await toMainnet(s)) === true)
        await wait(1500)
      }
      if (w < 1024) await s.click('Chart')
      check(`${tag}: the cards appear`, await until(async () => ((await geo(s))?.n ?? 0) > 0, 30_000))
      await wait(net === 'mainnet' ? 4000 : 2500)
      const g = (await geo(s))!
      if (net === 'testnet') check(`${tag}: only the test tokens, no filler markets`, g.symbols.join() === 'tBTC,tETH,tSOL', g.symbols.join())
      else check(`${tag}: exactly the tokens that have a pool on Arc, in the backend's order`, g.symbols.join() === expected.join(), `${g.symbols.join()} vs ${expected.join()}`)
      const rowRights = new Map<number, number>()
      g.top.forEach((t, i) => rowRights.set(t, Math.max(rowRights.get(t) ?? 0, g.right[i])))
      check(`${tag}: every row reaches the right edge and starts at the left edge, no gap`, g.left.every((l, i) => (g.top.indexOf(g.top[i]) === i ? l === g.ulLeft : true)) && [...rowRights.values()].every((r) => r === g.ulRight), JSON.stringify([...rowRights.values()]))
      check(`${tag}: small cards of one height, nothing scrolls`, new Set(g.h).size === 1 && g.h[0] <= 64 && !g.ulScroll && g.docX, `${g.h[0]} px`)
      check(`${tag}: at most one card is marked as the current market`, g.pressed <= 1)
      if (net === 'mainnet' && w >= 1024) check(`${tag}: a line from the pool's candles is drawn on the cards`, await until(async () => ((await geo(s))?.lines ?? 0) >= Math.min(3, g.n), 30_000), `${(await geo(s))?.lines} lines`)
      // clicking a card makes its token the current market
      const pick = g.symbols[g.symbols.length - 1]
      await tile(s, pick)
      check(`${tag}: clicking ${pick} makes it the current market`, await until(async () => (await heading(s)).includes(pick) && (await geo(s))?.pressed === 1))
      if (w === 1440) await s.shot(`verify-market-strip-${net}`)
    } finally {
      await s.close()
    }
  }
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
