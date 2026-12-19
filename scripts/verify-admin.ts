/**
 * Browser check of the admin gate against a running stack (docker-compose.local.yml on http://localhost:8080):
 *   1. a visitor with no wallet who opens #/admin is sent to the home page,
 *   2. a connected wallet that is not a platform admin gets the same sign-in card as any wallet (the server never says who is an
 *      admin, M3-3), signs, is refused with the generic line, and sees no admin screen and no Admin link,
 *   3. a platform admin wallet gets the sign-in card, signs one message, and opens the panel; the Admin link in the header appears
 *      once this browser has seen it sign in.
 * The admin wallet is the test wallet of scripts/social/session.ts (SOCIAL_SEED, default social-1); put its address in
 * PLATFORM_ADMIN_ADDRESSES for the stack. The non-admin wallet uses SOCIAL_SEED=nonadmin.
 *   SOCIAL_SEED=social-1 ~/.bun/bin/bun run scripts/verify-admin.ts admin
 *   SOCIAL_SEED=nonadmin ~/.bun/bin/bun run scripts/verify-admin.ts nonadmin
 *   ~/.bun/bin/bun run scripts/verify-admin.ts visitor
 */
import fs from 'node:fs'
import path from 'node:path'
import { openSession, wait } from './social/session'

const mode = process.argv[2] ?? 'admin'
const OUT = path.resolve('.scratch')
fs.mkdirSync(OUT, { recursive: true })
let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}

const s = await openSession(1440, 900, 1, { wallet: mode !== 'visitor' })
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const hash = async () => (await s.c.eval('location.hash')) as string
const shot = (n: string) => s.c.shot(path.join(OUT, `admin-${mode}-${n}.png`))
try {
  if (mode === 'visitor') {
    await s.c.eval(`location.hash = '#/admin'; true`)
    await s.go('#/admin', 3500)
    const t = await text()
    const h = await hash()
    await shot('after')
    check('visitor: sent away from #/admin', h !== '#/admin', h)
    check('visitor: no admin screen was shown', !/Admin sign-in|Contract controls|Fees and parameters|System|Keeper wallet/.test(t))
  } else if (mode === 'nonadmin') {
    await s.go('#/trade', 5000)
    check('nonadmin: no Admin link in the header', !/\bAdmin\b/.test(await text()))
    await s.go('#/admin', 4000)
    await shot('signin')
    check('nonadmin: sees the same sign-in card as any wallet', /Admin sign-in/.test(await text()))
    await s.click('Sign in with wallet')
    await wait(4000)
    const t = await text()
    await shot('refused')
    check('nonadmin: refused with the generic line', /could not be signed in to the admin/.test(t))
    check('nonadmin: no admin screen was shown', !/Contract controls|Fees and parameters|Run self-test|Keeper wallet/.test(t))
    await s.go('#/trade', 3000)
    check('nonadmin: still no Admin link in the header', !/\bAdmin\b/.test(await text()))
  } else {
    await s.go('#/trade', 5000)
    check('admin wallet: no Admin link before the first sign-in on this browser', !/\bAdmin\b/.test(await text()))
    await s.go('#/admin', 4000)
    let t = await text()
    await shot('signin')
    check('admin wallet: sees the sign-in card first', /Admin sign-in/.test(t))
    await s.click('Sign in with wallet')
    await wait(4000)
    t = await text()
    await shot('overview')
    check('admin wallet: signed in, the dashboard opens on the Overview', /Everything checked is working|thing(s)? need(s)? attention/.test(t) && /Run self-test/.test(t))
    await s.click('Workers')
    await wait(3000)
    t = await text()
    await shot('system')
    check('admin wallet: the Workers tab shows the infrastructure, keeper and indexer', /Infrastructure/.test(t) && /Keeper/.test(t) && /Indexer/.test(t))
    check('system: Redis connected', /Redis\s*Connected/.test(t))
    check('system: Postgres database ok', /Database\s*postgres/.test(t) && !/not reachable/.test(t))
    check('system: keeper running', /State\s*Running/.test(t))
    check('system: separate workers mode', /Separate workers/.test(t))
    await s.click('Restart')
    await wait(3500)
    t = await text()
    check('system: restart command accepted', /Restart sent|restarted/i.test(t))
    // Mainnet has its own workers. With no mainnet contract yet they idle, and testnet is unaffected.
    await s.click('Mainnet workers')
    await wait(3000)
    await shot('system-mainnet')
    t = await text()
    check('system: the mainnet pair is shown separately', /No order contract is set for this network yet|Order contract/.test(t))
    check('system: an unconfigured mainnet shows why it idles', /not configured|No worker reporting|Off|Stopped/.test(t))
    await s.click('Testnet workers')
    await wait(2500)
    check('system: testnet still running after looking at mainnet', /State\s*Running/.test(await text()))
    await s.click('Contract')
    await wait(3000)
    await shot('contract')
    t = await text()
    check('contract tab: a platform admin who is not the contract owner is told to connect the owner wallet', /Owner wallet required/.test(t) || /Order contract/.test(t))
    await s.click('Statistics')
    await wait(3500)
    await shot('platform')
    check('platform tab opens', /Total volume|indexer|Orders filled|Daily volume/i.test(await text()))
    // a reload keeps the session (it lives in Redis and sessionStorage)
    await s.c.eval('location.reload(); true')
    await wait(6000)
    check('reload keeps the admin signed in', /Admin/.test(await text()) && !/Admin sign-in/.test(await text()))
    await s.click('Sign out')
    await wait(2500)
    check('sign out returns to the sign-in card', /Admin sign-in/.test(await text()))
    await s.go('#/trade', 4000)
    check('admin wallet: the Admin link shows now that this browser has seen it sign in', /\bAdmin\b/.test(await text()))
  }
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
