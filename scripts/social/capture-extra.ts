/**
 * Second capture pass: the shots the desktop pass could not take (stop-limit, an approved agent command), the visitor
 * connect dialog, the Testnet tools panel, privacy mode, and the whole mobile set with the same test wallet.
 *   ~/.bun/bin/bun run scripts/social/capture-extra.ts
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
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn()
    log('ok   ', name)
  } catch (e) {
    log('FAIL ', name, String((e as Error).message ?? e).slice(0, 300))
  }
}
const hasDialog = (s: Session) => s.c.eval(`Boolean(document.querySelector('[role=dialog]'))`) as Promise<boolean>
const fillAll = (s: Session, vals: string[]) =>
  s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); const ins = [...p.querySelectorAll('input')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ${JSON.stringify(vals)}.forEach((v, i) => { if (v === '' || !ins[i]) return; set.call(ins[i], v); ins[i].dispatchEvent(new Event('input', { bubbles: true })) }); return true })()`)
const panelText = (s: Session) => s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return p ? p.innerText.replace(/\\s+/g, ' ') : '' })()`) as Promise<string>
const nowPrice = async (s: Session) => {
  const ph = (await s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return [...p.querySelectorAll('input')].map((i) => i.placeholder) })()`)) as string[]
  return ph.map((x) => Number(x.replace(/,/g, ''))).find((x) => x > 1) ?? 0
}
const pickToken = async (s: Session, symbol: string) => {
  await s.clickSel('button[aria-haspopup=listbox]')
  await wait(500)
  await s.c.eval(`(() => { const o = [...document.querySelectorAll('[role=option]')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(symbol)})); if (o) o.click(); return Boolean(o) })()`)
  await wait(1800)
}
const typeKeys = async (s: Session, text: string) => {
  for (const ch of text) {
    await s.c.send('Input.insertText', { text: ch })
    await wait(22)
  }
}
const enter = async (s: Session) => {
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}
const crop = async (s: Session, name: string, sel: string, pad = 16) => {
  const clip = (await s.c.eval(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.x - ${pad}), y: Math.max(0, r.y + scrollY - ${pad}), width: r.width + ${pad * 2}, height: r.height + ${pad * 2}, scale: 1 } })()`)) as Record<string, number> | null
  if (!clip) throw new Error('no element for ' + name)
  await s.c.shot(OUT + name + '.png', { clip })
}

log('trader USDC (gas):', await fundTrader())
await faucetAll()

// ---------- visitor: connect dialog and landing ----------
await step('visitor', async () => {
  const v = await openSession(1600, 900, 2, { wallet: false })
  try {
    await v.go('#/home', 7000)
    await v.shot('d-landing')
    await v.go('#/trade', 5000)
    await v.click('Connect wallet')
    await wait(1500)
    await v.shot('d-connect')
  } finally {
    await v.close()
  }
})

// ---------- desktop, connected ----------
const s = await openSession(1600, 900, 2)
await step('stop-limit', async () => {
  await s.go('#/trade', 6000)
  await pickToken(s, 'tETH')
  await s.click('Stops')
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('.glass button')].find((x) => x.textContent.trim() === 'Sell'); if (b) b.click() })()`)
  await s.click('Stop-limit')
  await wait(1200)
  const p = await nowPrice(s)
  const amount = (0.45 / (p || 1)).toFixed(6)
  await fillAll(s, [amount, String(Math.round(p * 0.9)), String(Math.round(p * 0.88))])
  await wait(2500)
  log('panel:', (await panelText(s)).slice(0, 420))
  await s.shot('d-stoplimit')
  if (!(await s.click('Review Stop-limit order'))) throw new Error('Review button not available')
  await until(() => hasDialog(s), 8000)
  await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Confirm'); if (b) b.click() })()`)
  await until(async () => !(await hasDialog(s)), 120_000)
  await wait(2500)
})

await step('testnet tools', async () => {
  await s.go('#/trade', 5000)
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Testnet tools/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`)
  await wait(1500)
  await crop(s, 'c-testnet-tools', `[...document.querySelectorAll('.glass')].find((g) => /Testnet tools/.test(g.innerText) && /Test price/.test(g.innerText))`)
})

await step('privacy mode', async () => {
  await s.c.eval(`(() => { const cur = JSON.parse(localStorage.getItem('lumarc-settings-v2')); cur.privacy = true; localStorage.setItem('lumarc-settings-v2', JSON.stringify(cur)); location.reload(); return true })()`)
  await wait(7000)
  await s.shot('d-privacy')
  await s.c.eval(`(() => { const cur = JSON.parse(localStorage.getItem('lumarc-settings-v2')); cur.privacy = false; localStorage.setItem('lumarc-settings-v2', JSON.stringify(cur)); return true })()`)
})

await step('agent approved', async () => {
  await s.go('#/agent', 5000)
  await s.click('Allow the agent')
  await wait(1500)
  await s.c.eval(`document.getElementById('agent-command').focus(); true`)
  await typeKeys(s, 'stop loss 0.000004 tBTC at 70000')
  await enter(s)
  await until(async () => await s.click('Approve and sign'), 40_000, 1200)
  await until(async () => /(Done|placed|created|Order \d+|completed)/i.test(await s.text()), 120_000)
  await wait(3000)
  await s.shot('d-agent-done')
  await s.c.eval(`document.getElementById('agent-command').focus(); true`)
  await typeKeys(s, 'balance')
  await enter(s)
  await wait(4000)
  await s.shot('d-agent-balance')
})
await s.close()

// ---------- mobile, connected ----------
await step('mobile', async () => {
  const m = await openSession(375, 812, 3)
  try {
    await m.go('#/trade', 8000)
    await m.shot('m-trade')
    await m.click('Chart')
    await wait(2500)
    await m.shot('m-chart')
    await m.click('Order')
    await wait(800)
    await m.click('Limit')
    await wait(800)
    const p = await nowPrice(m)
    await fillAll(m, ['0.4', String(Math.round(p * 0.94))])
    await wait(2500)
    await m.shot('m-limit')
    await m.click('Orders')
    await wait(2500)
    await m.shot('m-orders')
    await m.click('Account')
    await wait(2000)
    await m.shot('m-account')
    await m.go('#/agent', 5000)
    await m.shot('m-agent')
    await m.go('#/dashboard', 7000)
    await m.shot('m-dashboard')
    await m.go('#/settings', 4000)
    await m.shot('m-settings')
    await m.go('#/trade', 5000)
    await m.c.eval(`(() => { const b = document.querySelector('button[aria-controls=mobile-menu]'); if (b) b.click(); return Boolean(b) })()`)
    await wait(1200)
    await m.shot('m-menu')
  } finally {
    await m.close()
  }
})

log('done')
