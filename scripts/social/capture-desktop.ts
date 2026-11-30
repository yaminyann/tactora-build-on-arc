/**
 * Real desktop screenshots of the Dockerised app on Arc Testnet, taken while a test wallet connects, swaps, places
 * every order type, makes a DCA plan, cancels an order and uses the Agent. Run with bun from the repo root:
 *   ~/.bun/bin/bun run scripts/social/capture-desktop.ts
 * Needs the stack from docker-compose.local.yml on http://localhost:8080 and TESTNET_DEPLOYER_PRIVATE_KEY in .env.
 * Everything is on Arc Testnet with test tokens. Amounts are tiny because the test routers pay from their own USDC.
 */
import { faucetAll, fundTrader, openSession, OUT, wait, type Session } from './session'

const log = (...a: unknown[]) => console.log(...a)
const until = async (fn: () => Promise<boolean>, ms = 90_000, step = 700) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(step)
  }
  return false
}
const hasDialog = (s: Session) => s.c.eval(`Boolean(document.querySelector('[role=dialog]'))`) as Promise<boolean>

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn()
    log('ok   ', name)
  } catch (e) {
    log('FAIL ', name, String((e as Error).message ?? e).slice(0, 200))
  }
}

log('trader USDC (gas):', await fundTrader())
await faucetAll()

const s = await openSession(1600, 900, 2)
const fillAll = (vals: string[]) =>
  s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); const ins = [...p.querySelectorAll('input')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ${JSON.stringify(vals)}.forEach((v, i) => { if (v === '' || !ins[i]) return; set.call(ins[i], v); ins[i].dispatchEvent(new Event('input', { bubbles: true })) }); return ins.map((i) => i.placeholder) })()`) as Promise<string[]>
const nowPrice = async () => {
  const ph = (await s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return [...p.querySelectorAll('input')].map((i) => i.placeholder) })()`)) as string[]
  const n = ph.map((x) => Number(x.replace(/,/g, ''))).find((x) => x > 1)
  return n ?? 0
}
const pickToken = async (symbol: string) => {
  await s.clickSel('button[aria-haspopup=listbox]')
  await wait(500)
  await s.c.eval(`(() => { const o = [...document.querySelectorAll('[role=option]')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(symbol)})); if (o) o.click(); return Boolean(o) })()`)
  await wait(1800)
}
const side = async (sd: 'Buy' | 'Sell') => {
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('.glass button')].find((x) => x.textContent.trim() === ${JSON.stringify(sd)}); if (b) b.click() })()`)
  await wait(500)
}
const panelClip = (sel: string, pad = 16) =>
  s.c.eval(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.x - ${pad}), y: Math.max(0, r.y + scrollY - ${pad}), width: r.width + ${pad * 2}, height: r.height + ${pad * 2}, scale: 1 } })()`) as Promise<{ x: number; y: number; width: number; height: number; scale: number } | null>
const crop = async (name: string, sel: string, pad = 16) => {
  const clip = await panelClip(sel, pad)
  if (!clip) throw new Error('no element for ' + name)
  await s.c.shot(OUT + name + '.png', { clip })
}
const TRADE_PANEL = `[...document.querySelectorAll('.glass')].find((g) => g.querySelector('input'))`
/** Review, confirm in the dialog, and wait until the dialog is gone (approval and creation signed by the test wallet). */
async function placeOrder(reviewLabel: string, shotBefore: string, shotDialog?: string) {
  await s.shot(shotBefore)
  if (!(await s.click(reviewLabel))) throw new Error('no button ' + reviewLabel)
  await until(() => hasDialog(s), 8000)
  await wait(700)
  if (shotDialog) await s.shot(shotDialog)
  await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Confirm'); if (b) b.click() })()`)
  const closed = await until(async () => !(await hasDialog(s)), 120_000)
  if (!closed) throw new Error('dialog did not close')
  await wait(2500)
}

await step('trade page', async () => {
  await s.go('#/trade', 8000)
  await s.shot('d-trade')
  await crop('c-chart-card', `document.querySelector('main .glass')`)
  await crop('c-account', `[...document.querySelectorAll('.glass')].find((g) => /Account/.test(g.innerText) && g.querySelector('h3'))`)
  await s.c.eval(`(() => { const u = document.querySelector('ul[aria-label=Markets]'); window.scrollTo(0, u.getBoundingClientRect().top + scrollY - 380); return true })()`)
  await wait(1500)
  await s.shot('d-trade-markets')
  await crop('c-markets', `document.querySelector('ul[aria-label=Markets]')`, 12)
  await s.c.eval('window.scrollTo(0,0); true')
})

await step('token picker', async () => {
  await s.clickSel('button[aria-haspopup=listbox]')
  await wait(900)
  await s.shot('d-token-picker')
  await s.clickSel('button[aria-haspopup=listbox]')
  await wait(300)
})

await step('market swap', async () => {
  await fillAll(['0.3'])
  await until(async () => /You receive/.test(await s.text()), 20_000)
  await wait(500)
  await s.shot('d-market-quote')
  await crop('c-market-panel', TRADE_PANEL)
  await s.click('Buy tBTC')
  await wait(2000)
  if (await hasDialog(s)) await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /Confirm|Swap|Buy/.test(x.textContent.trim())); if (b) b.click() })()`)
  await until(async () => /(swap|swapped|confirmed|success|complete)/i.test(await s.text()) && !(await hasDialog(s)), 90_000)
  await wait(3000)
  await s.shot('d-market-done')
})

await step('limit buy tBTC', async () => {
  await s.go('#/trade', 5000)
  await s.click('Limit')
  await wait(600)
  const p = await nowPrice()
  await fillAll(['0.4', String(Math.round(p * 0.94))])
  await wait(2500)
  await crop('c-limit-form', TRADE_PANEL)
  await placeOrder('Review Limit order', 'd-limit', 'd-confirm-dialog')
  await s.shot('d-limit-placed')
})

await step('limit sell tETH', async () => {
  await s.go('#/trade', 4500)
  await pickToken('tETH')
  await s.click('Limit')
  await side('Sell')
  await wait(800)
  const p = await nowPrice()
  await fillAll([(0.45 / p).toFixed(8), String(Math.round(p * 1.12))])
  await wait(2000)
  await placeOrder('Review Limit order', 'd-limit-sell')
})

const stopOrders: [string, string, string, (p: number) => string[], string][] = [
  ['tBTC', 'Stop-loss', 'Review Stop-loss order', (p) => ['', String(Math.round(p * 0.85))], 'd-stoploss'],
  ['tSOL', 'Take-profit', 'Review Take-profit order', (p) => ['', String(Math.round(p * 1.25))], 'd-takeprofit'],
  ['tETH', 'Stop-limit', 'Review Stop-limit order', (p) => ['', String(Math.round(p * 0.9)), String(Math.round(p * 0.88))], 'd-stoplimit'],
  ['tSOL', 'Trailing stop', 'Review Trailing stop order', () => ['', '5'], 'd-trailing'],
  ['tBTC', 'OCO', 'Review OCO order', (p) => ['', String(Math.round(p * 0.85)), String(Math.round(p * 1.3))], 'd-oco'],
]
for (const [token, sub, review, vals, shotName] of stopOrders) {
  await step(`${sub} ${token}`, async () => {
    await s.go('#/trade', 4500)
    await pickToken(token)
    await s.click('Stops')
    await side('Sell')
    await s.click(sub)
    await wait(1200)
    const p = await nowPrice()
    const amount = (0.45 / (p || 1)).toFixed(token === 'tBTC' ? 8 : 6)
    const v = vals(p)
    v[0] = amount
    await fillAll(v)
    await wait(2200)
    await placeOrder(review, shotName)
  })
}

await step('dca', async () => {
  await s.go('#/trade', 4500)
  await s.click('DCA')
  await wait(800)
  await s.click('Daily')
  await fillAll(['0.15', '3'])
  await wait(2200)
  await crop('c-dca-form', TRADE_PANEL)
  await placeOrder('Review DCA plan', 'd-dca')
  await s.shot('d-dca-placed')
})

await step('order tabs', async () => {
  await s.go('#/trade', 6000)
  await s.c.eval(`(() => { const t = [...document.querySelectorAll('[role=tablist][aria-label=Orders]')][0]; t.scrollIntoView({ block: 'center' }); return true })()`)
  await wait(1500)
  await s.shot('d-orders-open')
  await crop('c-orders', `document.querySelector('[role=tablist][aria-label=Orders]').closest('.glass')`)
  await s.click('DCA plans')
  await wait(1500)
  await s.shot('d-orders-dca')
})

await step('cancel one order', async () => {
  await s.go('#/trade', 6000)
  await s.c.eval(`document.querySelector('[role=tablist][aria-label=Orders]').scrollIntoView({ block: 'center' }); true`)
  await wait(1000)
  await s.click('Open orders')
  await wait(800)
  await s.shot('d-cancel-before')
  await s.c.eval(`(() => { const t = document.querySelector('[role=tablist][aria-label=Orders]').closest('.glass'); const b = [...t.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Cancel'); if (b) b.click(); return Boolean(b) })()`)
  await wait(1500)
  if (await hasDialog(s)) await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /Confirm|Cancel order/.test(x.textContent.trim())); if (b) b.click() })()`)
  await until(async () => !(await hasDialog(s)), 60_000)
  await wait(4000)
})

await step('history tabs', async () => {
  await s.go('#/dashboard', 7000)
  await s.shot('d-dashboard')
  await s.c.eval(`document.querySelector('[role=tablist][aria-label=Orders]').scrollIntoView({ block: 'center' }); true`)
  await wait(1000)
  for (const [label, name] of [['Open orders', 'd-dash-open'], ['DCA plans', 'd-dash-dca'], ['Order history', 'd-orders-history'], ['Trades', 'd-trades'], ['Positions', 'd-positions']] as const) {
    await s.click(label)
    await wait(1800)
    await s.shot(name)
  }
})

await step('agent', async () => {
  await s.go('#/agent', 5000)
  await s.shot('d-agent-wallet')
  await s.click('Allow the agent')
  await wait(1500)
  await s.shot('d-agent-permission')
  await s.clickSel('#agent-command')
  await s.c.eval(`document.getElementById('agent-command').focus(); true`)
  for (const ch of 'stop loss 0.000004 tBTC at 70000') {
    await s.c.send('Input.insertText', { text: ch })
    await wait(25)
  }
  await s.shot('d-agent-typed')
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await until(async () => /Yes|Confirm|Run this/.test(await s.text()), 30_000)
  await wait(1500)
  await s.shot('d-agent-readback')
  await crop('c-agent-readback', `[...document.querySelectorAll('[role=log] > *')].pop()`, 12)
  log('agent buttons:', await s.c.eval(`JSON.stringify([...document.querySelectorAll('[role=log] button')].map((b) => b.textContent.trim()))`))
})

await step('agent confirm', async () => {
  const clicked = await s.c.eval(`(() => { const b = [...document.querySelectorAll('[role=log] button')].find((x) => /^(Yes|Confirm|Yes, run)/.test(x.textContent.trim())); if (b) b.click(); return Boolean(b) })()`)
  log('confirm clicked:', clicked)
  await until(async () => /(Done|placed|created|Order \d+)/i.test(await s.text()), 90_000)
  await wait(2500)
  await s.shot('d-agent-done')
  await s.clickSel('#agent-command')
  for (const ch of 'balance') {
    await s.c.send('Input.insertText', { text: ch })
    await wait(25)
  }
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await wait(3500)
  await s.shot('d-agent-balance')
})

await step('settings', async () => {
  await s.go('#/settings', 4000)
  await s.shot('d-settings-general')
  for (const [label, name] of [['Look', 'd-settings-look'], ['Trading', 'd-settings-trading'], ['Chart', 'd-settings-chart'], ['Agent', 'd-settings-agent']] as const) {
    await s.click(label)
    await wait(900)
    await s.shot(name)
  }
})

await s.close()
log('done')
