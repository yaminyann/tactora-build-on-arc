/**
 * Browser check of the CCTP deposit screens with the test wallet against a running stack (web and API):
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-bridge.ts
 * The Bridge page and the quick-deposit drawer: it fits the window without scrolling, the From / To buttons with chain logos, Circle's live
 * Fast fee, the platform fee read from the bridge receiver contract, the exact amount that arrives, Standard being free, the checks before
 * anything is signed (balance, network fee money), the drawer from the Account box, Escape, and a phone width.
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
const fromLabel = (s: Session) => s.c.eval(`document.querySelector('button[aria-label^="From:"]')?.getAttribute('aria-label') ?? ''`) as Promise<string>
const fits = (s: Session) => s.c.eval(`(() => { const sec = document.querySelector('main section'); return { doc: document.documentElement.scrollHeight <= window.innerHeight + 1, card: sec ? sec.scrollHeight <= sec.clientHeight + 1 : false, x: document.documentElement.scrollWidth <= window.innerWidth + 1, h: document.documentElement.scrollHeight, vh: window.innerHeight, ch: sec?.scrollHeight, cc: sec?.clientHeight } })()`) as Promise<{ doc: boolean; card: boolean; x: boolean; h: number; vh: number; ch: number; cc: number }>

// What the contract says the fee is, so the screen can be compared with the chain.
const receiver = process.env.VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET as Address | undefined
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const chainFeeBps = receiver ? Number(await createPublicClient({ chain: arcTestnet, transport: http(rpc) }).readContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'feeBps' })) : null
console.log('bridge receiver:', receiver ?? 'none', 'fee on chain:', chainFeeBps === null ? 'n/a' : `${chainFeeBps} bps`)

const s = await openSession(1280, 720, 1)
try {
  await s.go('#/bridge', 5000)
  check('the Bridge page opens', await until(async () => /Bridge/.test(await body(s)) && /You receive on Arc/.test(await body(s))))
  const t = await body(s)
  check('it says where the USDC goes and how it works, without pools or wrapped tokens', /Arc Testnet/.test(t) && /no pool/i.test(t) && /burned/i.test(t) && /minted on Arc/i.test(t))
  check('what is not supported is said plainly', /Solana/.test(t))
  const f = await fits(s)
  check('the page fits the window: no page scroll and nothing hidden inside the card', f.doc && f.card && f.x, JSON.stringify(f))

  // From / To buttons with a logo each
  const toLabel = (await s.c.eval(`document.querySelector('[aria-label^="To:"]')?.getAttribute('aria-label') ?? ''`)) as string
  check('the To side names Arc and wears its logo', /Arc Testnet/.test(toLabel) && (await s.c.eval(`document.querySelectorAll('[aria-label^="To:"] svg').length`)) as number === 1)
  check('the From button wears the chain logo', ((await s.c.eval(`document.querySelectorAll('button[aria-label^="From:"] svg').length`)) as number) >= 2) // the logo and the chevron
  await s.c.eval(`document.querySelector('button[aria-label^="From:"]').click()`)
  check('the From button opens a list of the testnet chains, each with a logo', await until(async () => ((await s.c.eval(`document.querySelectorAll('[role=listbox] [role=option]').length`)) as number) === 4, 4000))
  const optionsWithLogo = (await s.c.eval(`[...document.querySelectorAll('[role=listbox] [role=option]')].every((o) => o.querySelector('svg, img'))`)) as boolean
  check('every chain in the list has a logo', optionsWithLogo)
  const names = (await s.c.eval(`[...document.querySelectorAll('[role=listbox] [role=option]')].map((o) => o.textContent.trim()).join('|')`)) as string
  check('the chains are Ethereum, Base, Arbitrum and OP (Sepolia)', names === 'Ethereum Sepolia|Base Sepolia|Arbitrum Sepolia|OP Sepolia', names)
  await s.shot('verify-bridge-from-list')
  await s.c.eval(`[...document.querySelectorAll('[role=option]')].find((o) => /Base Sepolia/.test(o.textContent)).click()`)
  check('choosing a chain changes the button and closes the list', await until(async () => /Base Sepolia/.test(await fromLabel(s)) && ((await s.c.eval(`document.querySelectorAll('[role=listbox]').length`)) as number) === 0, 4000))

  await type(s, '10')
  check("Circle's live Fast fee is read and shown as a percentage", await until(async () => /Circle Fast fee \(0\.\d{3}%\)/.test(await body(s)), 20_000))
  const q = await body(s)
  const circle = /Circle Fast fee[^\n]*\n?\s*([\d.]+) USDC/.exec(q)?.[1]
  const recv = /You receive on Arc\s*([\d.,]+) USDC/.exec(q)?.[1]
  if (receiver) {
    const m = /Tactora fee \(([\d.]+)%\)\s*([\d.]+) USDC/.exec(q)
    check('the Tactora fee shown is the fee the bridge receiver contract holds', Boolean(m) && Math.abs(Number(m![1]) - (chainFeeBps ?? -1) / 100) < 1e-9, `${m?.[1]}% on screen, ${chainFeeBps} bps on chain`)
    check('the amount that arrives is exactly 10 minus both fees', Boolean(circle && m && recv) && Math.abs(10 - Number(circle) - Number(m![2]) - Number(recv)) < 1e-9, `10 - ${circle} - ${m?.[2]} = ${recv}`)
  } else {
    check('without a receiver there is no platform fee and the amount that arrives is 10 minus Circle\'s fee', /Tactora fee\s*None/.test(q) && Math.abs(10 - Number(circle) - Number(recv)) < 1e-9)
  }
  check('the wait is stated: seconds on Fast', /about 8 to 20 seconds/.test(q))
  check('network fees are named: the source chain in its own coin, Arc paid by Tactora or in USDC', /Network fee on Base Sepolia: paid by you, in ETH/.test(q) && /Network fee on Arc: paid by/.test(q))
  check('the page still fits with a quote on it', (await fits(s)).doc)

  await s.click('Standard (free)')
  await wait(500)
  const std = await body(s)
  check('Standard is free at Circle: no Circle fee, the wait is minutes', /Circle fee\s*None/.test(std) && /15 to 20 minutes/.test(std))
  if (receiver) check('the Tactora fee is still shown on Standard and the amount that arrives drops by exactly it', (() => {
    const m = /Tactora fee \(([\d.]+)%\)\s*([\d.]+) USDC/.exec(std)
    const r = /You receive on Arc\s*([\d.,]+) USDC/.exec(std)?.[1]
    return Boolean(m && r) && Math.abs(10 - Number(m![2]) - Number(r)) < 1e-9
  })())

  // The balance and gas reads go to the source chain's public RPC and can arrive after the quote does.
  await until(async () => /No ETH for the network fee/.test(await body(s)) && /You only have/.test(await body(s)), 25_000)
  const std2 = await body(s)
  check('a wallet with no USDC on the source chain is told so, and cannot send', /You only have 0 USDC on Base Sepolia/.test(std2) && (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => /^Deposit 10/.test(b.textContent) && b.disabled)`)) === true)
  check('a wallet with no gas coin is told which coin and where to get it', /No ETH for the network fee/.test(std2) && /faucet\.circle\.com/.test(std2))
  await s.shot('verify-bridge-page')

  // Invalid input
  await type(s, 'abc')
  check('a bad amount is refused with a sentence', await until(async () => /Enter a valid amount/.test(await body(s)), 4000))

  // The drawer from the terminal
  await s.go('#/trade', 5000)
  const opened = await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Deposit (via CCTP|USDC)/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`)
  check('the Account box on the terminal has a deposit button', opened === true)
  check('it opens the drawer without leaving the terminal', await until(async () => ((await s.c.eval(`document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? ''`)) as string) === 'Deposit USDC to Arc') && /#\/trade/.test((await s.c.eval('location.hash')) as string))
  const d = (await s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`)) as string
  check('the drawer carries the same panel', /From/.test(d) && /Tactora fee/.test(d) && /Network fee on Arc/.test(d))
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
  await until(async () => /You receive on Arc/.test(await body(m)))
  await type(m, '25')
  await wait(2500)
  const f = await fits(m)
  check('phone: the Bridge page fits the screen with the bottom bar and has no horizontal scroll', f.doc && f.x, JSON.stringify(f))
  check('phone: nothing is hidden inside the card', f.card, JSON.stringify(f))
  await m.shot('verify-bridge-phone')
} finally {
  await m.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
