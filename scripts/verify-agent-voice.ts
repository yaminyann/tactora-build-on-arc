/**
 * Browser check of the Agent's voice features against a running stack, with no real speech service: Chrome records a fake
 * microphone, and a small stand-in Whisper server (started here) answers with whatever text this script chooses. The backend must
 * be started with:  GROQ_API_KEY=fake AGENT_STT_URL=http://127.0.0.1:4711/v1/audio/transcriptions
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-voice.ts
 * It checks: the mic button records and the clip becomes a chat message; a spoken "yes" never confirms; a spoken trade shows the
 * confirmation card with its buttons and signs nothing; the Mute toggle decides whether replies are spoken; a table is spoken
 * as one sentence; the audio is not kept (the saved message is text with a voice flag).
 */
import { createServer } from 'node:http'
import { openSession, wait, type Session } from './social/session'

let said = 'balance'
let received = 0
const stub = createServer((req, res) => {
  const parts: Buffer[] = []
  req.on('data', (c: Buffer) => parts.push(c))
  req.on('end', () => {
    const body = Buffer.concat(parts)
    received += 1
    const head = body.subarray(0, 600).toString('latin1')
    console.log(`  stand-in speech service got a clip of ${body.length} bytes (${/filename="([^"]+)"/.exec(head)?.[1] ?? 'no name'})`)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ text: said, language: 'english', segments: [{ no_speech_prob: 0.02 }] }))
  })
})
await new Promise<void>((resolve) => stub.listen(4711, '127.0.0.1', resolve))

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

const s: Session = await openSession(1440, 900, 1, { extra: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
const text = async () => (await s.text()).replace(/\s+/g, ' ')
const click = (label: string) => s.c.eval(`(() => { const b = document.querySelector('button[aria-label=${JSON.stringify(label)}]'); if (b && !b.disabled) { b.click(); return true } return false })()`) as Promise<boolean>
const speak = async (words: string) => {
  said = words
  check(`mic button is ready (${words})`, await until(async () => click('Speak your request'), 15_000))
  await wait(1800)
  await click('Stop and send')
}
const typeSay = async (message: string) => {
  await s.c.eval(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(message)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await wait(150)
  await s.c.eval(`document.querySelector('button[aria-label=Send]').click(); true`)
}

try {
  await s.go('#/agent', 7000)
  await s.c.eval(`window.__spoken = []; window.speechSynthesis.speak = (u) => { window.__spoken.push(u.text); }; window.speechSynthesis.cancel = () => {}; true`)
  check('the signed-in thread is open', await until(async () => (await s.c.eval(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)) as boolean, 30_000))

  // 1. Mic -> text -> normal answer. Muted by default, so nothing is spoken.
  const mutedAtStart = await text()
  check('the agent starts muted', /Muted/.test(mutedAtStart))
  await speak('balance')
  check('the clip became a message and was answered from live data', await until(async () => /Account value/.test(await text()) && received >= 1))
  check('muted: nothing was spoken', ((await s.c.eval('window.__spoken.length')) as number) === 0)

  // 2. A spoken "yes" never confirms.
  await speak('yes')
  check('a spoken yes is explained, not obeyed', await until(async () => /a spoken yes cannot sign anything/.test(await text())))

  // 3. A spoken trade shows the card, with fees, and waits for the tap.
  await speak('limit buy tETH 1 USDC at 100')
  const hasButton = (label: string) => s.c.eval(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === ${JSON.stringify(label)})`) as Promise<boolean>
  const card = await until(async () => (await hasButton('Confirm and sign')) || (await hasButton('Allow the agent')), 40_000)
  check('a spoken trade produces the confirmation card or the permission step, nothing is sent', card)
  // The saved thread of earlier runs also mentions Confirm and sign, so look for the real buttons, not the words.
  await s.click('Allow the agent')
  check('the confirmation card appears with its buttons', await until(async () => (await s.c.eval(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Confirm and sign')`)) === true, 60_000))
  const cardText = await text()
  check('the card is a proposal that waits for the tap (not signed)', /proposal/i.test(cardText) && /Confirm and sign/.test(cardText) && !/Confirmed/.test(cardText.slice(-1500)), cardText.slice(-420))
  await s.click('Cancel')
  await wait(1500)

  // 4. Unmute: replies are spoken, a table as one sentence.
  check('Unmute works', await click('Unmute: let the agent speak its replies'))
  await wait(400)
  await typeSay('fees')
  await until(async () => ((await s.c.eval('window.__spoken')) as string[]).some((t) => /entries|No trades/.test(t)), 40_000)
  const spoken = (await s.c.eval('window.__spoken')) as string[]
  console.log('  spoken:', JSON.stringify(spoken))
  check('unmuted: the agent spoke the answer', spoken.some((t) => /entries|No trades/.test(t)))
  check('a table is spoken as one short sentence, not row by row', spoken.every((t) => t.length < 220 && !/\|/.test(t)))
  check('mute again stops speech', await click('Mute the agent voice'))

  // 5. Saved as text with a voice flag, no audio anywhere.
  const token = (await s.c.eval(`Object.values(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2')))[0].token`)) as string
  const saved = (await s.c.eval(`(async () => { const r = await fetch('/api/chat?limit=50', { headers: { authorization: 'Bearer ' + ${JSON.stringify(token)} } }); return await r.json() })()`)) as { messages: { role: string; content: string; metadata: Record<string, unknown> }[] }
  const voiced = saved.messages.filter((m) => m.role === 'user' && m.metadata.voice === true)
  check('voice messages are saved as text with a voice flag', voiced.length >= 3 && voiced.some((m) => m.content === 'balance'), `${voiced.length} voice messages`)
  check('no audio is stored in any saved message', !JSON.stringify(saved).match(/data:audio|blob:|"audio"/))
} finally {
  await s.close()
  stub.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
