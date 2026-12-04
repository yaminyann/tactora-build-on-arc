/**
 * Browser check of the market cards under the chart on the Trade page, against a running stack:
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-market-strip.ts
 * Eight small cards that fill their row exactly (no side gaps, no scrolling, equal sizes), each one clickable: a listed token switches the
 * chart and the order form, any other market opens its reference chart and says so, with a way back. Needs no wallet and signs nothing.
 */
import { openSession, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 20_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(300)
  }
  return false
}
interface Geo { n: number; left: number[]; right: number[]; h: number[]; rows: number; ulLeft: number; ulRight: number; ulScroll: boolean; docX: boolean; pressed: number }
const geo = (s: Session) =>
  s.c.eval(`(() => {
    const ul = document.querySelector('ul[aria-label=Markets]'); const u = ul.getBoundingClientRect();
    const b = [...ul.querySelectorAll('button')].map((x) => x.getBoundingClientRect());
    return { n: b.length, left: b.map((r) => Math.round(r.left)), right: b.map((r) => Math.round(r.right)), h: b.map((r) => Math.round(r.height)), rows: new Set(b.map((r) => Math.round(r.top))).size, ulLeft: Math.round(u.left), ulRight: Math.round(u.right), ulScroll: ul.scrollWidth > ul.clientWidth + 1, docX: document.documentElement.scrollWidth <= window.innerWidth + 1, pressed: ul.querySelectorAll('[aria-pressed=true]').length };
  })()`) as Promise<Geo>
const tile = (s: Session, text: string) =>
  s.c.eval(`(() => { const b = [...document.querySelectorAll('ul[aria-label=Markets] button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)})); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true })()`)
const heading = (s: Session) => s.c.eval(`document.querySelector('main')?.innerText.slice(0, 600) ?? ''`) as Promise<string>

for (const [w, h, rows, label] of [[1440, 800, 2, 'wide desktop'], [1100, 800, 4, 'small laptop'], [800, 900, 2, 'tablet'], [390, 844, 4, 'phone']] as const) {
  const s = await openSession(w, h, w < 500 ? 2 : 1)
  try {
    await s.go('#/trade', 6000)
    if (w < 1024) await s.click('Chart')
    check(`${label}: eight market cards`, await until(async () => (await geo(s)).n === 8))
    await wait(2500)
    const g = await geo(s)
    check(`${label}: the cards fill the row exactly, no gap at either side`, g.left[0] === g.ulLeft && Math.max(...g.right) === g.ulRight, JSON.stringify({ first: g.left[0], ulLeft: g.ulLeft, lastRight: Math.max(...g.right), ulRight: g.ulRight }))
    check(`${label}: the cards are small and all the same height`, new Set(g.h).size === 1 && g.h[0] <= 64, `${g.h[0]} px`)
    check(`${label}: ${rows} rows and nothing scrolls sideways`, g.rows === rows && !g.ulScroll && g.docX, `rows ${g.rows}`)
    check(`${label}: one card is marked as the current market`, g.pressed === 1)

    // a listed token switches the chart and the form
    const before = await heading(s)
    await tile(s, 'tETH')
    check(`${label}: clicking a listed token makes it the current market`, await until(async () => /tETH/.test(await heading(s)) && (await geo(s)).pressed === 1))
    check(`${label}: the chart header follows (not a reference-only view)`, !/reference only/.test(await heading(s)) && (await heading(s)) !== before)

    // any other market shows its reference chart, says so, and offers the way back
    await tile(s, 'DOGE')
    check(`${label}: clicking a market that is not listed opens its reference chart and says so`, await until(async () => /DOGE/.test(await heading(s)) && /reference only/.test(await heading(s))))
    check(`${label}: that card is the marked one`, (await geo(s)).pressed === 1)
    await s.shot(`verify-market-strip-${label.replace(' ', '-')}`)
    check(`${label}: a Back button returns to the token that was selected`, (await s.c.eval(`(() => { const b = [...document.querySelectorAll('main button')].find((x) => /^Back to/.test(x.textContent.trim())); if (!b) return false; b.click(); return true })()`)) === true && (await until(async () => /tETH/.test(await heading(s)) && !/reference only/.test(await heading(s)))))
  } finally {
    await s.close()
  }
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
