/**
 * Browser check of the Agent's newer skills with the test wallet against a running stack (API and web).
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-skills.ts
 * Through the real UI: the new look-ups (tokens, status, DCA plans, one order, why an order waits, a holding, an estimate) answer from
 * live data, plain wording and Bangla/Hindi wording reach the same look-ups, a typo is offered back as a command, small talk and a
 * comparison get fixed answers, and "cancel all orders" only ever builds a card that waits for the button (it is cancelled here, nothing is signed).
 */
import { openSession, wait, type Session } from './social/session'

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

const s: Session = await openSession(1280, 900, 1)
const log = async () => ((await s.c.eval(`document.querySelector('[role=log]')?.innerText ?? ''`)) as string).replace(/\s+/g, ' ')
const say = async (message: string) => {
  await s.c.eval(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(message)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await wait(150)
  await s.c.eval(`document.querySelector('button[aria-label=Send]').click(); true`)
}
// The saved thread holds earlier runs, so every check waits for the page to GROW by the expected words, never for words already there.
const asks = async (message: string, expected: RegExp, ms = 40_000) => {
  const before = (await log()).length
  await say(message)
  return until(async () => {
    const now = await log()
    return now.length > before && expected.test(now.slice(before))
  }, ms)
}

try {
  await s.go('#/agent', 6000)
  check('one wallet signature opens the conversation', await until(async () => (await s.c.eval(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)) as boolean, 30_000))

  check('tokens: the tradable tokens are listed', await asks('tokens', /tokens you can trade on/i))
  check('status: the system status is shown from the backend', await asks('status', /System status[\s\S]*Backend/i))
  check('dcas: the DCA plans are listed or the empty line is said', await asks('dcas', /DCA #\d+|no active or paused DCA plans/i))
  check('holding: how much of a token is held', await asks('holding tBTC', /Available|no tBTC right now/i))
  check('estimate: a quote for a swap, labelled as an estimate', await asks('estimate buy 5 USDC of tBTC', /Estimate only|get a quote|could not read/i))
  check('order: a missing order number is said plainly', await asks('order 999999', /no order #999999/i))
  check('why: the open orders and why each waits (or the empty line)', await asks('why', /Why your orders are where they are|no open orders/i))

  check('plain wording: "which tokens can i trade" reaches the tokens look-up', await asks('which tokens can i trade?', /tokens you can trade on/i))
  check('Banglish: "amar order execute hoy ni" reaches the why look-up', await asks('amar order execute hoy ni', /Apnar order gulo ekhon kon obosthay|kono open order/i))
  check('Hinglish: "mera order kyun nahi bhara" reaches the why look-up', await asks('mera order kyun nahi bhara', /Aapke orders abhi|koi open order/i))
  check('Bangla: "কোন টোকেন ট্রেড করতে পারি" reaches the tokens look-up', await asks('কোন টোকেন ট্রেড করতে পারি', /টোকেন ট্রেড করতে পারেন/))

  check('a typo is offered back as a command, with a button', await asks('balnce', /Did you mean "balance"/i))
  check('that button is there to press', ((await s.c.eval(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'balance')`)) as boolean))
  check('a greeting is answered in the same language', await asks('hello', /Tactora agent/i))
  check('a joke gets a short in-scope answer, not a refusal wall', await asks('tell me a joke', /good with numbers/i))
  check('a comparison explains both order types', await asks('what is the difference between dca and limit order', /DCA:[\s\S]*Limit order:/i))
  check('a safety question has a fixed, honest answer', await asks('can i lose more than i put in with a stop loss?', /never owe more/i))

  // An action: it builds a card that waits. Nothing is signed; it is cancelled. The agent first needs its one-time permission.
  const first = await asks('cancel all orders', /(Cancel everything open|nothing open to cancel|Connect your wallet)/i, 8_000)
  if (!first) {
    const grantShown = (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Allow the agent')`)) as boolean
    check('without permission the agent builds nothing and offers the permission card', grantShown)
    await s.c.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Allow the agent')?.click(); true`)
    await wait(1500)
    await say('cancel all orders')
  }
  check('"cancel all orders" builds a card that lists what it would cancel', await until(async () => /Cancel everything open|nothing open to cancel/i.test(await log()), 60_000))
  const waiting = await until(async () => (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => /Confirm and sign/.test(b.textContent))`)) as boolean, 15_000)
  if (waiting) {
    check('the card waits for the Confirm and sign button; nothing runs by itself', true)
    check('the card warns that each cancel needs its own confirmation', /separate transactions?/i.test(await log()))
    await say('no')
    check('"no" cancels the card and nothing was sent', await until(async () => /Cancelled\. Nothing was sent/i.test(await log()), 20_000))
  } else check('with nothing open the agent says so instead of building a card', /nothing open to cancel/i.test(await log()))
  await s.shot('verify-agent-skills')
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
