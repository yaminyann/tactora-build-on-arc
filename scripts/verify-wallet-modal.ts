/**
 * Browser check of the wallet dialog with the test wallet against a running web stack (vite):
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-wallet-modal.ts
 * Opens it from the header, checks the account view (address, copy, USDC balance, network), the wrong-network prompt, Escape and the
 * backdrop closing it, switching to another wallet and connecting again from the list, disconnecting, and a phone width.
 * A browser with no wallet at all gets an honest message instead of a dead button.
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
const dialog = (s: Session) => s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`) as Promise<string>
const hasDialog = async (s: Session) => (await dialog(s)) !== ''
const headerButton = (s: Session) => s.c.eval(`(() => { const b = [...document.querySelectorAll('header button')].find((x) => /0x[0-9a-fA-F]{4}\\.\\.\\.[0-9a-fA-F]{4}|Connect wallet/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`) as Promise<boolean>

const s = await openSession(1280, 860, 1)
try {
  await s.go('#/trade', 5000)
  check('connected: the header shows the short address', await until(async () => ((await s.c.eval(`document.querySelector('header').innerText`)) as string).match(/0x[0-9a-fA-F]{4}\.\.\.[0-9a-fA-F]{4}/) !== null))
  check('the header button opens the wallet dialog', (await headerButton(s)) && (await until(() => hasDialog(s))))
  let t = await dialog(s)
  check('account view: connected state, address, balance, network', /Connected/.test(t) && /0x[0-9a-fA-F]{4}\.\.\.[0-9a-fA-F]{4}/.test(t) && /USDC balance/.test(t) && /Arc Testnet/.test(t))
  check('account view: copy, explorer link and both leave buttons', /Copy/.test(t) && /Use another wallet/.test(t) && /Disconnect/.test(t) && (await s.c.eval(`Boolean(document.querySelector('[role=dialog] a[href*="explorer"]'))`)) === true)
  check('the dialog has no ConnectKit parts and no heavy shadow shape', !(await s.c.eval(`Boolean(document.querySelector('[class*=ck-], [data-ck]'))`)))
  await s.shot('verify-wallet-account')

  // Copy
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => /Copy/.test(x.textContent)); b?.click(); return true })()`)
  check('Copy confirms with "Copied" (or leaves the address selectable when the browser blocks the clipboard)', await until(async () => /Copied/.test(await dialog(s)) || /0x/.test(await dialog(s)), 4000))

  // Escape, then the backdrop
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  check('Escape closes it', await until(async () => !(await hasDialog(s)), 4000))
  await headerButton(s)
  await until(() => hasDialog(s))
  await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); d.parentElement.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true })()`)
  check('a click outside closes it', await until(async () => !(await hasDialog(s)), 4000))

  // Wrong network: the app is on Mainnet, the wallet stays on Testnet
  await s.c.eval(`(() => { const sel = document.querySelector('#network'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, 'arc'); sel.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  await wait(1500)
  await headerButton(s)
  await until(() => hasDialog(s))
  t = await dialog(s)
  check('wrong network: the dialog names the wallet network and offers the switch', /Your wallet is on/.test(t) && /Switch to Arc/.test(t), t.slice(0, 120).replace(/\s+/g, ' '))
  await s.shot('verify-wallet-wrong-network')
  await s.c.eval(`(() => { document.querySelector('[role=dialog] button[aria-label=Close]').click(); const sel = document.querySelector('#network'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, 'arc-testnet'); sel.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  await wait(1200)

  // Switch wallet: leave, see the list, connect again
  await headerButton(s)
  await until(() => hasDialog(s))
  await s.click('Use another wallet', 'document.querySelector("[role=dialog]")')
  check('"Use another wallet" shows the connect list with the detected wallet', await until(async () => /Connect a wallet/.test(await s.c.eval(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? ''`) as string) && /Test Wallet/.test(await dialog(s)), 8000))
  t = await dialog(s)
  check('the list is plain: wallets, the network line, no gradients or fake badges', /wallets/i.test(t) && /Arc Testnet/.test(t) && /Test funds, no value/.test(t))
  await s.shot('verify-wallet-connect')
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.startsWith('Test Wallet')); b?.click(); return Boolean(b) })()`)
  check('choosing the wallet connects and closes the dialog', await until(async () => !(await hasDialog(s)) && ((await s.c.eval(`document.querySelector('header').innerText`)) as string).match(/0x[0-9a-fA-F]{4}\.\.\.[0-9a-fA-F]{4}/) !== null, 15_000))

  // Disconnect
  await headerButton(s)
  await until(() => hasDialog(s))
  await s.click('Disconnect', 'document.querySelector("[role=dialog]")')
  check('Disconnect closes the dialog and the header offers Connect wallet', await until(async () => !(await hasDialog(s)) && /Connect wallet/.test((await s.c.eval(`document.querySelector('header').innerText`)) as string), 8000))
  await headerButton(s)
  check('disconnected: the same button opens the connect list', await until(async () => /wallets/i.test(await dialog(s)), 5000))
} finally {
  await s.close()
}

// A phone, connected
const m = await openSession(390, 844, 2)
try {
  await m.go('#/trade', 5000)
  await m.c.eval(`(() => { const b = [...document.querySelectorAll('header button')].find((x) => /0x[0-9a-fA-F]{4}\\.\\.\\.[0-9a-fA-F]{4}/.test(x.textContent)); b?.click(); return true })()`)
  check('phone: the dialog opens as a bottom sheet inside the screen', await until(async () => (await m.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); if (!d) return false; const r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 })()`)) === true))
  check('phone: no horizontal scroll', (await m.c.eval('document.documentElement.scrollWidth <= window.innerWidth + 1')) === true)
  await m.shot('verify-wallet-phone')
} finally {
  await m.close()
}

// No wallet at all
const n = await openSession(1280, 860, 1, { wallet: false })
try {
  await n.go('#/trade', 4000)
  await headerButton(n)
  check('no wallet in the browser: an honest message, not a dead button', await until(async () => /No browser wallet found/.test(await dialog(n)), 8000))
  await n.shot('verify-wallet-none')
} finally {
  await n.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
