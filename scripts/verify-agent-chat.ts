/**
 * Browser check of the Agent conversation with the test wallet against a running stack (API and web).
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-chat.ts
 * It checks, through the real UI: sign-in once, answers from live data (balance, trade history, fees as tables), the same
 * thread after leaving the page and coming back, after a full reload (loaded from the backend), "Load older messages" paging
 * 30 at a time, no delete controls, and the Bangla and Banglish replies. Needs the indexer running for the chain.
 */
import { trader, openSession, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 60_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(500)
  }
  return false
}

const s: Session = await openSession(1280, 900, 1)
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const say = async (message: string) => {
  await s.c.eval(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(message)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await wait(150)
  await s.c.eval(`document.querySelector('button[aria-label=Send]').click(); true`)
}
const count = async () => (await s.c.eval(`document.querySelectorAll('[role=log] > div').length`)) as number

try {
  await s.go('#/agent', 6000)
  check('the Agent page opens with the connected wallet shown', (await text()).includes(trader.address.slice(0, 6)))
  const signedIn = await until(async () => (await s.c.eval(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)) as boolean, 30_000)
  check('one wallet signature opens the conversation', signedIn)

  await say('balance')
  check('balance is answered from live data', await until(async () => /Account value/.test(await text()), 30_000))
  await say('history')
  const hist = await until(async () => /Your trades, newest first|No trades yet/.test(await text()), 30_000)
  check('trade history answers (table or an honest empty state)', hist)
  // The saved thread already holds answers from earlier runs, so wait for a NEW table, not for words that are already on the page.
  const tablesBefore = (await s.c.eval(`document.querySelectorAll('[role=log] table').length`)) as number
  await say('fees')
  check('fees answer with a fee table or an honest empty state', await until(async () => ((await s.c.eval(`document.querySelectorAll('[role=log] table').length`)) as number) > tablesBefore || /No trades yet/.test(await text()), 30_000))
  const hasTable = (await s.c.eval(`document.querySelectorAll('[role=log] table').length`)) as number
  console.log('  tables on the page:', hasTable)
  if (hasTable > 0) {
    const head = (await s.c.eval(`[...document.querySelectorAll('[role=log] table')].pop().innerText`)) as string
    check('the fee table has protocol, flat and gas columns', /Protocol fee/.test(head) && /Flat fee/.test(head) && /Gas/.test(head))
  }

  const bnBefore = (await s.c.eval(`document.body.innerText.split('অ্যাকাউন্টের মূল্য').length - 1`)) as number
  await say('আমার ব্যালেন্স দেখাও')
  check('a Bangla request is answered with the same live data', await until(async () => ((await s.c.eval(`document.body.innerText.split('অ্যাকাউন্টের মূল্য').length - 1`)) as number) === bnBefore + 1, 30_000))
  await say('amar order gulo dekhao')
  check('a Banglish request is understood (orders or the empty-state sentence in Banglish)', await until(async () => /Order #|open order ba DCA plan nei/.test(await text()), 30_000))

  const before = await count()
  await s.go('#/trade', 4000)
  await s.go('#/agent', 2500)
  check('leaving for Trade and coming back keeps the conversation (no reload)', (await count()) >= before - 1 && /আমার ব্যালেন্স দেখাও/.test(await text()), `${before} -> ${await count()}`)

  // Fill the thread past one page through the API with the session token, then reload.
  const token = (await s.c.eval(`Object.values(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2')))[0].token`)) as string
  const posted = (await s.c.eval(`(async () => { let ok = 0; for (let b = 0; b < 4; b++) { const messages = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'agent' : 'user', content: 'filler ' + (b * 20 + i) })); const r = await fetch('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + ${JSON.stringify(token)}, 'content-type': 'application/json' }, body: JSON.stringify({ messages }) }); if (r.ok) ok += 1 } return ok })()`)) as number
  check('80 more messages saved through the API', posted === 4)

  await s.c.eval('location.reload(); true')
  await wait(7000)
  const shown = await count()
  const hasOlder = /Load older messages/.test(await text())
  check('after a full reload the newest 30 messages load, with a button for older ones', hasOlder && shown >= 28 && shown <= 33, `${shown} rows`)
  // The saved sign-in is reused: the reload did not ask the wallet to sign again (no new challenge was requested).
  check('after a reload there is no second signature request', ((await s.c.eval(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/auth/user/challenge')).length`)) as number) === 0)
  await s.click('Load older messages')
  await wait(1500)
  const more = await count()
  check('one click adds 30 older messages', more - shown >= 28 && more - shown <= 32, `${shown} -> ${more}`)

  // The Fees and gas tab on Trade reads one server page at a time and has Previous, Page X of Y and Next.
  await s.go('#/trade', 6000)
  await s.click('Fees and gas')
  const feeTab = await until(async () => /Protocol fee/.test(await text()) || /No fees yet/.test(await text()), 30_000)
  check('Trade has a Fees and gas tab backed by the paged history', feeTab)
  const pager = (await s.c.eval(`(document.querySelector('nav[aria-label="Page controls"]')?.innerText ?? '')`)) as string
  console.log('  pager:', pager.replace(/s+/g, ' '))
  if (pager) {
    check('the pager shows Page X of Y', /Page 1 of d+/.test(pager))
    await s.c.eval(`[...document.querySelectorAll('nav[aria-label="Page controls"] button')].find((b) => b.textContent.trim() === 'Next').click(); true`)
    check('Next moves to page 2', await until(async () => /Page 2 of/.test(await text()), 20_000))
  }
  const deleteControls = (await s.c.eval(`[...document.querySelectorAll('button,a')].filter((b) => /delete|clear|new chat|new session|remove/i.test(b.textContent + (b.getAttribute('aria-label') ?? ''))).length`)) as number
  check('no delete, clear or new-session control anywhere on the page', deleteControls === 0)
  await s.shot('verify-agent-chat')
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
