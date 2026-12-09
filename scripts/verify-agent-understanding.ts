/**
 * Browser check of how well the Agent reads plain wording, with the test wallet against a running stack (API and web).
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-understanding.ts
 * Through the real UI, no model needed: a sentence the strict grammar would cut short ("sell all bitcoin at 90000", "buy 5 USDC of bitcoin
 * every day for 10 days") is read whole, a Banglish and a Bangla request become a command, a question the Agent asks ("buy bitcoin", then
 * "How much?") is continued by a short answer, and nothing here signs anything: every request ends in a readback card that waits for the button.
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
// Waits until the page has stopped changing, so a request is never sent while the last answer is still arriving.
const settle = async () => {
  let last = -1
  for (let i = 0; i < 30; i++) {
    const n = (await log()).length
    if (n === last) return
    last = n
    await wait(1500)
  }
}
const asks = async (message: string, expected: RegExp, ms = 40_000) => {
  await settle()
  const before = (await log()).length
  await say(message)
  const ok = await until(async () => {
    const now = await log()
    return now.length > before && expected.test(now.slice(before))
  }, ms)
  if (!ok) console.log('      the page said: ' + (await log()).slice(before).slice(0, 400))
  return ok
}
// A card that waits for the button is cancelled so the next request starts clean (the card says "Replaced" for the old one).
const cancelCard = async () => {
  await s.c.eval(`[...document.querySelectorAll('button')].filter((b) => /^(cancel|no)$/i.test(b.textContent.trim())).slice(-1).forEach((b) => b.click()); true`)
  await wait(400)
}

try {
  await s.go('#/agent', 6000)
  check('one wallet signature opens the conversation', await until(async () => (await s.c.eval(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)) as boolean, 30_000))

  check('a price level is not dropped: "sell all bitcoin at 90000" is a limit sell, not a market sell', await asks('sell all bitcoin at 90000', /I read that as: (limit sell all tBTC at 90000|take profit all tBTC at 90000)/i))
  await cancelCard()
  check('a schedule is not dropped: "buy 5 usdc of bitcoin every day for 10 days" is a DCA', await asks('buy 5 usdc of bitcoin every day for 10 days', /I read that as: dca 5 USDC into tBTC daily for 10 days/i))
  await cancelCard()
  check('Banglish: "50 dollar er bitcoin kinbo" becomes a buy', await asks('50 dollar er bitcoin kinbo', /I read that as: buy 50 USDC of tBTC/i))
  check('a correction button is offered with it, in the trader\'s language', /Bodlan/.test(await log()))
  await settle()
  await s.c.eval(`[...document.querySelectorAll('button')].filter((b) => /Bodlan/.test(b.textContent)).slice(-1).forEach((b) => b.click()); true`)
  await wait(600)
  const boxed = (await s.c.eval(`document.querySelector('#agent-command').value`)) as string
  check('pressing it puts the understood command in the box, so a wrong number or token is fixed by editing', boxed === 'buy 50 USDC of tBTC')
  await s.c.eval(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await cancelCard()
  check('Bangla script: "৫০ ডলারের বিটকয়েন কিনতে চাই" becomes a buy', await asks('৫০ ডলারের বিটকয়েন কিনতে চাই', /I read that as: buy 50 USDC of tBTC/i))
  await cancelCard()
  check('Hinglish: "mera poora bitcoin bech do" becomes a sell of everything', await asks('mera poora bitcoin bech do', /I read that as: sell all tBTC/i))
  await cancelCard()
  check('words for numbers: "buy ten dollars of bitcoin"', await asks('buy ten dollars of bitcoin', /I read that as: buy 10 USDC of tBTC/i))
  await cancelCard()
  check('a price question in plain wording: "how much is bitcoin right now"', await asks('how much is bitcoin right now', /tBTC|bitcoin/i))

  check('a missing detail is asked for, not guessed: "buy bitcoin"', await asks('buy bitcoin', /How much USDC/i))
  check('and a short answer continues it: "100 usdc"', await asks('100 usdc', /I read that as: buy 100 USDC of tBTC/i))
  await cancelCard()
  check('"sell my bitcoin" asks how much', await asks('sell my bitcoin', /How much tBTC/i))
  check('"half" continues it', await asks('half', /I read that as: sell 50% tBTC/i))
  await cancelCard()

  check('nothing was signed: no transaction was sent while these cards were open', !(await log()).includes('Transaction sent'))
} finally {
  await s.close?.()
}
console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
