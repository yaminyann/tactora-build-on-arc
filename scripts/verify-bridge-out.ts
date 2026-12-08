/**
 * End to end check of a transfer OUT of Arc with the test wallet against a running stack (web and API) on Arc Testnet:
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack --env-file=.env.v4 run scripts/verify-bridge-out.ts
 * It sends 0.5 test USDC from Arc Testnet to the same address on Base Sepolia through the real screen (loop button, confirmation, wallet),
 * checks the burn on Arc, waits for Circle's attestation and stops there: the mint on Base Sepolia needs ETH there, which the test wallet
 * does not hold, so the transfer ends "Ready to mint". It moves 0.5 test USDC out of the wallet (burned, and mintable by anyone later).
 */
import { fundTrader, openSession, trader, wait } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 25_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(400)
  }
  return false
}

console.log('trader balance on Arc Testnet:', await fundTrader(), 'USDC')
const s = await openSession(1280, 720, 1)
try {
  await s.go('#/bridge', 5000)
  await s.c.eval(`localStorage.setItem('tactora-bridge-direction', 'out'); localStorage.setItem('tactora-bridge-source', 'base-sepolia'); localStorage.removeItem('tactora-cctp-transfers-v1'); location.reload()`)
  await wait(4000)
  const body = () => s.c.eval(`document.body.innerText`) as Promise<string>
  check('the Bridge opens in the Arc to other chain direction', await until(async () => /Arrives at your connected wallet/.test(await body())))
  check('there is no address field: the connected wallet is the receiver', (await s.c.eval(`document.querySelector('#bridge-recipient') === null`)) === true)
  const shown = (await s.c.eval(`document.querySelector('[data-testid=bridge-recipient-note]')?.innerText ?? ''`)) as string
  check('the screen names the connected wallet as the receiver', shown.toLowerCase().includes(trader.address.slice(0, 6).toLowerCase()) && shown.toLowerCase().includes(trader.address.slice(-4).toLowerCase()), shown)
  await until(async () => /Balance [\d.,]+/.test(await body()), 20_000)
  await s.c.eval(`(() => { const i = document.querySelector('input[placeholder="0.00"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, '0.5'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  check('the quote is on screen', await until(async () => /You receive on Base\s*[\d.]+ USDC/.test(await body()), 20_000))
  check('the Send button is ready', await until(async () => (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => /^Send 0.5/.test(b.textContent.trim()) && !b.disabled)`)) === true, 20_000))
  await s.c.eval(`[...document.querySelectorAll('button')].find((b) => /^Send 0.5/.test(b.textContent.trim())).click()`)
  check('a confirmation names both chains', await until(async () => /Confirm transfer/.test(await body()) && /Arc Testnet/.test(await body()) && /Base Sepolia/.test(await body()), 5000))
  // A short pause after the confirmation opens: a screenshot or a click straight away can land before the button is live.
  await wait(1500)
  await s.c.eval(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Confirm').click()`)
  check('the burn is sent and saved as a transfer out', await until(async () => (await s.c.eval(`(JSON.parse(localStorage.getItem('tactora-cctp-transfers-v1') || '[]')[0] || {}).dir`)) === 'out', 90_000))
  const saved = (await s.c.eval(`JSON.parse(localStorage.getItem('tactora-cctp-transfers-v1') || '[]')[0] || {}`)) as { burnTx?: string; recipient?: string; sourceId?: string; state?: string }
  check('it names Base Sepolia and the wallet as receiver', saved.sourceId === 'base-sepolia' && saved.recipient?.toLowerCase() === trader.address.toLowerCase(), JSON.stringify(saved))
  check("Circle's attestation arrives and the transfer is ready to mint on Base Sepolia", await until(async () => (await s.c.eval(`(JSON.parse(localStorage.getItem('tactora-cctp-transfers-v1') || '[]')[0] || {}).state`)) === 'ready', 240_000))
  await s.c.eval(`[...document.querySelectorAll('main button')].find((b) => /^Transfers/.test(b.textContent.trim())).click()`)
  check('the Transfers window offers to mint on Base Sepolia', await until(async () => /Mint on Base Sepolia from my wallet/.test(await body()), 5000))
  await s.shot('verify-bridge-out-ready')
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
