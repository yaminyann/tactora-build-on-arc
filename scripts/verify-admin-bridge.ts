/**
 * Browser check of the admin Bridge screen with an admin wallet, against a running stack whose API points at the fixture receiver that
 * scripts/verify-bridge-stats.ts deployed (read from .bridge-fixture.json):
 *   VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET=<fixture receiver> VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_TESTNET=<its tx>  (in the API's environment)
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-admin-bridge.ts
 * The test wallet signs in once, opens #/admin/bridge and checks that the four deposits on the real chain are on screen with the right totals,
 * fees, depositors, fee levels, the contract's settings, Circle's live rates and the relayer, on a desktop and on a phone. It changes nothing.
 */
import { readFile } from 'node:fs/promises'
import { openSession, trader, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail.slice(0, 200) + ')' : ''}`)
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
const fx = JSON.parse(await readFile('.bridge-fixture.json', 'utf8')) as { receiver: string; alice: string; bob: string }

const s: Session = await openSession(1440, 1000, 1)
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const clickText = (label: string) => s.c.eval(`(() => { const b = [...document.querySelectorAll('button,a,[role=tab]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled); if (b) b.click(); return Boolean(b) })()`)
try {
  console.log('admin wallet:', trader.address, 'fixture receiver:', fx.receiver)
  await s.go('#/trade', 5000)
  await s.go('#/admin', 4000)
  check('the admin gate shows the sign-in card', await until(async () => /Sign in with wallet/.test(await text()), 20_000))
  await clickText('Sign in with wallet')
  check('after one signature the dashboard opens', await until(async () => ((await s.c.eval(`document.querySelectorAll('nav[aria-label="Admin sections"] a').length`)) as number) >= 8, 20_000))
  check('the navigation has a Bridge entry', /Bridge/.test(await text()))
  await s.go('#/admin/bridge', 4000)
  check('the Bridge screen has its own address', ((await s.c.eval('location.hash')) as string) === '#/admin/bridge')
  check('the ledger loads: four deposits from two depositors', await until(async () => /Deposits\s*4/i.test(await text()) && /Depositors\s*2/i.test(await text()), 60_000), (await text()).slice(0, 300))
  const t = await text()
  check('the volume is $209.97 and the fees earned $0.30 (0.299967 to four decimals)', /Volume bridged\s*\$209\.97/i.test(t) && /Fees earned\s*\$0\.3000/i.test(t), t.slice(0, 400))
  check('the fee now is 0.25% with a 1.00% ceiling, from the contract', /Fee now\s*0\.25%/.test(t) && /Ceiling \(in the code\)\s*1\.00%/.test(t))
  check('the fee levels are told apart (0.10% and 0.25%)', /0\.10%\s*3 deposits/.test(t) && /0\.25%\s*1 deposits/.test(t))
  check('the receiver, treasury and owner are shown, and the receiver holds 0', /Receiver 0x3633/.test(t) && /Treasury 0x/.test(t) && /Owner 0x43aB/.test(t) && /Held by the receiver\s*\$0\.00/.test(t))
  check('the latest deposits list the four with their fee and level', ((await s.c.eval(`[...document.querySelectorAll('main li')].filter((li) => /fee \\$/.test(li.textContent)).length`)) as number) === 4)
  check('the top depositor is the wallet that bridged most, with its count', new RegExp(`${fx.alice.slice(0, 6)}\\S*${fx.alice.slice(-4)}\\s*\\$149\\.97\\s*\\(3\\)`, 'i').test(t) || /\$149\.97 \(3\)/.test(t))
  check("Circle's live Fast fee is listed for the four testnet chains", ((await s.c.eval(`[...document.querySelectorAll('main')].map((m) => m.innerText).join(' ')`)) as string).match(/Sepolia\s*0\.0\d+%/g)?.length === 4)
  check('the relayer card says whether it can mint for travellers', /Minting for travellers\s*(On|Off)/.test(t) && /Gas balance/.test(t))
  check('the daily chart draws a bar for the day of the deposits', ((await s.c.eval(`document.querySelectorAll('svg[aria-label^="Daily bridged volume"] rect').length`)) as number) >= 1)
  check('the page has no horizontal scroll', (await s.c.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`)) === true)
  await s.shot('verify-admin-bridge')
} finally {
  await s.close()
}

const m = await openSession(390, 844, 2)
try {
  await m.go('#/trade', 5000)
  await m.go('#/admin', 4000)
  await until(async () => /Sign in with wallet/.test((await m.text()).replace(/\s+/g, ' ')), 20_000)
  await m.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Sign in with wallet'); b?.click() })()`)
  await until(async () => ((await m.c.eval(`document.querySelectorAll('nav[aria-label="Admin sections"] a').length`)) as number) >= 8, 20_000)
  await m.go('#/admin/bridge', 4000)
  check('phone: the Bridge screen shows the deposits', await until(async () => /Deposits\s*4/i.test((await m.text()).replace(/\s+/g, ' ')), 60_000))
  check('phone: no horizontal scroll', (await m.c.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`)) === true)
  await m.shot('verify-admin-bridge-phone')
} finally {
  await m.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
