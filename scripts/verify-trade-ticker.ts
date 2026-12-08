/**
 * Browser check of the Trade page's price tape (the Markets page's marquee, every coin pressable), against a running stack on Testnet:
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack --env-file=.env.v4 run scripts/verify-trade-ticker.ts
 * Pressing a Testnet coin loads it into the terminal; pressing a Mainnet-only coin opens the Mainnet prompt and nothing else happens.
 */
import { openSession, wait } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 30_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(400)
  }
  return false
}

const s = await openSession(1280, 900, 1)
const ev = <T>(code: string) => s.c.eval(code) as Promise<T>
const tape = `document.querySelector('[aria-label="Live prices"]')`
const press = (symbol: string) => ev(`[...${tape}.querySelectorAll('button')].find((b) => !b.closest('[aria-hidden=true]') && b.getAttribute('aria-label').startsWith(${JSON.stringify(symbol + ',')})).click(); true`)

try {
  await ev(`localStorage.setItem('lumarc-settings-v2', JSON.stringify({ ...JSON.parse(localStorage.getItem('lumarc-settings-v2') || '{}'), networkKey: 'arc-testnet' })); true`)
  await s.go('#/trade', 6000)
  check('the old small coin cards are gone', (await ev<number>(`document.querySelectorAll('ul[aria-label=Markets]').length`)) === 0)
  check('the price tape is on the Trade page', await until(async () => (await ev<number>(`${tape}?.querySelectorAll('button').length ?? 0`)) >= 8))
  check('every coin in it is a button', (await ev<number>(`${tape}.querySelectorAll('li:not([aria-hidden]) > :not(button)').length`)) === 0)

  await press('tSOL')
  check('pressing tSOL selects it (highlighted)', await until(async () => (await ev<string>(`${tape}.querySelector('button[aria-pressed=true]')?.getAttribute('aria-label') ?? ''`)).startsWith('tSOL')))
  check('the terminal now shows tSOL', await until(async () => /tSOL/.test(await ev<string>(`document.querySelector('main').innerText`))))

  const tabs = await ev<number>(`document.querySelectorAll('[role=tab]').length`)
  check('the page still has its panels', tabs > 3)

  const mainnetOnly = await ev<string>(`[...${tape}.querySelectorAll('button')].find((b) => !b.closest('[aria-hidden=true]') && /Mainnet/.test(b.innerText))?.getAttribute('aria-label')?.split(',')[0] ?? ''`)
  check('Mainnet-only coins are in the tape with a Mainnet mark', mainnetOnly.length > 0, mainnetOnly)
  await press(mainnetOnly)
  check('pressing one asks before anything else', await until(async () => /is an Arc Mainnet market/.test(await ev<string>(`document.body.innerText`)), 5_000))
  check('the app is still on Testnet', (await ev<string>(`document.querySelector('#network').value`)) === 'arc-testnet')
  await ev(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /Stay on Testnet/.test(b.textContent)).click(); true`)
  await wait(400)
  check('"Stay on Testnet" closes it and keeps tSOL', !(await ev<string>(`document.body.innerText`)).includes('is an Arc Mainnet market') && (await ev<string>(`${tape}.querySelector('button[aria-pressed=true]')?.getAttribute('aria-label') ?? ''`)).startsWith('tSOL'))

  await press(mainnetOnly)
  await until(async () => /is an Arc Mainnet market/.test(await ev<string>(`document.body.innerText`)), 5_000)
  await ev(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /Switch to Arc Mainnet/.test(b.textContent)).click(); true`)
  check('"Switch to Arc Mainnet" changes the network', await until(async () => (await ev<string>(`document.querySelector('#network').value`)) === 'arc', 8_000))
  check('and loads that coin into the terminal', await until(async () => (await ev<string>(`${tape}.querySelector('button[aria-pressed=true]')?.getAttribute('aria-label') ?? ''`)).startsWith(mainnetOnly + ','), 20_000))
  await s.shot('verify-trade-ticker')
} finally {
  await ev(`localStorage.setItem('lumarc-settings-v2', JSON.stringify({ ...JSON.parse(localStorage.getItem('lumarc-settings-v2') || '{}'), networkKey: 'arc-testnet' })); true`).catch(() => undefined)
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
