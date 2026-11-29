/**
 * Third capture pass. The first two passes showed an "Account value" that is only the test oracle price of free test
 * tokens (over 127,000 USDC), which would mislead in marketing. This pass retakes every shot that can show it, with
 * that one figure blurred (like the app's own privacy mode), and refreshes the agent shots with privacy off.
 * It places one more small swap and one more agent stop-loss (for the "done" screens); everything else is read-only.
 *   ~/.bun/bin/bun run scripts/social/capture-retake.ts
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

/** Blurs the big Account value figure (the account panel and the dashboard card). Nothing else is touched. */
const MASK = `(() => { for (const el of document.querySelectorAll('.sensitive')) { const next = el.nextElementSibling, prev = el.previousElementSibling; if ((next && /Account value/.test(next.innerText || '')) || (prev && /Account value/.test(prev.innerText || ''))) el.style.filter = 'blur(10px)' } return true })()`

async function main() {
  log('trader USDC (gas):', await fundTrader())
  await faucetAll()

  const s = await openSession(1600, 900, 2)
  const snap = async (name: string) => {
    await s.c.eval(MASK)
    await s.shot(name)
  }
  const fillAll = (vals: string[]) =>
    s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); const ins = [...p.querySelectorAll('input')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ${JSON.stringify(vals)}.forEach((v, i) => { if (v === '' || !ins[i]) return; set.call(ins[i], v); ins[i].dispatchEvent(new Event('input', { bubbles: true })) }); return true })()`)
  const nowPrice = async () => {
    const ph = (await s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return [...p.querySelectorAll('input')].map((i) => i.placeholder) })()`)) as string[]
    return ph.map((x) => Number(x.replace(/,/g, ''))).find((x) => x > 1) ?? 0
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
  const crop = async (name: string, sel: string, pad = 16) => {
    await s.c.eval(MASK)
    const clip = (await s.c.eval(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.x - ${pad}), y: Math.max(0, r.y + scrollY - ${pad}), width: r.width + ${pad * 2}, height: r.height + ${pad * 2}, scale: 1 } })()`)) as Record<string, number> | null
    if (!clip) throw new Error('no element for ' + name)
    await s.c.shot(OUT + name + '.png', { clip })
  }
  const TRADE_PANEL = `[...document.querySelectorAll('.glass')].find((g) => g.querySelector('input'))`
  const ORDERS_CARD = `document.querySelector('[role=tablist][aria-label=Orders]').closest('.glass')`
  const typeKeys = async (text: string) => {
    for (const ch of text) {
      await s.c.send('Input.insertText', { text: ch })
      await wait(22)
    }
  }
  const enter = async () => {
    await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }

  await step('trade page', async () => {
    await s.go('#/trade', 8000)
    await snap('d-trade')
    await crop('c-chart-card', `document.querySelector('main .glass')`)
    await s.c.eval(`(() => { const u = document.querySelector('ul[aria-label=Markets]'); window.scrollTo(0, u.getBoundingClientRect().top + scrollY - 380); return true })()`)
    await wait(1500)
    await snap('d-trade-markets')
    await crop('c-markets', `document.querySelector('ul[aria-label=Markets]')`, 12)
    await s.c.eval('window.scrollTo(0,0); true')
  })

  await step('token picker', async () => {
    await s.clickSel('button[aria-haspopup=listbox]')
    await wait(900)
    await snap('d-token-picker')
    await s.clickSel('button[aria-haspopup=listbox]')
    await wait(300)
  })

  await step('market swap', async () => {
    await fillAll(['0.2'])
    await until(async () => /You receive/.test(await s.text()), 20_000)
    await wait(500)
    await snap('d-market-quote')
    await crop('c-market-panel', TRADE_PANEL)
    await s.click('Buy tBTC')
    await wait(2000)
    if (await hasDialog(s)) await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /Confirm|Swap|Buy/.test(x.textContent.trim())); if (b) b.click() })()`)
    await until(async () => /Swap confirmed/.test(await s.text()), 120_000)
    await wait(1200)
    await snap('d-market-done')
    await wait(4500)
  })

  await step('limit form and confirm dialog', async () => {
    await s.go('#/trade', 5000)
    await s.click('Limit')
    await wait(600)
    const p = await nowPrice()
    await fillAll(['0.4', String(Math.round(p * 0.94))])
    await wait(2500)
    await snap('d-limit')
    await crop('c-limit-form', TRADE_PANEL)
    await s.click('Review Limit order')
    await until(() => hasDialog(s), 8000)
    await wait(800)
    await snap('d-confirm-dialog')
    await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Cancel'); if (b) b.click() })()`)
    await wait(600)
  })

  const stops: [string, string, (p: number) => string[], string][] = [
    ['tBTC', 'Stop-loss', (p) => ['', String(Math.round(p * 0.85))], 'd-stoploss'],
    ['tSOL', 'Take-profit', (p) => ['', String(Math.round(p * 1.25))], 'd-takeprofit'],
    ['tETH', 'Stop-limit', (p) => ['', String(Math.round(p * 0.9)), String(Math.round(p * 0.88))], 'd-stoplimit'],
    ['tSOL', 'Trailing stop', () => ['', '5'], 'd-trailing'],
    ['tBTC', 'OCO', (p) => ['', String(Math.round(p * 0.85)), String(Math.round(p * 1.3))], 'd-oco'],
  ]
  for (const [token, sub, vals, name] of stops) {
    await step(`${sub} form`, async () => {
      await s.go('#/trade', 4500)
      await pickToken(token)
      await s.click('Stops')
      await side('Sell')
      await s.click(sub)
      await wait(1200)
      const p = await nowPrice()
      const v = vals(p)
      v[0] = (0.45 / (p || 1)).toFixed(token === 'tBTC' ? 8 : 6)
      await fillAll(v)
      await wait(2200)
      await snap(name)
    })
  }

  await step('dca form', async () => {
    await s.go('#/trade', 4500)
    await s.click('DCA')
    await wait(800)
    await s.click('Daily')
    await fillAll(['0.15', '3'])
    await wait(2200)
    await snap('d-dca')
    await crop('c-dca-form', TRADE_PANEL)
  })

  await step('testnet tools', async () => {
    await s.go('#/trade', 5000)
    await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Testnet tools/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`)
    await wait(1800)
    await crop('c-testnet-tools', `[...document.querySelectorAll('button')].find((x) => /Testnet tools/.test(x.textContent)).closest('.glass')`)
  })

  await step('order tabs', async () => {
    await s.go('#/trade', 6500)
    await s.c.eval(`document.querySelector('[role=tablist][aria-label=Orders]').scrollIntoView({ block: 'center' }); true`)
    await wait(1500)
    await snap('d-orders-open')
    await crop('c-orders', ORDERS_CARD)
    await s.click('DCA plans')
    await wait(1500)
    await snap('d-orders-dca')
  })

  await step('dashboard and history', async () => {
    await s.go('#/dashboard', 7500)
    await snap('d-dashboard')
    await s.c.eval(`document.querySelector('[role=tablist][aria-label=Orders]').scrollIntoView({ block: 'center' }); true`)
    await wait(1000)
    for (const [label, name, cropName] of [['Open orders', 'd-dash-open', ''], ['DCA plans', 'd-dash-dca', ''], ['Order history', 'd-orders-history', 'c-orders-history'], ['Trades', 'd-trades', 'c-trades'], ['Positions', 'd-positions', '']] as const) {
      await s.click(label)
      await wait(1800)
      await snap(name)
      if (cropName) await crop(cropName, ORDERS_CARD)
    }
  })

  await step('agent', async () => {
    await s.go('#/agent', 5000)
    await snap('d-agent-wallet')
    await s.click('Allow the agent')
    await wait(1500)
    await snap('d-agent-permission')
    await s.c.eval(`document.getElementById('agent-command').focus(); true`)
    await typeKeys('stop loss 0.000004 tBTC at 70000')
    await snap('d-agent-typed')
    await enter()
    await until(async () => (await s.c.eval(`[...document.querySelectorAll('[role=log] button')].some((b) => b.textContent.trim() === 'Approve and sign')`)) as boolean, 30_000)
    await wait(1200)
    await snap('d-agent-readback')
    await crop('c-agent-readback', `[...document.querySelectorAll('[role=log] > *')].pop()`, 12)
    await s.click('Approve and sign')
    await until(async () => /Create order confirmed/.test(await s.text()), 120_000)
    await wait(2000)
    await snap('d-agent-done')
    await s.c.eval(`document.getElementById('agent-command').focus(); true`)
    await typeKeys('balance')
    await enter()
    await wait(4000)
    await snap('d-agent-balance')
  })
  await s.close()

  await step('mobile', async () => {
    const m = await openSession(375, 812, 3)
    const msnap = async (name: string) => {
      await m.c.eval(MASK)
      await m.shot(name)
    }
    try {
      await m.go('#/trade', 8000)
      await msnap('m-trade')
      await m.click('Limit')
      await wait(800)
      const ph = (await m.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return [...p.querySelectorAll('input')].map((i) => i.placeholder) })()`)) as string[]
      const p = ph.map((x) => Number(x.replace(/,/g, ''))).find((x) => x > 1) ?? 88500
      await m.c.eval(`(() => { const ins = [...document.querySelectorAll('.glass input[inputmode=decimal]')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(ins[0], '0.4'); ins[0].dispatchEvent(new Event('input', { bubbles: true })); set.call(ins[1], '${Math.round(p * 0.94)}'); ins[1].dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
      await wait(2500)
      await msnap('m-limit')
      await m.click('Orders')
      await wait(2500)
      await msnap('m-orders')
      await m.click('Account')
      await wait(2000)
      await msnap('m-account')
      await m.go('#/dashboard', 7000)
      await msnap('m-dashboard')
    } finally {
      await m.close()
    }
  })
  log('done')
}

await main()
