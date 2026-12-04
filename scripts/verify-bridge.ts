/**
 * Browser check of the CCTP deposit screens with the test wallet against a running stack (web and API):
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-bridge.ts
 * The Bridge page and the quick-deposit drawer: source chains, Circle's live Fast fee, the exact amount that arrives, Standard being free,
 * the checks before anything is signed (balance, network fee money), the drawer from the Account box, Escape, and a phone width.
 * The test wallet holds nothing on the source chains, so no burn is sent: that part is covered by the unit tests and, on a funded wallet,
 * by hand. This script never signs a transaction.
 */
import { openSession, wait, type Session } from './social/session'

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
const body = (s: Session) => s.c.eval(`document.body.innerText`) as Promise<string>
const type = (s: Session, label: string, value: string) =>
  s.c.eval(`(() => { const i = [...document.querySelectorAll('input')].find((x) => x.placeholder === '0.00'); if (!i) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const pick = (s: Session, value: string) =>
  s.c.eval(`(() => { const sel = document.querySelector('select[class*="min-h"]'); if (!sel) return false; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, ${JSON.stringify(value)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)

const s = await openSession(1280, 900, 1)
try {
  await s.go('#/bridge', 5000)
  check('the Bridge page opens', await until(async () => /Deposit USDC to Arc/.test(await body(s))))
  const t = await body(s)
  check('it lists the testnet source chains', /Ethereum Sepolia/.test(t) && /Base Sepolia/.test(t) && /Arbitrum Sepolia/.test(t) && /OP Sepolia/.test(t))
  check('it says where the USDC goes and how it works, without pools or wrapped tokens', /Arc Testnet/.test(t) && /no pool/i.test(t) && /Burn/.test(t) && /Attest/.test(t) && /Mint/.test(t))
  check('what is not supported is said plainly', /Solana/.test(t))

  await pick(s, 'base-sepolia')
  await type(s, 'Amount', '10')
  check("Circle's live Fast fee is read and shown as a percentage", await until(async () => /Circle Fast fee \(0\.\d{3}%\)/.test(await body(s)), 20_000))
  const q = await body(s)
  const send = /You send\s*([\d.,]+) USDC/.exec(q)?.[1]
  const fee = /Circle Fast fee[^\n]*\n?\s*([\d.]+) USDC/.exec(q)?.[1]
  const recv = /You receive on Arc\s*([\d.,]+) USDC/.exec(q)?.[1]
  check('the amount that arrives is exactly the amount sent minus the fee', Boolean(send && fee && recv) && Math.abs(Number(send) - Number(fee) - Number(recv)) < 1e-9, `${send} - ${fee} = ${recv}`)
  check('the wait is stated: seconds on Fast', /about 8 to 20 seconds/.test(q))
  check('network fees are named: the source chain in its own coin, Arc in USDC or by Tactora', /Network fee on Base Sepolia[\s\S]*ETH/.test(q) && /Network fee on Arc/.test(q))

  await s.click('Standard (free)')
  await wait(500)
  const std = await body(s)
  check('Standard is free: no fee, the whole amount arrives, the wait is minutes', /Circle fee\s*None/.test(std) && /You receive on Arc\s*10 USDC/.test(std) && /15 to 20 minutes/.test(std))

  // The balance and gas reads go to the source chain's public RPC and can arrive after the quote does.
  await until(async () => /No ETH for the network fee/.test(await body(s)) && /You only have/.test(await body(s)), 25_000)
  const std2 = await body(s)
  check('a wallet with no USDC on the source chain is told so, and cannot send', /You only have 0 USDC on Base Sepolia/.test(std2) && (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => /^Deposit 10/.test(b.textContent) && b.disabled)`)) === true)
  check('a wallet with no gas coin is told which coin and where to get it', /No ETH for the network fee/.test(std2) && /faucet\.circle\.com/.test(std))
  await s.shot('verify-bridge-page')

  // Invalid input
  await type(s, 'Amount', 'abc')
  check('a bad amount is refused with a sentence', await until(async () => /Enter a valid amount/.test(await body(s)), 4000))

  // The drawer from the terminal
  await s.go('#/trade', 5000)
  const opened = await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Deposit (via CCTP|USDC)/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`)
  check('the Account box on the terminal has a deposit button', opened === true)
  check('it opens the drawer without leaving the terminal', await until(async () => ((await s.c.eval(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? ''`)) as string) === 'Deposit USDC to Arc') && /#\/trade/.test((await s.c.eval('location.hash')) as string))
  const d = (await s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`)) as string
  check('the drawer carries the same panel', /From/.test(d) && /Speed/.test(d) && /Network fee on Arc/.test(d))
  await s.shot('verify-bridge-drawer')
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  check('Escape closes the drawer', await until(async () => ((await s.c.eval(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? ''`)) as string) === '', 4000))

  // Bridge is one more link in the header, after the three that matter most
  const nav = (await s.c.eval(`[...document.querySelectorAll('header nav[aria-label=Pages] button')].map((b) => b.textContent.trim()).join('|')`)) as string
  check('the header lists Trade, Dashboard, Agent, then Bridge (and Admin for an admin wallet)', nav === 'Trade|Dashboard|Agent|Bridge' || nav === 'Trade|Dashboard|Agent|Bridge|Admin', nav)
} finally {
  await s.close()
}

const m = await openSession(390, 844, 2)
try {
  await m.go('#/bridge', 5000)
  await until(async () => /Deposit USDC to Arc/.test(await body(m)))
  await type(m, 'Amount', '25')
  await wait(2500)
  check('phone: the Bridge page has no horizontal scroll', (await m.c.eval('document.documentElement.scrollWidth <= window.innerWidth + 1')) === true)
  await m.shot('verify-bridge-phone')
} finally {
  await m.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
