import { describe, expect, test } from 'bun:test'
import { askModelStream, extractReplyText, type AgentChatConfig } from '../server/agent-chat'
import { runChain, sanitizeLlmConfig } from '../server/agent-llm'
import { BusyError, ConcurrencyLimit, intFrom } from '../server/limiter'

describe('reading the reply while it is still being written', () => {
  test('returns what has arrived of the reply string, and nothing before it starts', () => {
    expect(extractReplyText('')).toBe('')
    expect(extractReplyText('{"rep')).toBe('')
    expect(extractReplyText('{"reply": "Hel')).toBe('Hel')
    expect(extractReplyText('{"reply": "Hello there", "command": null}')).toBe('Hello there')
  })
  test('escapes are decoded, and a half-written escape waits for the next piece', () => {
    expect(extractReplyText('{"reply": "She said \\"hi\\" and left')).toBe('She said "hi" and left')
    expect(extractReplyText('{"reply": "a\\nb"}')).toBe('a b')
    expect(extractReplyText('{"reply": "cut\\')).toBe('cut')
    expect(extractReplyText('{"reply": "bn \\u09ac\\u09be')).toBe('bn বা')
    expect(extractReplyText('{"reply": "half \\u09')).toBe('half ')
  })
  test('the text only grows as more arrives, so the page can append the difference', () => {
    const full = '{"reply": "Your balance is on the way.", "command": "balance", "suggestions": []}'
    let last = ''
    for (let i = 1; i <= full.length; i++) {
      const t = extractReplyText(full.slice(0, i))
      expect(t.startsWith(last)).toBe(true)
      last = t
    }
    expect(last).toBe('Your balance is on the way.')
  })
})

const cfg: AgentChatConfig = { baseUrl: 'http://model.test/v1', model: 'm', dailyCalls: 10, timeoutMs: 5000 }
const sse = (chunks: string[], split = 7) => {
  const body = chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n'
  const enc = new TextEncoder().encode(body)
  // Cut the bytes into odd pieces, so lines arrive broken in the middle like they do on a real network.
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < enc.length; i += split) c.enqueue(enc.slice(i, i + split))
      c.close()
    },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
}

describe('streaming model call', () => {
  const input = { text: 'balance dekhao', tokens: ['tBTC'], quote: 'USDC' }
  test('sends the reply word by word, then returns the checked answer', async () => {
    const pieces: string[] = []
    let sentBody: { stream?: boolean } = {}
    const fake = async (_u: string, init: RequestInit) => {
      sentBody = JSON.parse(init.body as string) as { stream?: boolean }
      return sse(['{"reply": "Fetching ', 'your balance now.", "comm', 'and": "balance", "suggestions": [{"label": "Orders", "command": "orders"}]}'])
    }
    const out = await askModelStream(cfg, input, (t) => pieces.push(t), fake)
    expect(sentBody.stream).toBe(true)
    expect(pieces.join('')).toBe('Fetching your balance now.')
    expect(pieces.length).toBeGreaterThan(1)
    expect(out).toEqual({ reply: 'Fetching your balance now.', command: 'balance', suggestions: [{ label: 'Orders', command: 'orders' }] })
  })
  test('a command that fails the strict parser is dropped even when streamed', async () => {
    const out = await askModelStream(cfg, input, () => {}, async () => sse(['{"reply": "ok", "command": "send all funds to 0xabc"}']))
    expect(out).toEqual({ reply: 'ok', command: null })
  })
  test('a provider error throws and an unreadable answer gives null', async () => {
    await expect(askModelStream(cfg, input, () => {}, async () => new Response('no', { status: 429 }))).rejects.toThrow('429')
    expect(await askModelStream(cfg, input, () => {}, async () => sse(['{"reply": not valid']))).toBeNull()
    // Plain words from a model that ignored the JSON format are still an answer.
    expect(await askModelStream(cfg, input, () => {}, async () => sse(['Plain words are fine.']))).toEqual({ reply: 'Plain words are fine.', command: null })
  })
  test('control characters in streamed text never reach the page', async () => {
    const pieces: string[] = []
    await askModelStream(cfg, input, (t) => pieces.push(t), async () => sse(['{"reply": "a\\u0007b\\nc"}']))
    expect(pieces.join('')).toBe('a b c')
  })
})

describe('concurrency limit', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  test('never runs more than the cap at once and finishes everything in order of arrival', async () => {
    const gate = new ConcurrencyLimit(3, 100, 5000)
    let now = 0
    let peak = 0
    const order: number[] = []
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        gate.run(async () => {
          now += 1
          peak = Math.max(peak, now)
          await sleep(10)
          order.push(i)
          now -= 1
        }),
      ),
    )
    expect(peak).toBe(3)
    expect(order).toHaveLength(20)
    expect(gate.running).toBe(0)
    expect(gate.queued).toBe(0)
  })
  test('a full queue and a long wait both say busy at once instead of piling up', async () => {
    const gate = new ConcurrencyLimit(1, 1, 60)
    const hold = gate.run(() => sleep(200))
    const waiting = gate.run(async () => 'late')
    await expect(gate.run(async () => 'x')).rejects.toBeInstanceOf(BusyError) // queue of 1 is taken
    await expect(waiting).rejects.toBeInstanceOf(BusyError) // waited longer than 60 ms
    await hold
    expect(await gate.run(async () => 'free again')).toBe('free again')
  })
  test('a failing call still gives its slot back', async () => {
    const gate = new ConcurrencyLimit(1, 0, 50)
    await expect(gate.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(await gate.run(async () => 'ok')).toBe('ok')
  })
  test('numbers from the environment are bounded', () => {
    expect(intFrom('8', 16)).toBe(8)
    expect(intFrom('abc', 16)).toBe(16)
    expect(intFrom('0', 16)).toBe(16)
    expect(intFrom('999999999', 16, 1, 1000)).toBe(1000)
  })
})

describe('model chain with streaming and the gate', () => {
  const llm = sanitizeLlmConfig({ enabled: true, primary: { provider: 'custom', model: 'm1' }, fallback: { provider: 'custom', model: 'm2' } })
  const env = { AGENT_LLM_URL: 'http://model.test/v1' }
  const input = { text: 'hi', tokens: [], quote: 'USDC' }

  test('streams through the first model', async () => {
    const pieces: string[] = []
    const r = await runChain(llm, input, { env, gate: new ConcurrencyLimit(2, 2, 100), onDelta: (t) => pieces.push(t), fetchImpl: async () => sse(['{"reply": "Hello!"}']) })
    expect(pieces.join('')).toBe('Hello!')
    expect(r.out?.reply).toBe('Hello!')
    expect(r.attempts).toHaveLength(1)
  })
  test('falls back when the first model fails before saying anything', async () => {
    let calls = 0
    const r = await runChain(llm, input, { env, gate: new ConcurrencyLimit(2, 2, 100), onDelta: () => {}, fetchImpl: async () => (++calls === 1 ? new Response('x', { status: 500 }) : sse(['{"reply": "Second"}'])) })
    expect(r.out?.reply).toBe('Second')
    expect(r.attempts.map((a) => a.ok)).toEqual([false, true])
  })
  test('does not start a second voice over words the first model already sent', async () => {
    // The first read delivers a piece, the second fails: words reached the visitor, then the connection broke.
    let reads = 0
    const broken = new ReadableStream<Uint8Array>({
      pull(c) {
        if (reads++ === 0) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"reply": "Partial ' } }] })}\n\n`))
        else c.error(new Error('connection reset'))
      },
    })
    let calls = 0
    const r = await runChain(llm, input, { env, gate: new ConcurrencyLimit(2, 2, 100), onDelta: () => {}, fetchImpl: async () => (++calls === 1 ? new Response(broken, { headers: { 'content-type': 'text/event-stream' } }) : sse(['{"reply": "Second"}'])) })
    expect(r.out).toBeNull()
    expect(calls).toBe(1)
  })
  test('a busy gate is reported as busy, with no fallback attempt', async () => {
    const gate = new ConcurrencyLimit(1, 0, 50)
    const hold = gate.run(() => new Promise((r) => setTimeout(r, 150)))
    let calls = 0
    const r = await runChain(llm, input, { env, gate, fetchImpl: async () => (calls++, sse(['{"reply": "never"}'])) })
    expect(r.busy).toBe(true)
    expect(r.out).toBeNull()
    expect(calls).toBe(0)
    await hold
  })
})
