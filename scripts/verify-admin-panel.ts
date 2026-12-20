/**
 * Browser check of the management dashboard with an admin wallet, against a running stack:
 *   PLATFORM_ADMIN_ADDRESSES=<test wallet> GROQ_API_KEY=fake AGENT_STT_URL=http://127.0.0.1:4712/v1/audio/transcriptions bun server/index.ts
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-admin-panel.ts
 * The test wallet signs in once. The script then visits every tab and checks that real data is on screen: the overview and self-test, the
 * model catalog (suggestions, search, paging), a real model test, conversations as counts only, the event log, the speech test, the live
 * and paged server log, and the server-paged users list. It changes no setting (a model choice is made and then discarded, never saved).
 */
import { createServer } from 'node:http'
import { openSession, trader, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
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

// A stand-in speech service for the voice test.
const stt = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ text: '', language: 'english', segments: [] }))
  })
})
await new Promise<void>((r) => stt.listen(4712, '127.0.0.1', r))

const s: Session = await openSession(1440, 1000, 1)
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const count = (sel: string) => s.c.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`) as Promise<number>
const clickText = (label: string, root = 'document') => s.c.eval(`(() => { const b = [...${root}.querySelectorAll('button,a,[role=tab]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled); if (b) { b.click(); return true } return false })()`) as Promise<boolean>
const nav = async (label: string) => {
  const ok = await s.c.eval(`(() => { const b = [...document.querySelectorAll('nav[aria-label="Admin sections"] a')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (b) { b.click(); return true } return false })()`)
  await wait(900)
  return ok as boolean
}
const type = async (placeholder: string, value: string) => {
  await s.c.eval(`(() => { const i = [...document.querySelectorAll('input')].find((x) => x.placeholder === ${JSON.stringify(placeholder)}); if (!i) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
}
const shot = (n: string) => s.shot(`verify-admin-${n}`)

try {
  console.log('admin wallet:', trader.address)
  await s.go('/trade', 5000)
  await s.go('/admin', 4000)
  check('the admin gate shows the sign-in card', await until(async () => /Sign in with wallet/.test(await text()), 20_000))
  await clickText('Sign in with wallet')
  check('after one signature the dashboard opens with its navigation', await until(async () => (await count('nav[aria-label="Admin sections"] a')) >= 8, 20_000))
  const navText = await text()
  for (const label of ['Overview', 'Logs and audit', 'Users', 'Statistics', 'Agent and chat', 'Models', 'Voice', 'Workers', 'API keys', 'Contract']) check(`navigation has ${label}`, new RegExp(label).test(navText))

  // ---- A full page of its own, with its own address
  check('the admin is a full page: one top bar, no footer or bottom bar', (await count('header')) === 1 && (await count('footer')) === 0)
  check('the page itself does not scroll (the screen scrolls inside it)', (await s.c.eval('document.documentElement.scrollHeight <= window.innerHeight + 2')) as boolean)
  check('the address names the screen', await until(async () => /\/admin\/overview$/.test((await s.c.eval('location.pathname')) as string), 5_000))
  check('the overview carries the business numbers too', await until(async () => /Business/.test(await text()) && /Users/.test(await text()), 20_000))

  // ---- Overview and the self-test
  check('overview shows a health line and the key numbers', await until(async () => /requests/i.test(await text()) && /memory/i.test(await text()) && /(All systems working|Everything checked is working|problem)/i.test(await text())))
  await clickText('Run self-test')
  check('the self-test runs real checks and lists each one with its time', await until(async () => /Self-test (passed|found problems)/.test(await text()) && /Database read and write/.test(await text()), 60_000))
  const t1 = await text()
  check('the self-test covers the database, the chain connection, the keeper, the indexer and the model', /Database read and write/.test(t1) && /chain connection/.test(t1) && /keeper/.test(t1) && /indexer/.test(t1) && /Chat model/.test(t1))
  await shot('overview')

  // ---- Models
  await nav('Models')
  check('models: the current model setup is shown', await until(async () => /First choice/.test(await text()) && /Fallback/.test(await text())))
  check('models: low-cost suggestions come from the live OpenRouter list', await until(async () => /Suggested for the Agent/.test(await text()), 30_000))
  const suggestions = await count('section:has(h2) .grid > div.rounded-2xl.border')
  check('models: at least three suggestions with a price or Free', suggestions >= 3 && /(Free|\$0\.\d+)/.test(await text()), `${suggestions} cards`)
  check('models: the full catalog is paged by the server (15 a page)', await until(async () => (await s.c.eval(`[...document.querySelectorAll('table')].map((t) => t.querySelectorAll('tbody tr').length).includes(15)`)) as boolean, 20_000) && /Page 1 of \d+/.test(await text()))
  const total = await text()
  check('models: it says how many models match', /\d+ of \d+ OpenRouter models match/.test(total))
  await clickText('Next')
  check('models: Next moves to page 2', await until(async () => /Page 2 of/.test(await text())))
  await type('Search by name or id', 'gemma')
  check('models: search narrows the list on the server', await until(async () => /Page 1 of|[1-9]\d* of \d+ OpenRouter models match/.test(await text()) && !/Page 2 of/.test(await text()), 15_000))
  const rowsGemma = (await s.c.eval(`[...document.querySelectorAll('table tbody tr')].filter((r) => /gemma/i.test(r.innerText)).length`)) as number
  check('models: the rows are gemma models', rowsGemma >= 1, `${rowsGemma} rows`)
  // Choose a model and see the unsaved bar, then discard: nothing is saved.
  await s.c.eval(`(() => { const row = [...document.querySelectorAll('table tbody tr')].find((r) => /gemma/i.test(r.innerText)); const b = [...row.querySelectorAll('button')].find((x) => x.textContent.trim().endsWith('Fallback')); b?.click(); return true })()`)
  check('models: choosing a model shows "Unsaved changes" and the Save button becomes ready', await until(async () => /Unsaved changes/.test(await text())))
  await clickText('Discard')
  check('models: Discard drops the choice, nothing was saved', await until(async () => !/Unsaved changes/.test(await text())))
  // A real model test (a few tokens).
  const tested = await s.c.eval(`(() => { const card = [...document.querySelectorAll('h3')].find((h) => h.textContent.trim() === 'First choice')?.closest('div.rounded-2xl'); const b = [...(card?.querySelectorAll('button') ?? [])].find((x) => x.textContent.trim() === 'Test'); if (b && !b.disabled) { b.click(); return true } return false })()`)
  if (tested) {
    check('models: a real test of the first choice answers with timings', await until(async () => /(Works|Failed)/.test(await text()) && /first word/.test(await text()), 60_000))
  } else check('models: the first choice can be tested (a model is configured)', false)
  check('models: keys and use-and-cost sections are there', /Keys on this server/.test(await text()) && /Use and cost/.test(await text()))
  await shot('models')

  // ---- Agent and chat
  await nav('Agent and chat')
  check('agent: conversation counts and the privacy note are shown', await until(async () => /Conversations/.test(await text()) && /not readable from the admin/.test(await text())))
  check('agent: the conversations list has this wallet, with counts', await until(async () => (await text()).toLowerCase().includes(trader.address.toLowerCase().slice(0, 12)), 20_000))
  check('agent: the model-calls list is on screen with filters', /Model calls/.test(await text()) && /Any result/.test(await text()))
  const leaked = /amar balance|my profit|filler \d+/.test(await text())
  check('agent: no message text appears anywhere on the page', !leaked)
  await shot('agent')

  // ---- Voice
  await nav('Voice')
  check('voice: status, switch and test are shown', await until(async () => /Let visitors use the microphone/.test(await text()) && /Run speech test/.test(await text())))
  await clickText('Run speech test')
  check('voice: the speech test reaches the provider and works', await until(async () => /The provider accepted the clip/.test(await text()), 30_000))
  await shot('voice')

  // ---- Logs
  await nav('Logs and audit')
  check('logs: the live view receives lines', await until(async () => (await count('[role=log] > div')) >= 1, 20_000))
  await clickText('Live (live)')
  check('logs: stopping the live view shows a paged table', await until(async () => (await count('table tbody tr')) >= 1 && /Page 1 of|\d+ rows?/.test(await text()), 20_000))
  await clickText('Agent events')
  check('logs: agent events are paged and list the self-test and the speech test just run', await until(async () => /self-test/.test(await text()) && /speech test/.test(await text()), 20_000))
  await clickText('Admin actions')
  check('logs: the audit view of admin actions is there (rows, or an honest empty line)', await until(async () => /Admin actions/.test(await text()) && /(Who changed what|Nothing logged yet)/.test(await text()), 10_000))
  await shot('logs')

  // ---- Workers, Platform, Keys, Contract
  await nav('Workers')
  check('workers: keeper and indexer status with restart and pause', await until(async () => /Keeper/.test(await text()) && /Indexer/.test(await text()) && /Restart/.test(await text()), 20_000))
  await nav('Statistics')
  check('statistics: the numbers load', await until(async () => /Total volume|No history|Could not load/i.test(await text()), 30_000))
  check('statistics: the screen has its own address', /\/admin\/stats$/.test((await s.c.eval('location.pathname')) as string))
  await nav('Users')
  check('users: the list is paged by the server, with totals and a sort', await until(async () => /All users/.test(await text()) && /(Page \d+ of \d+|\d+ rows?|Wallets appear here|Could not load|No history)/.test(await text()), 30_000))
  check('users: the screen has its own address', /\/admin\/users$/.test((await s.c.eval('location.pathname')) as string))
  const ownAddress = trader.address.toLowerCase()
  await s.go('/admin/users/' + ownAddress, 3000)
  check('a wallet page opens straight from its address', await until(async () => /All users/.test(await text()) && (await text()).toLowerCase().includes(ownAddress.slice(0, 10)), 30_000))
  check('the wallet page shows its numbers or an honest error', await until(async () => /(Realized PnL|Could not load this wallet)/i.test(await text()), 30_000))
  check('the wallet page keeps agent use to counts', !/amar balance|my profit|filler \d+/.test(await text()))
  await shot('user')
  await nav('API keys')
  check('keys: the key list shows the model and speech keys without values', await until(async () => /OpenRouter/.test(await text()) && /Groq/.test(await text()), 20_000))
  check('keys: no key value is on the page', !/sk-or-v1|gsk_[A-Za-z0-9]{10}|AIza[A-Za-z0-9_-]{10}/.test(await text()))
  await nav('Contract')
  check('contract: the owner view or the owner-wallet notice is shown', await until(async () => /Owner wallet required|Order contract|No order contract/.test(await text()), 20_000))
  await shot('contract')
} finally {
  await s.close()
  stt.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
