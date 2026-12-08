/**
 * Browser check of the CCTP deposit screens with the test wallet against a running stack (web and API):
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.v4 --env-file=.env.stack run scripts/verify-bridge.ts
 * The Bridge page is two cards (the bridge on the left, how it works on the right) that fit the window with no scrollbar; on a phone they
 * are two tabs. One tap on a chain picks the pair, the Circle and Tactora fees are read live (the Tactora fee from the bridge receiver
 * contract), the amount that arrives is exact, a confirmation opens before the wallet is asked, and the transfers open in a window.
 * The test wallet holds nothing on the source chains, so no burn is sent: that part is covered by the unit tests, the Foundry tests of the
 * receiver and, on a funded wallet, by hand. This script never signs a transaction.
 */
import { createPublicClient, http, type Address } from 'viem'
import { arcTestnet } from 'viem/chains'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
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
const type = (s: Session, value: string) =>
  s.c.eval(`(() => { const i = [...document.querySelectorAll('input')].find((x) => x.placeholder === '0.00'); if (!i) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const checked = (s: Session) => s.c.eval(`document.querySelector('[role=radio][aria-checked=true]')?.getAttribute('aria-label') ?? ''`) as Promise<string>
const dialogName = (s: Session) => s.c.eval(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? ''`) as Promise<string>
const escape = async (s: Session) => {
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}
interface Fit { doc: boolean; x: boolean; bridge: boolean; guide: boolean | null; h: number; vh: number }
const fits = (s: Session) =>
  s.c.eval(`(() => {
    const vis = (el) => el && el.getBoundingClientRect().height > 0;
    const b = document.querySelector('main section[aria-label=Bridge]'); const g = document.querySelector('main section[aria-label="How it works"]');
    const clip = (el) => el.scrollHeight <= el.clientHeight + 1;
    return { doc: document.documentElement.scrollHeight <= window.innerHeight + 1, x: document.documentElement.scrollWidth <= window.innerWidth + 1, bridge: vis(b) ? clip(b) : true, guide: vis(g) ? clip(g) : null, h: document.documentElement.scrollHeight, vh: window.innerHeight };
  })()`) as Promise<Fit>
const clickTab = (s: Session, name: string) => s.c.eval(`(() => { const t = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.trim() === ${JSON.stringify(name)}); if (!t) return false; t.click(); return true })()`)
// The Deposit button is disabled for a wallet with no USDC on the source chain; call its React handler directly to open the confirmation.
const openConfirm = (s: Session) =>
  s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Deposit /.test(x.textContent.trim())); if (!b) return false; const k = Object.keys(b).find((x) => x.startsWith('__reactProps')); b[k].onClick(); return true })()`)

// What the contract says the fee is, so the screen can be compared with the chain.
const receiver = process.env.VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET as Address | undefined
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const chainFeeBps = receiver ? Number(await createPublicClient({ chain: arcTestnet, transport: http(rpc) }).readContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'feeBps' })) : null
console.log('bridge receiver:', receiver ?? 'none', 'fee on chain:', chainFeeBps === null ? 'n/a' : `${chainFeeBps} bps`)

for (const [w, h] of [[1280, 720], [1366, 768]] as const) {
  const s = await openSession(w, h, 1)
  try {
    await s.go('#/bridge', 5000)
    check(`${w}x${h}: the Bridge page opens with two cards, the bridge and how it works`, await until(async () => (await s.c.eval(`document.querySelectorAll('main section[aria-label=Bridge], main section[aria-label="How it works"]').length`)) === 2 && /You receive on Arc/.test(await body(s))))
    const t = await body(s)
    check(`${w}x${h}: the guide names the three stages and what is not supported`, /1\. Burn/.test(t) && /2\. Attest/.test(t) && /3\. Mint/.test(t) && /no pool/i.test(t) && /Solana/.test(t))
    const f = await fits(s)
    check(`${w}x${h}: it fits the window, no page scroll and nothing hidden inside either card`, f.doc && f.x && f.bridge && f.guide === true, JSON.stringify(f))
    const side = (await s.c.eval(`(() => { const a = document.querySelector('main section[aria-label=Bridge]').getBoundingClientRect(); const b = document.querySelector('main section[aria-label="How it works"]').getBoundingClientRect(); return { leftOfRight: a.right <= b.left, sameTop: Math.abs(a.top - b.top) < 2, sameHeight: Math.abs(a.height - b.height) < 2 } })()`)) as { leftOfRight: boolean; sameTop: boolean; sameHeight: boolean }
    check(`${w}x${h}: the bridge is on the left and the guide on the right, same height`, side.leftOfRight && side.sameTop && side.sameHeight, JSON.stringify(side))
    if (w === 1280) await s.shot('verify-bridge-page')
  } finally {
    await s.close()
  }
}

const s = await openSession(1280, 720, 1)
try {
  await s.go('#/bridge', 5000)
  await s.c.eval(`localStorage.setItem('tactora-bridge-direction', 'in'); location.reload()`)
  await wait(3000)
  await until(async () => /You receive on Arc/.test(await body(s)))
  // The chain is picked from a short menu with logos; the loop button swaps the direction
  const openMenu = () => s.c.eval(`document.querySelector('button[aria-label^="From chain"]')?.click()`)
  await openMenu()
  const options = (await s.c.eval(`[...document.querySelectorAll('[role=listbox] [role=option]')].map((r) => r.textContent.trim() + (r.querySelector('svg, img') ? ' +logo' : ' NOLOGO')).join('|')`)) as string
  check('the From menu lists each chain with its logo', options === 'Ethereum Sepolia +logo|Base Sepolia +logo|Arbitrum Sepolia +logo|OP Sepolia +logo', options)
  check('the To side names Arc and wears its logo', /Arc Testnet/.test(await body(s)) && ((await s.c.eval(`document.querySelectorAll('main section[aria-label=Bridge] svg, main section[aria-label=Bridge] img').length`)) as number) >= 2)
  await s.c.eval(`[...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => /Base Sepolia/.test(o.textContent)).click()`)
  check('picking a chain switches the pair, and the guide follows it', await until(async () => /From chain: Base Sepolia/.test((await s.c.eval(`document.querySelector('button[aria-label^="From chain"]')?.getAttribute('aria-label') ?? ''`)) as string) && /burned on Base Sepolia/i.test(await body(s)), 4000))

  await type(s, '10')
  check("Circle's live Fast fee is read and shown as a percentage", await until(async () => /Circle Fast fee \(0\.\d{3}%\)/.test(await body(s)), 20_000))
  const q = await body(s)
  const circle = /Circle Fast fee[^\n]*\n?\s*([\d.]+) USDC/.exec(q)?.[1]
  const recv = /You receive on Arc\s*([\d.,]+) USDC/.exec(q)?.[1]
  if (receiver && chainFeeBps === 0) {
    // A free bridge: the fee line is a badge in words, and the amount that arrives is 10 minus Circle's fee only.
    check('a fee of zero on the receiver shows the "0.00 Protocol Fee · Free Bridge" badge', /0\.00 Protocol Fee · Free Bridge/.test(q))
    check("with a free bridge the amount that arrives is 10 minus Circle's fee", Boolean(circle && recv) && Math.abs(10 - Number(circle) - Number(recv)) < 1e-9, `10 - ${circle} = ${recv}`)
  } else if (receiver) {
    const m = /Tactora fee \(([\d.]+)%\)\s*([\d.]+) USDC/.exec(q)
    check('the Tactora fee shown is the fee the bridge receiver contract holds', Boolean(m) && Math.abs(Number(m![1]) - (chainFeeBps ?? -1) / 100) < 1e-9, `${m?.[1]}% on screen, ${chainFeeBps} bps on chain`)
    check('the amount that arrives is exactly 10 minus both fees', Boolean(circle && m && recv) && Math.abs(10 - Number(circle) - Number(m![2]) - Number(recv)) < 1e-9, `10 - ${circle} - ${m?.[2]} = ${recv}`)
  } else {
    check("without a receiver there is no platform fee and the amount that arrives is 10 minus Circle's fee", /Tactora fee\s*None/.test(q) && Math.abs(10 - Number(circle) - Number(recv)) < 1e-9)
  }
  check('the wait is stated: seconds on Fast', /about 8 to 20 seconds/.test(q))
  check('the guide says who pays each network fee', /network fee, in ETH/i.test(q) && /network fee on Arc/i.test(q))
  check('the page still fits with a quote on it', (await fits(s)).doc)

  await s.click('Standard (free)')
  await wait(500)
  const std = await body(s)
  check('Standard is free at Circle: no Circle fee, the wait is minutes', /Circle fee\s*None/.test(std) && /15 to 20 minutes/.test(std))
  if (receiver && chainFeeBps === 0) {
    check('the free-bridge badge is still shown on Standard and the full amount arrives', /Free Bridge/.test(std) && /You receive on Arc\s*10 USDC/.test(std))
  } else if (receiver) {
    check('the Tactora fee is still shown on Standard and the amount that arrives drops by exactly it', (() => {
      const m = /Tactora fee \(([\d.]+)%\)\s*([\d.]+) USDC/.exec(std)
      const r = /You receive on Arc\s*([\d.,]+) USDC/.exec(std)?.[1]
      return Boolean(m && r) && Math.abs(10 - Number(m![2]) - Number(r)) < 1e-9
    })())
  }

  // The balance and gas reads go to the source chain's public RPC and can arrive after the quote does.
  await until(async () => /No ETH for the network fee/.test(await body(s)) && /You only have/.test(await body(s)), 25_000)
  const std2 = await body(s)
  check('a wallet with no USDC on the source chain is told so, and cannot send', /You only have 0 USDC on Base Sepolia/.test(std2) && (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => /^Deposit 10/.test(b.textContent) && b.disabled)`)) === true)
  check('a wallet with no gas coin is told which coin and where to get it', /No ETH for the network fee/.test(std2) && /faucet\.circle\.com/.test(std2))
  const withWarnings = await fits(s)
  check('the page still fits with the warnings on it', withWarnings.doc && withWarnings.bridge, JSON.stringify(withWarnings))

  // The confirmation opens before the wallet is asked, shows every figure, and Cancel leaves nothing started
  check('the Deposit button opens a confirmation', (await openConfirm(s)) === true && (await until(async () => (await dialogName(s)) === 'Confirm deposit', 4000)))
  const dlg = (await s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`)) as string
  check('the confirmation names both chains and shows every fee and the exact amount that arrives', /Base Sepolia/.test(dlg) && /Arc Testnet/.test(dlg) && /You send\s*10 USDC/.test(dlg) && /Tactora fee/.test(dlg) && /You receive on Arc/.test(dlg) && /Arrives in/.test(dlg) && /Confirm/.test(dlg), dlg.replace(/\s+/g, ' ').slice(0, 160))
  await s.shot('verify-bridge-confirm')
  await s.c.eval(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Cancel').click()`)
  check('Cancel closes it and nothing was sent', (await until(async () => (await dialogName(s)) === '', 3000)) && !/Waiting for the burn/.test(await body(s)))

  // Transfers open in a window
  await s.c.eval(`[...document.querySelectorAll('main button')].find((b) => /^Transfers/.test(b.textContent.trim())).click()`)
  check('Transfers opens in a window', await until(async () => (await dialogName(s)) === 'Your transfers', 3000))
  await escape(s)
  check('Escape closes it', await until(async () => (await dialogName(s)) === '', 3000))

  // The other way: from Arc to another chain, with the loop button
  const attr = (sel: string) => s.c.eval(`document.querySelector(${JSON.stringify(sel)})?.getAttribute('aria-label') ?? ''`) as Promise<string>
  await s.c.eval(`document.querySelector('button[aria-label^="Switch direction"]').click()`)
  check('the loop button swaps the direction: the chain menu moves to the To side', await until(async () => /To chain: Base Sepolia/.test(await attr('button[aria-label^="To chain"]')), 4000))
  check('a transfer out has no address field: it goes to the connected wallet', (await s.c.eval(`document.querySelector('#bridge-recipient') === null && /Arrives at your connected wallet/.test(document.body.innerText)`)) === true)
  check('the guide follows the direction: burned on Arc, minted on the other chain', await until(async () => /burned on Arc Testnet/i.test(await body(s)) && /minted on Base Sepolia/i.test(await body(s)), 4000))
  await type(s, '10')
  check('the quote reads "You receive on" the other chain, with no platform fee', await until(async () => /You receive on Base/.test(await body(s)) && /Free Bridge/.test(await body(s)), 20_000))
  const out = await fits(s)
  check('the page still fits in the other direction, no page scroll and nothing hidden', out.doc && out.bridge === true, JSON.stringify(out))
  await s.shot('verify-bridge-out')
  await s.c.eval(`document.querySelector('button[aria-label^="Switch direction"]').click()`)
  check('the loop button swaps back to a deposit', await until(async () => /From chain: Base Sepolia/.test(await attr('button[aria-label^="From chain"]')), 4000))

  // Invalid input
  await type(s, 'abc')
  check('a bad amount is refused with a sentence', await until(async () => /Enter a valid amount/.test(await body(s)), 4000))

  // The drawer from the terminal
  await s.go('#/trade', 5000)
  const opened = await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Deposit (via CCTP|USDC)/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`)
  check('the Account box on the terminal has a deposit button', opened === true)
  check('it opens the drawer without leaving the terminal', (await until(async () => (await dialogName(s)) === 'Deposit USDC to Arc')) && /#\/trade/.test((await s.c.eval('location.hash')) as string))
  const d = (await s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`)) as string
  check('the drawer carries the same panel', /From/.test(d) && /Tactora fee/.test(d) && /You receive on Arc/.test(d))
  await s.shot('verify-bridge-drawer')
  await escape(s)
  check('Escape closes the drawer', await until(async () => (await dialogName(s)) === '', 4000))

  // Bridge is one more link in the header, after the three that matter most
  const nav = (await s.c.eval(`[...document.querySelectorAll('header nav[aria-label=Pages] button')].map((b) => b.textContent.trim()).join('|')`)) as string
  check('the header lists Markets, Trade, Dashboard, Agent, then Bridge (and Admin for an admin wallet)', nav === 'Markets|Trade|Dashboard|Agent|Bridge' || nav === 'Markets|Trade|Dashboard|Agent|Bridge|Admin', nav)
} finally {
  await s.close()
}

// Phone: the two cards are two tabs of one screen, and each fits
const m = await openSession(390, 844, 2)
try {
  await m.go('#/bridge', 5000)
  await until(async () => /You receive on Arc/.test(await body(m)))
  await type(m, '25')
  await wait(2500)
  const f = await fits(m)
  check('phone: the Bridge tab fits the screen with the bottom bar, no scroll in either direction', f.doc && f.x && f.bridge, JSON.stringify(f))
  check('phone: only one card is shown at a time', f.guide === null)
  await m.shot('verify-bridge-phone')
  check('phone: the How it works tab opens the guide', (await clickTab(m, 'How it works')) === true && (await until(async () => /1\. Burn/.test(await body(m)), 3000)))
  const g = await fits(m)
  check('phone: the guide fits too', g.doc && g.x && g.guide === true, JSON.stringify(g))
  await m.shot('verify-bridge-phone-guide')
} finally {
  await m.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
