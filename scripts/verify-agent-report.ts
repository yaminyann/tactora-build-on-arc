/**
 * Browser check of the Agent's reports (KPI cards, interactive SVG charts, progress bars) and the scrolling right column, with the
 * test wallet against a running stack:
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-report.ts
 * The profit and loss figures are served by the page itself from a made-up trade log (the test wallet has too few trades to draw a
 * curve), so the numbers on screen can be checked against it. Fees and allocation come from the real backend and the real wallet.
 */
import harness from '../src/trading/testnet-harness.json'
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

const eth = (harness as { assets: { symbol: string; address: string }[] }).assets.find((a) => a.symbol === 'tETH')!.address.toLowerCase()
const day = (n: number) => new Date(Date.UTC(2026, 10, 20 + n)).toISOString().slice(0, 10)
// 10 days. Daily realized: +5, -2, +8, 0, -1, +6, +3, -4, +9, +2 USDC (units of 6 decimals). Total realized 26 USDC.
const realized = [5, -2, 8, 0, -1, 6, 3, -4, 9, 2]
let cum = 0
const fake = {
  tradeCount: 24,
  closedCount: 8,
  wins: 5,
  winRate: 0.625,
  unmatchedSells: 0,
  volume: String(420_500_000),
  realized: String(26_000_000),
  fees: { protocol: '210000', flat: '240000', gas: '52000', total: '502000' },
  feeUnknownRows: 0,
  gasKnownRows: 24,
  positions: [
    { base: eth, qty: '1000000000000000', cost: '3000000', realized: String(26_000_000), wins: 5, losses: 3 },
    { base: '0x00000000000000000000000000000000000b7c01', qty: '0', cost: '0', realized: String(-4_000_000), wins: 0, losses: 1 },
  ],
  daily: realized.map((r, i) => ({ day: day(i), volume: String((10 + i * 4) * 1_000_000), realized: String(r * 1_000_000), cumulative: String((cum += r) * 1_000_000), trades: 2 + (i % 3) })),
  truncated: false,
}

const s: Session = await openSession(1440, 900, 1)
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const say = async (message: string) => {
  await s.c.eval(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(message)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await wait(150)
  await s.c.eval(`document.querySelector('button[aria-label=Send]').click(); true`)
}
const count = (sel: string) => s.c.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`) as Promise<number>
const hover = async (groupLabel: string, fraction: number) =>
  (await s.c.eval(`(() => { const g = [...document.querySelectorAll('[role=group]')].filter((x) => (x.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(groupLabel)})).pop(); if (!g) return ''; const r = g.getBoundingClientRect(); g.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * ${fraction}, clientY: r.top + r.height / 2 })); return 'ok' })()`)) as string

try {
  await s.go('#/agent', 7000)
  await s.c.eval(`(() => { const real = window.fetch.bind(window); window.fetch = (u, i) => String(u).includes('/api/pnl') ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(fake))}, { status: 200, headers: { 'content-type': 'application/json' } })) : real(u, i); return true })()`)
  check('the signed-in thread is open', await until(async () => (await s.c.eval(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)) as boolean, 30_000))

  // 1. PnL: KPI cards, a curve with a hover readout, bars per token.
  await say('pnl')
  check('PnL answers with KPI cards (total, realized, win rate, volume, fees)', await until(async () => /Total PnL/.test(await text()) && /Win rate/.test(await text()) && /Net fees/.test(await text())))
  const t = await text()
  check('the numbers are the ones in the log: realized +26.00 USDC, win rate 63% (5 / 8), volume 420.50, fees 0.502', /\+26\.00 USDC/.test(t) && /63%/.test(t) && /5 \/ 8/.test(t) && /420\.50 USDC/.test(t) && /0\.5020 USDC|0\.50 USDC/.test(t))
  check('the PnL curve is a live SVG, not an image', (await count('[role=group][aria-label^="Realized PnL"] svg path')) >= 2 && (await count('[role=log] img[src^="data:"], [role=log] canvas')) === 0)
  check('there is a point for each of the 10 days', (await count('[role=group][aria-label^="Realized PnL"] svg circle')) === 10)
  await hover('Realized PnL', 0.5)
  await wait(300)
  const tip = (await s.c.eval(`[...document.querySelectorAll('[role=group][aria-label^="Realized PnL"] [role=status]')].map((x) => x.innerText).join('|')`)) as string
  check('hovering the curve shows the real value for that day', /2026-11-2\d/.test(tip) && /USDC/.test(tip), tip.replace(/\s+/g, ' '))
  await hover('Realized PnL', 0)
  await wait(200)
  const first = (await s.c.eval(`[...document.querySelectorAll('[role=group][aria-label^="Realized PnL"] [role=status]')].map((x) => x.innerText).join('|')`)) as string
  check('the first day reads +5.00 USDC (running total)', /\+5\.00 USDC/.test(first), first.replace(/\s+/g, ' '))
  check('progress bars show PnL by token, green for a gain and red for a loss', (await count('[role=progressbar]')) >= 2 && (await count('[role=log] .bg-up')) >= 1 && (await count('[role=log] .bg-down')) >= 1)

  // 2. Volume: one bar per day, hover reads the day's volume.
  await say('volume')
  check('volume answers with a bar chart', await until(async () => (await count('[role=group][aria-label^="Daily volume"] svg rect')) === 10))
  await hover('Daily volume', 0.95)
  await wait(300)
  const vt = (await s.c.eval(`[...document.querySelectorAll('[role=group][aria-label^="Daily volume"] [role=status]')].map((x) => x.innerText).join('|')`)) as string
  check('hovering a bar reads that day (the last day traded 46.00 USDC)', /46\.00 USDC/.test(vt), vt.replace(/\s+/g, ' '))

  // 3. Fees (real backend): table plus a segmented bar with a legend that reads out on hover.
  await say('fees')
  check('fees answer with the table and a fee breakdown bar', await until(async () => (await count('[role=group][aria-label^="Fee breakdown"]')) >= 1, 45_000))
  check('the fee bar lists protocol fee, flat keeper fee and gas', /Protocol fee/.test(await text()) && /Flat keeper fee/.test(await text()) && /Gas/.test(await text()))

  // 4. Allocation (real wallet): progress bars of the share of value.
  const bars = await count('[role=progressbar]')
  await say('allocation')
  check('allocation answers with progress bars of the portfolio shares', await until(async () => (await count('[role=progressbar]')) > bars, 30_000))
  check('the shares are percentages', /\d+\.\d%/.test(await text()))

  // 5. Reports are saved as data: after a reload they are drawn again.
  await s.c.eval('location.reload(); true')
  await wait(8000)
  check('after a reload the saved reports are drawn again from stored data', (await count('[role=group][aria-label^="Realized PnL"] svg path')) >= 2 && (await count('[role=group][aria-label^="Daily volume"] svg rect')) === 10)

  // 6. The right column is one card that fits the chat's height: two or three sections, nothing cut off, no scrollbar.
  const col = (await s.c.eval(`(() => { const a = document.querySelector('aside[aria-label="Permission and commands"]'); if (!a) return null; const card = a.firstElementChild; const heads = [...a.querySelectorAll('h2')].map((h) => h.textContent.trim()); const last = a.querySelector('section[aria-label=Commands]').getBoundingClientRect(); const c = card.getBoundingClientRect(); return { heads, fits: card.scrollHeight <= card.clientHeight + 1, inside: last.bottom <= c.bottom + 1, scrollbar: getComputedStyle(a).overflowY === 'auto' || getComputedStyle(a).overflowY === 'scroll' } })()`)) as { heads: string[]; fits: boolean; inside: boolean; scrollbar: boolean } | null
  check('the right column is one card with Permission and Commands (Voice lives in the chat header), fits the chat height and has no scrollbar', col !== null && col.heads.join().startsWith('Permission,Commands') && col.fits && col.inside && !col.scrollbar, JSON.stringify(col))
  await s.shot('verify-agent-report')
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
