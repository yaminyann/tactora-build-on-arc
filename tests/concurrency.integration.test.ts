import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Many visitors at once, against the real backend as a child process and a stand-in language model that is slow on purpose
 * (each answer takes about half a second, written word by word). Checks that: the stream is sent as events, a burst is served
 * without errors, no more than the configured number of model calls run together, the rest of the API stays quick while the
 * model is busy, and a full queue says "busy" at once instead of hanging.
 */
setDefaultTimeout(60_000)
let active = 0
let peak = 0
let served = 0
const model: Server = createServer((req, res) => {
  const parts: Buffer[] = []
  req.on('data', (c: Buffer) => parts.push(c))
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as { stream?: boolean }
    active += 1
    peak = Math.max(peak, active)
    const words = ['Streaming', 'works', 'one', 'word', 'at', 'a', 'time', 'here.']
    const finish = () => {
      active -= 1
      served += 1
    }
    if (!body.stream) {
      setTimeout(() => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: words.join(' '), command: null }) } }] }))
        finish()
      }, 400)
      return
    }
    res.setHeader('content-type', 'text/event-stream')
    const pieces = ['{"reply": "', ...words.map((w) => `${w} `), '", "command": null}']
    // A request containing SLOW-MODEL makes the stand-in stay silent for 12 seconds first, like a model that thinks before its first word.
    let tick: ReturnType<typeof setInterval> | undefined
    const wait = setTimeout(
      () => {
      let i = 0
      tick = setInterval(() => {
        if (i < pieces.length) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i] } }] })}\n\n`)
        else {
          res.write('data: [DONE]\n\n')
          res.end()
          clearInterval(tick)
          finish()
        }
        i += 1
      }, 50)
      },
      JSON.stringify(body).includes('SLOW-MODEL') ? 12_000 : 0,
    )
    res.on('close', () => {
      clearTimeout(wait)
      if (tick) clearInterval(tick)
    })
  })
})

const dir = mkdtempSync(path.join(tmpdir(), 'tactora-conc-'))
const procs: ReturnType<typeof Bun.spawn>[] = []
let modelPort = 0

async function start(port: number, env: Record<string, string>) {
  const proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(port),
      ADMIN_TOKEN: 'integration-test-admin-token',
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'false',
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      ALLOWED_ORIGINS: '',
      RATE_LIMIT_SCALE: '100',
      DATA_DIR: dir,
      DATABASE_URL: `sqlite://${path.join(dir, `c${port}.db`).split(path.sep).join('/')}`,
      AGENT_LLM_URL: `http://127.0.0.1:${modelPort}`,
      AGENT_LLM_MODEL: 'stand-in',
      AGENT_LLM_DAILY_CALLS: '100000',
      AGENT_LLM_TIMEOUT_MS: '8000',
      ...env,
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  procs.push(proc)
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('backend did not start')
}

const A = 4800 + Math.floor(Math.random() * 100)
const B = A + 150
beforeAll(async () => {
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
  modelPort = (model.address() as { port: number }).port
  await start(A, { AGENT_LLM_MAX_CONCURRENT: '8', AGENT_LLM_QUEUE: '100', AGENT_LLM_QUEUE_WAIT_MS: '20000' })
  await start(B, { AGENT_LLM_MAX_CONCURRENT: '2', AGENT_LLM_QUEUE: '0', AGENT_LLM_QUEUE_WAIT_MS: '200' })
})
afterAll(() => {
  for (const p of procs) p.kill()
  model.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* the database file may still be open on Windows */
  }
})

const body = JSON.stringify({ text: 'tell me about stop loss', tokens: ['tBTC'], quote: 'USDC', language: 'en' })
const headers = { 'content-type': 'application/json' }

interface Events {
  deltas: string[]
  done: { reply: string; command: string | null } | null
  error: { code: string } | null
}
async function stream(port: number, payload = body): Promise<Events> {
  const res = await fetch(`http://127.0.0.1:${port}/agent-chat`, { method: 'POST', headers: { ...headers, accept: 'text/event-stream' }, body: payload })
  expect(res.headers.get('content-type')).toContain('text/event-stream')
  const text = await res.text()
  const out: Events = { deltas: [], done: null, error: null }
  for (const block of text.split('\n\n')) {
    const event = /^event: (\w+)/m.exec(block)?.[1]
    const data = /^data: (.*)$/m.exec(block)?.[1]
    if (!event || !data) continue
    const j = JSON.parse(data) as Record<string, unknown>
    if (event === 'delta') out.deltas.push(j.text as string)
    else if (event === 'done') out.done = j as unknown as Events['done']
    else if (event === 'error') out.error = j as unknown as Events['error']
  }
  return out
}

describe('streaming and a burst of visitors', () => {
  test('one stream arrives as events, word by word, and ends with the checked answer', async () => {
    const e = await stream(A)
    expect(e.error).toBeNull()
    expect(e.deltas.length).toBeGreaterThan(3)
    expect(e.deltas.join('').trim()).toBe('Streaming works one word at a time here.')
    expect(e.done).toMatchObject({ reply: 'Streaming works one word at a time here.', command: null })
  })

  test('40 visitors at once: all served, no more than 8 model calls together, and the API stays quick meanwhile', async () => {
    peak = 0
    const before = served
    const latencies: number[] = []
    let running = true
    const probe = (async () => {
      while (running) {
        const t = performance.now()
        const r = await fetch(`http://127.0.0.1:${A}/health`)
        await r.text()
        latencies.push(performance.now() - t)
        await new Promise((r2) => setTimeout(r2, 40))
      }
    })()
    const t0 = performance.now()
    const results = await Promise.all(Array.from({ length: 40 }, () => stream(A)))
    const took = performance.now() - t0
    running = false
    await probe
    expect(results.every((r) => r.error === null && r.done !== null)).toBe(true)
    expect(results.every((r) => r.done?.reply === 'Streaming works one word at a time here.')).toBe(true)
    expect(served - before).toBe(40)
    expect(peak).toBeLessThanOrEqual(8)
    // 40 calls of about half a second, 8 at a time: five rounds. Serial would take about 20 seconds.
    expect(took).toBeLessThan(12_000)
    // The model being busy must not slow the rest of the API.
    const worst = Math.max(...latencies)
    console.log(`  40 streams in ${Math.round(took)} ms, peak ${peak} model calls at once, /health worst ${Math.round(worst)} ms over ${latencies.length} probes`)
    expect(worst).toBeLessThan(1500)
  })

  test('plain JSON requests run alongside, with no errors', async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, () => fetch(`http://127.0.0.1:${A}/agent-chat`, { method: 'POST', headers, body })))
    expect(rs.every((r) => r.status === 200)).toBe(true)
    const js = (await Promise.all(rs.map((r) => r.json()))) as { reply: string }[]
    expect(js.every((j) => j.reply.startsWith('Streaming'))).toBe(true)
  })

  test('a full queue answers busy at once instead of hanging', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => stream(B)))
    const busy = results.filter((r) => r.error?.code === 'AGENT_CHAT_BUSY')
    const ok = results.filter((r) => r.done !== null)
    console.log(`  cap 2, no queue: ${ok.length} answered, ${busy.length} told busy`)
    expect(ok.length).toBeGreaterThanOrEqual(2)
    expect(busy.length).toBeGreaterThanOrEqual(1)
    expect(ok.length + busy.length).toBe(8)
    // And it recovers: once the burst is over, a new request is served.
    expect((await stream(B)).done).not.toBeNull()
  })

  test('a model that is silent for 12 seconds does not get the connection cut (Bun closes idle connections after 10 s by default)', async () => {
    const t0 = performance.now()
    const e = await stream(A, JSON.stringify({ text: 'SLOW-MODEL tell me about stop loss', tokens: ['tBTC'], quote: 'USDC', language: 'en' }))
    expect(performance.now() - t0).toBeGreaterThan(11_000)
    expect(e.error).toBeNull()
    expect(e.done?.reply).toBe('Streaming works one word at a time here.')
  })

  test('a visitor who leaves mid-answer does not break the next one', async () => {
    const ctl = new AbortController()
    const r = await fetch(`http://127.0.0.1:${A}/agent-chat`, { method: 'POST', headers: { ...headers, accept: 'text/event-stream' }, body, signal: ctl.signal })
    const reader = r.body!.getReader()
    await reader.read()
    ctl.abort()
    await new Promise((x) => setTimeout(x, 300))
    expect((await stream(A)).done).not.toBeNull()
  })
})
