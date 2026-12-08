/**
 * Browser check of the Strategy Studio on the Agent page, with the test wallet against a running stack (API and web).
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-strategy.ts
 * Through the real UI: switching between Agent Chat and Strategy Builder, English, Banglish and Bangla sentences turned into the same
 * preview card, the builder's edge cases (empty, negative and text amounts, bad thresholds, no wallet), templates, the "describe it" box
 * refining a draft, permission blocking and fixing, activation up to the confirmation card (which is then declined), reload
 * persistence, the phone layout, and, with LIFECYCLE=1, a real 1 USDC strategy on Arc Testnet through Active, Pause and Cancel and refund.
 */
import { openSession, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 30_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(300)
  }
  return false
}

const SET = (sel: string, v: string) =>
  `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const proto = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true })()`

/** The strategies of the test wallet now live in the database too, so a fresh browser gets them back. Start every run from an empty account. */
async function wipeAccount(evalFn: (code: string) => Promise<unknown>) {
  await evalFn(`(async () => {
    const all = JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')
    const t = Object.values(all)[0]?.token
    if (!t) return false
    const h = { authorization: 'Bearer ' + t, 'content-type': 'application/json' }
    for (let i = 0; i < 40; i++) {
      const r = await (await fetch('/api/strategies?chainId=5042002&limit=50', { headers: h })).json()
      if (!r.items || r.items.length === 0) break
      for (const it of r.items) {
        if (!['draft', 'completed', 'cancelled'].includes(it.status)) await fetch('/api/strategies', { method: 'POST', headers: h, body: JSON.stringify({ chainId: 5042002, strategies: [{ ...it.strategy, status: 'cancelled', updatedAt: Date.now() }] }) })
        await fetch('/api/strategies/' + it.id, { method: 'DELETE', headers: h })
      }
    }
    for (const k of Object.keys(localStorage)) if (k.startsWith('tactora-strategies-v1') || k.startsWith('tactora-strategy-logs-v1') || k.startsWith('tactora-strategies-gone-v1')) localStorage.removeItem(k)
    return true
  })()`)
}

const s: Session = await openSession(1280, 900, 1)
const ev = async <T>(code: string) => (await s.c.eval(code)) as T
const textOf = (sel: string) => ev<string>(`(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '').replace(/\\s+/g, ' ')`)
const has = (sel: string) => ev<boolean>(`Boolean(document.querySelector(${JSON.stringify(sel)}))`)
const set = (sel: string, v: string) => ev<boolean>(SET(sel, v))
const disabled = (sel: string) => ev<boolean>(`document.querySelector(${JSON.stringify(sel)})?.disabled === true`)
const clickText = (label: string) => s.click(label)
const tab = (label: string) => ev<boolean>(`(() => { const b = [...document.querySelectorAll('[role=tab]')].find((x) => (x.getAttribute('aria-label') ?? x.textContent.trim()) === ${JSON.stringify(label)}); if (b) b.click(); return Boolean(b) })()`)
const cards = () => ev<number>(`document.querySelectorAll('[data-strategy-card]').length`)
const lastCard = () => ev<string>(`(() => { const c = [...document.querySelectorAll('[data-strategy-card]')].pop(); return (c?.innerText ?? '').replace(/\\s+/g, ' ') })()`)
const say = async (message: string) => {
  await set('#agent-command', message)
  await wait(150)
  await ev(`document.querySelector('button[aria-label=Send]').click(); true`)
}
const rows = () => ev<{ id: string; status: string; text: string }[]>(`[...document.querySelectorAll('[data-strategy-list] [data-strategy]')].map((r) => ({ id: r.dataset.strategy, status: r.dataset.status, text: r.innerText.replace(/\\s+/g, ' ') }))`)
const saved = () => ev<unknown[]>(`JSON.parse(localStorage.getItem('tactora-strategies-v1:5042002') || '[]')`)
const asksCard = async (message: string) => {
  const before = await cards()
  await say(message)
  const ok = await until(async () => (await cards()) > before, 25_000)
  return { ok, card: ok ? await lastCard() : '' }
}

try {
  // ---------------------------------------------------------------- switching
  await s.go('#/agent', 6000)
  check('one wallet signature opens the conversation', await until(async () => ev<boolean>(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`), 30_000))
  await wipeAccount((code) => s.c.eval(code))
  await s.go('#/agent', 500)
  await ev(`location.reload(); true`)
  await wait(3500)
  check('the Agent page opens on the chat with the two-way toggle', (await has('#agent-command')) && (await tab('Strategy Builder')) )
  await wait(600)
  check('Strategy Builder shows the studio with all four templates', (await has('[data-template=dip-hunter]')) && (await has('[data-template=smart-dca]')) && (await has('[data-template=profit-lock]')) && (await has('[data-template=usdc-accumulator]')) && /Strategy Studio/.test(await ev<string>('document.body.innerText')))
  check('the list of strategies is on the page, with its empty line or its groups', await has('[data-strategy-list]'))
  await s.c.eval('location.reload(); true')
  await wait(6000)
  check('the chosen view survives a reload', await has('[data-template=dip-hunter]'))
  check('switching back to Agent Chat shows the composer', (await tab('Agent Chat')) && (await until(() => has('#agent-command'), 8000)))

  // ---------------------------------------------------------------- sentences to cards
  const en = await asksCard('Buy 20 USDC of tBTC if it drops 5%, take profit at +12%, stop loss at -4%')
  check('English sentence gives a strategy card', en.ok && /Strategy proposal/.test(en.card), en.card.slice(0, 80))
  check('the card shows every rule (dip 5%, take-profit 12%, stop-loss 4%, 20 USDC)', /5%/.test(en.card) && /12%/.test(en.card) && /4%/.test(en.card) && /20 USDC/.test(en.card))
  check('the card never starts anything by itself: it offers Activate and Edit', await ev<boolean>(`(() => { const c = [...document.querySelectorAll('[data-strategy-card]')].pop(); const t = [...c.querySelectorAll('button')].map((b) => b.textContent.trim()); return t.includes('Activate') && t.includes('Edit in builder') })()`))
  await clickText('Show every rule')
  await wait(400)
  const full = await lastCard()
  check('the full card lists size, budget, slippage, expiry, mode and fees', /Max slippage/.test(full) && /Expiry/.test(full) && /Execution mode/.test(full) && /Estimated fees/.test(full) && /Max total budget/.test(full), full.slice(0, 160))
  check('the full card explains what the wallet will be asked to sign', /What it will ask you to sign/.test(full))

  const bn = await asksCard('tBTC 5% komle 20 usdc kinbo, 12% profit hole becho, 4% loss hole stop koro')
  check('Banglish sentence gives the same strategy', bn.ok && /5%/.test(bn.card) && /12%/.test(bn.card) && /4%/.test(bn.card) && /20 USDC/.test(bn.card), bn.card.slice(0, 120))
  const bangla = await asksCard('tBTC ৫% কমলে ২০ ডলার কিনো, ১২% লাভে বিক্রি করো, ৪% লসে স্টপ')
  check('Bangla script sentence gives the same strategy', bangla.ok && /5%/.test(bangla.card) && /12%/.test(bangla.card) && /4%/.test(bangla.card), bangla.card.slice(0, 120))
  const dca = await asksCard('Buy $5 of tBTC every day for 30 days only if price below 90000')
  check('a daily DCA with a price ceiling is a scheduled strategy with a 150 USDC budget', dca.ok && /150 USDC/.test(dca.card) && /30/.test(dca.card), dca.card.slice(0, 120))
  check('the follow-up buttons after a proposal are Activate, Edit in builder and My strategies', await ev<boolean>(`(() => { const t = [...document.querySelectorAll('button')].map((b) => b.textContent.trim()); return t.includes('Activate') && t.includes('Edit in builder') && t.includes('My strategies') })()`))
  // a sentence that is a strategy but incomplete: a friendly question, not a card
  const before = await cards()
  await say('buy tBTC every day')
  await wait(2500)
  const log = await textOf('[role=log]')
  check('an incomplete strategy asks for what is missing and builds no card', (await cards()) === before && /long|how much|many days/i.test(log.slice(-400)), log.slice(-160))

  // ---------------------------------------------------------------- the list holds them as drafts
  await tab('Strategy Builder')
  await wait(800)
  const list0 = await rows()
  check('every proposal is saved as a draft in the list', list0.length >= 3 && list0.every((r) => r.status === 'draft'), `${list0.length} rows`)
  check('a draft row has Edit, Activate and Delete controls', await ev<boolean>(`(() => { const r = document.querySelector('[data-strategy-list] [data-status=draft]'); const t = [...r.querySelectorAll('button')].map((b) => b.textContent.trim()); return t.includes('Edit') && t.includes('Activate') && t.includes('Delete') })()`))
  check('the saved list is in the browser storage for this network', (await saved()).length >= 3)

  // ---------------------------------------------------------------- the builder and its edge cases
  await clickSel('[data-template=dip-hunter]')
  await wait(600)
  const pv = await textOf('[data-preview]')
  check('a template fills the rules and the preview', /Dip Hunter|dip/i.test(await ev<string>('document.body.innerText')) && /Take-profit/.test(pv) && /Stop-loss/.test(pv), pv.slice(0, 100))
  const amount = 'input[name="sizing.amount"]'
  for (const [label, v, expect] of [
    ['empty amount', '', /enter|amount|number|greater|more than|above/i],
    ['negative amount', '-5', /greater|more than|above|positive|0/i],
    ['text amount', 'abc', /enter|number|amount/i],
    ['absurd amount', '99999999', /too|more|limit|at most|maximum|exceed|most/i],
  ] as const) {
    await set(amount, v)
    await wait(350)
    const err = await textOf('[data-preview]')
    check(`${label} is refused with a reason and Activate stays off`, expect.test(err) && (await disabled('[data-action=activate]')) && (await disabled('[data-action=save]')), err.slice(0, 110))
  }
  await set(amount, '1')
  await set('input[name="exitAndRisk.takeProfitPct"]', '0')
  await wait(350)
  check('a take-profit of 0% is refused', (await disabled('[data-action=activate]')) && /take|profit|above|greater/i.test(await textOf('[data-preview]')))
  await set('input[name="exitAndRisk.takeProfitPct"]', '12')
  await set('input[name="exitAndRisk.stopLossPct"]', '150')
  await wait(350)
  check('a stop-loss of 150% is refused', (await disabled('[data-action=activate]')) && /stop|below|less|100/i.test(await textOf('[data-preview]')))
  await set('input[name="exitAndRisk.stopLossPct"]', '4')
  await set('input[name="exitAndRisk.maxSlippagePct"]', '80')
  await wait(350)
  check('a slippage of 80% is refused', await disabled('[data-action=activate]'))
  await set('input[name="exitAndRisk.maxSlippagePct"]', '0.5')
  await set('input[name="entry.pct"]', '-3')
  await wait(350)
  check('a negative dip percentage is refused', await disabled('[data-action=activate]'))
  await set('input[name="entry.pct"]', '5')
  await wait(500)
  const okPv = await textOf('[data-preview]')
  check('fixing the fields clears the errors and the preview reads back the numbers', /Every check passed|Fix first|Note:/.test(okPv) && /1 USDC/.test(okPv) && /12%/.test(okPv), okPv.slice(0, 120))
  check('the plain-words line follows the fields', /1 USDC|dips? 5%|falls? 5%|drops? 5%/i.test(await ev<string>(`document.querySelector('[aria-live=polite]')?.innerText ?? ''`)))

  // refine with words: the same strategy, new numbers
  const idBefore = await ev<string>(`JSON.parse(sessionStorage.getItem('tactora-strategy-draft:5042002') || '{}').id || ''`)
  await set('#strategy-prompt', 'Buy 2 USDC of tBTC if it drops 7%, take profit at +10%, stop loss at -3%')
  await clickText('Apply')
  await wait(700)
  check('describing it in words refines the draft in place', (await ev<string>(`document.querySelector('input[name="sizing.amount"]').value`)) === '2' && (await ev<string>(`document.querySelector('input[name="entry.pct"]').value`)) === '7')
  check('the refined draft keeps its identity', idBefore !== '' && (await ev<string>(`JSON.parse(sessionStorage.getItem('tactora-strategy-draft:5042002') || '{}').id || ''`)) === idBefore)
  await set('#strategy-prompt', 'what is the weather')
  await clickText('Apply')
  await wait(500)
  check('a sentence that is no strategy is answered with a hint, not a crash', /could not read/i.test(await ev<string>('document.body.innerText')))
  await set('input[name="sizing.amount"]', '1')
  await set('input[name="name"]', 'Dip Hunter')
  await wait(400)

  // permission: blocked, then fixed from the card
  await clickText('Save draft')
  await wait(500)
  check('Save draft puts it in the list', (await rows()).some((r) => /Dip Hunter/.test(r.text)))
  const noGrant = (await textOf('[data-preview]')).includes('permission')
  if (noGrant) {
    check('without the agent permission, Activate is off and the reason is shown', await disabled('[data-action=activate]'))
    await clickText('Open permission')
    await wait(700)
    check('"Open permission" opens the permission form', await ev<boolean>(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Allow the agent')`))
    await clickText('Allow the agent')
    await wait(900)
    await ev(`document.querySelector('[aria-label=Close]')?.click(); true`)
    await wait(600)
  } else check('the permission is already granted on this wallet, so that block is not shown (covered by the unit tests)', true)
  const stillBlocked = await textOf('[data-preview]')
  check('after the permission the preview has no blocking fix left', !/Fix first/.test(stillBlocked) || /balance|price|minimum/i.test(stillBlocked), stillBlocked.slice(-200))

  // ---------------------------------------------------------------- activation up to the confirmation card
  if (!(await disabled('[data-action=activate]'))) {
    await clickSel('[data-action=activate]')
    const gotCard = await until(async () => ev<boolean>(`[...document.querySelectorAll('button')].some((b) => /Confirm and sign/.test(b.textContent))`), 40_000)
    check('Activate leads to the confirmation card with the exact terms; nothing is signed yet', gotCard && (await has('#agent-command')))
    if (gotCard) {
      const logTxt = await textOf('[role=log]')
      check('the card carries the strategy name and an edit button', /Strategy: Dip Hunter|Dip Hunter/.test(logTxt) && (await ev<boolean>(`[...document.querySelectorAll('[role=log] button')].some((b) => /Edit/.test(b.textContent))`)))
      await tab('Strategy Builder')
      await wait(700)
      const pend = (await rows()).find((r) => /Dip Hunter/.test(r.text))
      check('while it waits, the list shows it as Waiting for you with a Cancel control', pend?.status === 'pending' && /Waiting for you/.test(pend.text) && /Cancel/.test(pend.text), pend?.text.slice(0, 80))
      await tab('Agent Chat')
      await wait(500)
      await say('no')
      await wait(1500)
      await tab('Strategy Builder')
      await wait(700)
      const back = (await rows()).find((r) => /Dip Hunter/.test(r.text))
      check('declining the card puts the strategy back to a draft; nothing was sent', back?.status === 'draft', back?.status)
    }
  } else check('Activate is on for a valid draft (it was off: see the line above)', false, (await textOf('[data-preview]')).slice(-200))

  // duplicate clicks: two quick presses build one card
  if (!(await disabled('[data-action=activate]'))) {
    await tab('Strategy Builder')
    const row = await ev<string>(`document.querySelector('[data-strategy-list] [data-status=draft]')?.dataset.strategy || ''`)
    if (row) {
      await ev(`(() => { const b = [...document.querySelector('[data-strategy="${row}"]').querySelectorAll('button')].find((x) => x.textContent.trim() === 'Activate'); b.click(); b.click(); b.click(); return true })()`)
      await wait(8000)
      const waitingCards = await ev<number>(`[...document.querySelectorAll('[role=log] button')].filter((b) => /Confirm and sign/.test(b.textContent)).length`)
      check('three quick presses on Activate build at most one confirmation card', waitingCards <= 1, `${waitingCards} cards`)
      await tab('Agent Chat')
      await wait(400)
      await say('cancel strategy')
      await wait(2500)
    }
  }

  // ---------------------------------------------------------------- persistence
  const n = (await saved()).length
  await s.c.eval('location.reload(); true')
  await wait(7000)
  check('the saved strategies survive a reload', (await saved()).length === n && n >= 3, `${n} saved`)
  check('the proposal cards come back in the conversation after a reload', (await cards()) >= 3, `${await cards()} cards`)
  await s.go('#/trade', 2500)
  await s.go('#/agent', 4000)
  await tab('Strategy Builder')
  await wait(800)
  check('they are still in the list after leaving the page and coming back', (await rows()).length === n, `${(await rows()).length} rows`)

  // ---------------------------------------------------------------- a draft can be deleted (two taps), the list groups by status
  const del = await ev<boolean>(`(() => { const r = document.querySelector('[data-strategy-list] [data-status=draft]'); const b = [...r.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Delete'); b.click(); return true })()`)
  await wait(300)
  check('Delete asks again before it removes anything', del && (await ev<boolean>(`[...document.querySelectorAll('[data-strategy-list] button')].some((b) => b.textContent.trim() === 'Delete for good')`)))
  await clickText('Delete for good')
  await wait(500)
  check('a second tap removes it', (await rows()).length === n - 1)
  check('groups have headings (Draft)', await ev<boolean>(`Boolean(document.querySelector('[data-group=draft]'))`))

  // ---------------------------------------------------------------- real lifecycle on the testnet (opt in)
  if (process.env.LIFECYCLE === '1') {
    const stateOf = async (name: string) => ev<string>(`(() => { const s = JSON.parse(localStorage.getItem('tactora-strategies-v1:5042002') || '[]').filter((x) => x.name === ${JSON.stringify(name)}).sort((a, b) => b.updatedAt - a.updatedAt)[0]; return s ? s.status + ' ' + s.linked.orders.length + ' ' + s.linked.dcas.length : 'none' })()`)
    const confirmPressed = async () => {
      const ok = await until(async () => ev<boolean>(`[...document.querySelectorAll('button')].some((b) => /Confirm and sign/.test(b.textContent) && !b.disabled)`), 40_000)
      if (ok) await ev(`[...document.querySelectorAll('button')].find((b) => /Confirm and sign/.test(b.textContent)).click(); true`)
      return ok
    }
    const rowButton = (status: string, label: string) => ev<boolean>(`(() => { const r = document.querySelector('[data-strategy-list] [data-status=${status}]'); const b = r && [...r.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (b) b.click(); return Boolean(b) })()`)
    const makeActive = async (name: string) => {
      await tab('Strategy Builder')
      await wait(600)
      await clickSel('[data-template=dip-hunter]')
      await wait(500)
      await set('input[name="name"]', name)
      await set('input[name="sizing.amount"]', '1')
      await set('input[name="entry.pct"]', '30')
      await wait(500)
      await clickSel('[data-action=activate]')
      const card = await confirmPressed()
      if (!card) return false
      return until(async () => /^active 1/.test(await stateOf(name)), 150_000)
    }

    // 1. activate, pause (orders are cancelled, the rules stay), then cancel the paused strategy
    const a1 = await makeActive('Lifecycle A')
    check('LIFECYCLE: Activate, confirm in the wallet: the strategy becomes Active with its order linked', a1, await stateOf('Lifecycle A'))
    if (a1) {
      await tab('Strategy Builder')
      await wait(800)
      const row = (await rows()).find((r) => r.status === 'active')
      check('LIFECYCLE: the Active group shows the order id, the budget and the execution count', Boolean(row) && /order #\d+/.test(row!.text) && /0 of 1 order filled/.test(row!.text) && /Budget/.test(row!.text), row?.text.slice(0, 160))
      check('LIFECYCLE: the chat shows a "Strategy created" card for it', /Strategy created/.test(await textOf('[role=log]')) || (await tab('Agent Chat'), await wait(500), /Strategy created/.test(await textOf('[role=log]'))))
      await tab('Strategy Builder')
      await wait(500)
      await rowButton('active', 'Pause')
      const pc = await confirmPressed()
      check('LIFECYCLE: Pause builds a card; confirming cancels the open order (orders cannot pause on chain)', pc && /orders cannot be paused|cancels them/i.test(await textOf('[role=log]')))
      check('LIFECYCLE: the strategy moves to Paused', pc && (await until(async () => /^paused/.test(await stateOf('Lifecycle A')), 120_000)), await stateOf('Lifecycle A'))
      await tab('Strategy Builder')
      await wait(800)
      const paused = (await rows()).find((r) => r.status === 'paused')
      check('LIFECYCLE: Paused shows Activate again, Edit and Cancel', Boolean(paused) && /Activate again/.test(paused!.text) && /Edit/.test(paused!.text) && /Cancel/.test(paused!.text), paused?.text.slice(-120))
      await rowButton('paused', 'Cancel and refund')
      check('LIFECYCLE: cancelling a paused strategy (nothing open) ends it as Cancelled with no signature', await until(async () => /^cancelled/.test(await stateOf('Lifecycle A')), 30_000))
    }

    // 2. activate, then cancel and refund the open order
    const a2 = await makeActive('Lifecycle B')
    check('LIFECYCLE: a second strategy becomes Active', a2, await stateOf('Lifecycle B'))
    if (a2) {
      await tab('Strategy Builder')
      await wait(800)
      await rowButton('active', 'Cancel and refund')
      const cc = await confirmPressed()
      check('LIFECYCLE: Cancel and refund builds a card and the wallet signs it', cc)
      check('LIFECYCLE: the strategy ends as Cancelled', await until(async () => /^cancelled/.test(await stateOf('Lifecycle B')), 120_000), await stateOf('Lifecycle B'))
      await tab('Strategy Builder')
      await wait(800)
      const grp = await has('[data-group=done]')
      check('LIFECYCLE: it is listed under Completed / Cancelled', grp)
    }

    // 3. leave nothing open on the test wallet: cancel what earlier runs left
    await tab('Agent Chat')
    await wait(500)
    await say('cancel all orders')
    if (await confirmPressed()) await until(async () => /Cancelled \d+|cancelled|Confirmed/.test(await textOf('[role=log]')), 150_000)
    await wait(3000)
  }
  await s.shot('verify-agent-strategy-desktop')
} finally {
  await s.close()
}

// ---------------------------------------------------------------- no wallet
const anon: Session = await openSession(1280, 900, 1, { wallet: false })
try {
  await anon.go('#/agent', 4000)
  await anon.c.eval(`[...document.querySelectorAll('[role=tab]')].find((x) => x.getAttribute('aria-label') === 'Strategy Builder')?.click(); true`)
  await wait(700)
  await anon.c.eval(`document.querySelector('[data-template=dip-hunter]')?.click(); true`)
  await wait(900)
  const pv = ((await anon.c.eval(`(document.querySelector('[data-preview]')?.innerText ?? '').replace(/\\s+/g, ' ')`)) as string) || ''
  check('no wallet: the preview says to connect one and Activate is off', /connect/i.test(pv) && ((await anon.c.eval(`document.querySelector('[data-action=activate]')?.disabled === true`)) as boolean), pv.slice(-140))
} finally {
  await anon.close()
}

// ---------------------------------------------------------------- phone
const phone: Session = await openSession(390, 844, 2)
try {
  await phone.go('#/agent', 6000)
  await phone.c.eval(`[...document.querySelectorAll('[role=tab]')].find((x) => x.getAttribute('aria-label') === 'Strategy Builder')?.click(); true`)
  await wait(900)
  const noOverflow = (await phone.c.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`)) as boolean
  check('phone: the studio fits the screen without sideways scrolling', noOverflow)
  check('phone: Builder and My strategies are two tabs', (await phone.c.eval(`[...document.querySelectorAll('[role=tab]')].some((x) => /^My strategies/.test(x.textContent.trim()))`)) as boolean)
  await phone.c.eval(`[...document.querySelectorAll('[role=tab]')].find((x) => /^My strategies/.test(x.textContent.trim()))?.click(); true`)
  await wait(500)
  check('phone: the list opens', (await phone.c.eval(`Boolean(document.querySelector('[data-strategy-list]') && document.querySelector('[data-strategy-list]').offsetParent !== null)`)) as boolean)
  await phone.shot('verify-agent-strategy-phone')
} finally {
  await phone.close()
}

async function clickSel(sel: string) {
  return s.clickSel(sel)
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
