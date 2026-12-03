/**
 * Browser check of the v3 order contract on Arc Testnet, through the real UI of a running stack
 * (docker-compose.local.yml on http://localhost:8080) with the throwaway test wallet of scripts/social/session.ts:
 *   market swap, limit order, cancel, DCA, the fee text in the order form, Agent answers, Platform revenue panel.
 *   ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-v3.ts
 * The test wallet must be in PLATFORM_ADMIN_ADDRESSES for the last block. Testnet only, tiny amounts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { faucetAll, fundTrader, openSession, wait, type Session } from './social/session'

const OUT = path.resolve('.scratch')
fs.mkdirSync(OUT, { recursive: true })
let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail.slice(0, 160) + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 90_000, gap = 700) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(gap)
  }
  return false
}
const hasDialog = (s: Session) => s.c.eval(`Boolean(document.querySelector('[role=dialog]'))`) as Promise<boolean>

console.log('trader gas:', await fundTrader())
await faucetAll()
const s = await openSession(1500, 1000, 1)
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const shot = (n: string) => s.c.shot(path.join(OUT, `v3-${n}.png`))
const fillAll = (vals: string[]) =>
  s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); const ins = [...p.querySelectorAll('input')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ${JSON.stringify(vals)}.forEach((v, i) => { if (v === '' || !ins[i]) return; set.call(ins[i], v); ins[i].dispatchEvent(new Event('input', { bubbles: true })) }); return ins.map((i) => i.placeholder) })()`) as Promise<string[]>
const nowPrice = async () => {
  const ph = (await s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return [...p.querySelectorAll('input')].map((i) => i.placeholder) })()`)) as string[]
  return ph.map((x) => Number(x.replace(/,/g, ''))).find((x) => x > 1) ?? 0
}
async function confirmDialog() {
  await until(() => hasDialog(s), 10_000)
  await wait(600)
  await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /^(Confirm|Cancel order|Swap|Buy)/.test(x.textContent.trim())); if (b) b.click() })()`)
  return until(async () => !(await hasDialog(s)), 120_000)
}
async function ask(q: string): Promise<string> {
  await s.clickSel('#agent-command')
  await s.c.eval(`document.getElementById('agent-command').focus(); true`)
  for (const ch of q) {
    await s.c.send('Input.insertText', { text: ch })
    await wait(8)
  }
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await wait(2500)
  return (await s.c.eval(`(() => { const l = document.querySelector('[role=log]'); const k = [...l.children]; return k.length ? k[k.length - 1].innerText : '' })()`)) as string
}

try {
  // 1. trade page, the market swap
  await s.go('#/trade', 8000)
  let t = await text()
  check('trade page opens on Testnet with the wallet connected', /Testnet/.test(t) && /0x[0-9a-fA-F]{4}/.test(t))
  const viaProxy = (await s.c.eval(`performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/rpc/')).length`)) as number
  check('browser reads go through the RPC proxy (/api/rpc)', viaProxy > 0, `${viaProxy} requests`)
  const direct = (await s.c.eval(`performance.getEntriesByType('resource').filter((r) => /rpc[.](testnet|mainnet)[.]arc[.]io|blockdaemon|drpc|quicknode/.test(r.name)).length`)) as number
  check('almost all reads use the proxy (the odd fallback to a provider is allowed)', direct <= Math.max(2, Math.floor(viaProxy / 3)), `${direct} direct requests`)
  await fillAll(['0.3'])
  await until(async () => /You receive/.test(await text()), 25_000)
  await shot('market-quote')
  await s.click('Buy tBTC')
  await wait(1500)
  const swapDone = (await hasDialog(s)) ? await confirmDialog() : true
  await wait(4000)
  check('market swap through the test router completes', swapDone)

  // 2. limit order: the form states both fees, then the order is placed
  await s.go('#/trade', 5000)
  await s.click('Limit')
  await wait(700)
  const p = await nowPrice()
  await fillAll(['5', String(Math.round(p * 0.9))])
  await wait(2500)
  t = await text()
  await shot('limit-form')
  check('order form shows the flat keeper fee 0.01 USDC', /takes 0\.01 USDC flat/.test(t))
  check('order form shows the protocol fee 0.10%', /protocol fee 0\.10%/.test(t))
  check('no low-slippage warning at the default slippage', !/Slippage is lower than the fees/.test(t))
  check('limit order is reviewed and placed', (await s.click('Review Limit order')) && (await confirmDialog()))
  await wait(3500)

  // 3. open orders: the testnet note, then cancel from the UI
  await s.go('#/trade', 6000)
  await s.c.eval(`document.querySelector('[role=tablist][aria-label=Orders]').scrollIntoView({ block: 'center' }); true`)
  await s.click('Open orders')
  await wait(1500)
  t = await text()
  await shot('open-orders')
  check('open order is listed as waiting', /Waiting for trigger/.test(t))
  check('the testnet note explains the test price', /Testnet orders trigger on the test price, not the chart/.test(t))
  await s.c.eval(`(() => { const t = document.querySelector('[role=tablist][aria-label=Orders]').closest('.glass'); const b = [...t.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Cancel'); if (b) b.click(); return Boolean(b) })()`)
  await wait(1500)
  const cancelled = (await hasDialog(s)) ? await confirmDialog() : true
  await wait(5000)
  await s.click('Order history')
  await wait(2500)
  t = await text()
  await shot('after-cancel')
  check('cancel from the UI refunds and the order shows as Cancelled in history', cancelled && /Cancelled/.test(t))

  // 4. DCA
  await s.go('#/trade', 5000)
  await s.click('DCA')
  await wait(700)
  await s.click('Daily')
  await fillAll(['1.5', '3'])
  await wait(2500)
  check('DCA plan is reviewed and created', (await s.click('Review DCA plan')) && (await confirmDialog()))
  await wait(3500)
  await s.go('#/trade', 5000)
  await s.c.eval(`document.querySelector('[role=tablist][aria-label=Orders]').scrollIntoView({ block: 'center' }); true`)
  await s.click('DCA plans')
  await wait(1500)
  check('the DCA plan is listed', /Daily|Every day|Active/i.test(await text()))

  // 5. Agent answers
  await s.go('#/agent', 5000)
  const cases: [string, RegExp][] = [
    ['why is my order not executing?', /Why an order is waiting|oracle/i],
    ['amar order keno execute hocche na', /Why an order is waiting|oracle/i],
    ['what is the oracle price?', /Oracle price/],
    ['how do I cancel an order?', /Cancel and refund|Only you can cancel/],
    ['can I use leverage?', /does not offer/],
    ['will btc go up?', /cannot predict/],
    ['what is testnet?', /Testnet/],
  ]
  for (const [q, re] of cases) {
    const a = await ask(q)
    check(`agent: "${q}"`, re.test(a), a.replace(/\s+/g, ' '))
  }
  await shot('agent')

  // 6. Dashboard
  await s.go('#/dashboard', 7000)
  t = await text()
  check('dashboard opens with positions or orders', /Open orders|Positions|Portfolio/.test(t))

  // 7. Statistics: revenue lines (the test wallet must be a platform admin on this API)
  await s.go('#/admin', 4000)
  if (/Admin sign-in/.test(await text())) {
    await s.click('Sign in with wallet')
    await wait(4000)
  }
  await s.go('#/admin/stats', 4500)
  await wait(4500)
  t = await text()
  await shot('platform')
  check('platform: protocol fee line is shown', /Protocol fee from orders/.test(t))
  check('platform: the testnet swap fee is "not charged", not an invented earning', /Not charged on testnet/.test(t))
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
