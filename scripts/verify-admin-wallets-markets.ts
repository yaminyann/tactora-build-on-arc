/**
 * Browser check of the admin Wallets and Coin data screens with an admin wallet, against a running stack:
 *   PLATFORM_ADMIN_ADDRESSES=<test wallet> bun server/index.ts      (the API)
 *   SITE=http://localhost:5173 ~/.bun/bin/bun scripts/verify-admin-wallets-markets.ts
 * The test wallet connects in the app (which reports the connection), then signs in to the admin. The script checks that the connection
 * shows up on Wallets, that reports from the sign-in dialog's fixed lists are counted, that a made-up reason is refused, and that Coin data
 * shows real pools and answers the live source check. It changes no setting.
 */
import { openSession, trader, wait, type Session } from './social/session'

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

const s: Session = await openSession(1440, 1000, 1)
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const count = (sel: string) => s.c.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`) as Promise<number>
const clickText = (label: string) => s.c.eval(`(() => { const b = [...document.querySelectorAll('button,a,[role=tab]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled); if (b) { b.click(); return true } return false })()`) as Promise<boolean>
const nav = async (label: string) => {
  const ok = await s.c.eval(`(() => { const b = [...document.querySelectorAll('nav[aria-label="Admin sections"] a')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (b) { b.click(); return true } return false })()`)
  await wait(900)
  return ok as boolean
}
const report = (b: unknown) =>
  s.c.eval(`fetch('/api/wallet/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(b)}) }).then((r) => r.status)`) as Promise<number>

try {
  console.log('admin wallet:', trader.address)
  // The app reports the connection of the test wallet once it is connected (the trade page connects it).
  await s.go('/trade', 6000)
  check('the test wallet is connected in the app', await until(async () => /0x596C/i.test(await text()), 20_000))

  // The reports a failing passkey sign-in would send: counted when they use the fixed lists, refused otherwise.
  check('a passkey sign-up report is accepted', (await report({ connector: 'passkey', action: 'register', ok: true, ms: 3800 })) === 200)
  check('a failed passkey sign-in with a known reason is accepted', (await report({ connector: 'passkey', action: 'login', ok: false, error: 'domain', ms: 400 })) === 200)
  check('a made-up reason is refused (no free text is stored)', (await report({ connector: 'passkey', action: 'login', ok: false, error: 'my own words' })) === 400)
  check('a register report from a browser wallet is refused', (await report({ connector: 'injected', action: 'register' })) === 400)

  await s.go('/admin', 4000)
  check('the admin gate shows the sign-in card', await until(async () => /Sign in with wallet/.test(await text()), 20_000))
  await clickText('Sign in with wallet')
  check('after one signature the dashboard opens', await until(async () => (await count('nav[aria-label="Admin sections"] a')) >= 8, 20_000))
  const navText = await text()
  check('navigation has Wallets and Coin data', /Wallets/.test(navText) && /Coin data/.test(navText))

  // ---- Wallets
  check('the Wallets entry opens its own address', (await nav('Wallets')) && (await until(async () => /\/admin\/wallets$/.test((await s.c.eval('location.pathname')) as string), 5_000)))
  check('wallets: says the numbers are reported by the app', await until(async () => /Reported by the app/.test(await text()), 15_000))
  check('wallets: the connected test wallet is counted as a browser wallet', await until(async () => /Browser wallet/.test(await text()), 15_000))
  const w = await text()
  check('wallets: the passkey funnel shows the sign-up and the failed sign-in', /passkey sign-ups/i.test(w) && /passkey sign-ins/i.test(w) && /domain/.test(w))
  check('wallets: the failure reason is explained in plain words', /Passkey Domain/.test(w))
  check('wallets: the build setup is shown without any key', /Wallet setup of this site/.test(w) && !/LIVE_CLIENT_KEY:|TEST_CLIENT_KEY:[A-Za-z0-9]/.test(w))
  check('wallets: Circle service and the relayer are listed', /Circle passkey service/.test(w) && /relayer/i.test(w))
  check('wallets: the latest reports table has the test wallet address', /0x596C\.\.\.2392/.test(w))
  await s.shot('verify-admin-wallets')

  // ---- Coin data
  check('the Coin data entry opens its own address', (await nav('Coin data')) && (await until(async () => /\/admin\/markets$/.test((await s.c.eval('location.pathname')) as string), 5_000)))
  check('coin data: coins listed, with a pool and without are counted', await until(async () => /coins listed/i.test(await text()) && /with a pool/i.test(await text()) && /without a pool/i.test(await text()), 40_000))
  const rowsNow = await until(async () => (await count('table tbody tr')) >= 5, 30_000)
  check('coin data: real pools are listed with price, volume and liquidity', rowsNow && /cirBTC|WETH/.test(await text()), `${await count('table tbody tr')} rows`)
  check('coin data: both data services show their counters', /DexScreener/.test(await text()) && /GeckoTerminal/.test(await text()) && /calls/.test(await text()))
  await clickText('Run check')
  check('coin data: the live check asks every source and shows the time of each', await until(async () => /Token registry/.test(await text()) && /Coinbase/.test(await text()) && /\d+ ms/.test(await text()), 30_000))
  check('coin data: Circle reachability is part of the check', /Circle passkey service/.test(await text()))
  await s.shot('verify-admin-markets')

  // ---- Logs: wallet events are filterable there too
  await nav('Logs and audit')
  await clickText('Agent events')
  check('logs: wallet events can be seen in the event list', await until(async () => /Wallet/.test(await text()), 10_000))

  // ---- Overview still loads with the new fields
  await nav('Overview')
  check('overview still loads', await until(async () => /requests/i.test(await text()) && /memory/i.test(await text()), 20_000))
  check('overview has the wallets and coin data tiles', await until(async () => /wallets and coin data/i.test(await text()) && /passkey steps/i.test(await text()) && /dexscreener/i.test(await text()), 10_000))
  const clicked = await clickText('Run self-test')
  check('the self-test runs', clicked && (await until(async () => /Self-test (passed|found problems)/.test(await text()), 60_000)))
  const st = await text()
  check('the self-test includes the coin data check', /Coin data \(Arc pools\)/.test(st), st.slice(st.indexOf('Self-test'), st.indexOf('Self-test') + 200))
} catch (e) {
  console.log('FAIL  script error:', e instanceof Error ? e.message : e)
  failures++
} finally {
  await s.close()
}
console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
