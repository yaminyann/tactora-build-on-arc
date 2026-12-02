import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { audioExtension, cleanLanguage, cleanTranscript, loadVoiceConfig, looksSilent, transcribe, voicePrompt } from '../server/agent-voice'

describe('voice configuration', () => {
  test('off without a key; Groq whenever its key is set; OpenAI only when asked for by name', () => {
    expect(loadVoiceConfig({})).toBeNull()
    expect(loadVoiceConfig({ OPENAI_API_KEY: 'sk-test-0000' })).toBeNull()
    const g = loadVoiceConfig({ GROQ_API_KEY: 'gsk_test_0000' })!
    expect(g.provider).toBe('groq')
    expect(g.model).toBe('whisper-large-v3-turbo')
    expect(g.url).toContain('api.groq.com')
    const o = loadVoiceConfig({ OPENAI_API_KEY: 'sk-test-0000', AGENT_STT_PROVIDER: 'openai' })!
    expect(o.provider).toBe('openai')
    expect(o.model).toBe('whisper-1')
    expect(loadVoiceConfig({ GROQ_API_KEY: 'gsk_test_0000', AGENT_STT_PROVIDER: 'off' })).toBeNull()
    expect(loadVoiceConfig({ GROQ_API_KEY: 'gsk_test_0000', AGENT_STT_PROVIDER: 'openai' })).toBeNull()
  })

  test('limits are bounded', () => {
    const c = loadVoiceConfig({ GROQ_API_KEY: 'gsk_test_0000', AGENT_STT_MAX_SECONDS: '9999', AGENT_STT_DAILY_CALLS: 'abc' })!
    expect(c.maxSeconds).toBe(120)
    expect(c.dailyCalls).toBe(500)
    expect(c.maxBytes).toBe(120 * 32_000)
  })
})

describe('audio input checks', () => {
  test('only recorder audio types are accepted', () => {
    expect(audioExtension('audio/webm;codecs=opus')).toBe('webm')
    expect(audioExtension('audio/ogg')).toBe('ogg')
    expect(audioExtension('audio/mp4')).toBe('mp4')
    expect(audioExtension('text/html')).toBeNull()
    expect(audioExtension('application/octet-stream')).toBeNull()
    expect(audioExtension(null)).toBeNull()
  })
  test('the language hint is one of the three the model is told about', () => {
    expect(cleanLanguage('bn')).toBe('bn')
    expect(cleanLanguage('fr')).toBeUndefined()
    expect(cleanLanguage(undefined)).toBeUndefined()
  })
  test('the prompt carries listed symbols only', () => {
    const p = voicePrompt(['tBTC', 'bad symbol!', 'x'.repeat(40), 'USDC'])
    expect(p).toContain('tBTC, USDC')
    expect(p).not.toContain('bad symbol')
  })
})

describe('transcript cleaning', () => {
  test('one line, no control characters, at most 300 characters', () => {
    expect(cleanTranscript('  buy\n10   usdc\u0007 of tBTC ')).toBe('buy 10 usdc of tBTC')
    expect(cleanTranscript('x'.repeat(900))).toHaveLength(300)
    expect(cleanTranscript(null)).toBe('')
  })
  test('a clip whose segments all say silence is dropped', () => {
    expect(looksSilent([{ no_speech_prob: 0.9 }, { no_speech_prob: 0.8 }])).toBe(true)
    expect(looksSilent([{ no_speech_prob: 0.9 }, { no_speech_prob: 0.1 }])).toBe(false)
    expect(looksSilent([])).toBe(false)
    expect(looksSilent(undefined)).toBe(false)
  })
})

describe('transcribe', () => {
  const cfg = loadVoiceConfig({ GROQ_API_KEY: 'gsk_test_0000' })!
  const clip = new Uint8Array(4_000)

  test('posts the clip with the key and returns only text and language', async () => {
    let seen: { url: string; auth: string | null; fields: Record<string, string>; fileName: string } | null = null
    const fake = async (url: string, init: RequestInit) => {
      const body = init.body as FormData
      const fields: Record<string, string> = {}
      for (const [k, v] of body.entries()) if (typeof v === 'string') fields[k] = v
      seen = { url, auth: new Headers(init.headers).get('authorization'), fields, fileName: (body.get('file') as File).name }
      return new Response(JSON.stringify({ text: ' buy 10 USDC of tBTC ', language: 'english', segments: [{ no_speech_prob: 0.01 }], duration: 3 }), { status: 200 })
    }
    const out = await transcribe(cfg, clip, 'audio/webm;codecs=opus', { symbols: ['tBTC'], language: 'en' }, fake)
    expect(out).toEqual({ text: 'buy 10 USDC of tBTC', language: 'english' })
    expect(seen).toMatchObject({ url: cfg.url, auth: 'Bearer gsk_test_0000', fileName: 'clip.webm' })
    expect(seen!.fields).toMatchObject({ model: 'whisper-large-v3-turbo', response_format: 'verbose_json', temperature: '0', language: 'en' })
    expect(seen!.fields.prompt).toContain('tBTC')
  })

  test('silence gives empty text, a provider failure throws, a bad type never leaves', async () => {
    const silent = async () => new Response(JSON.stringify({ text: 'Thank you.', segments: [{ no_speech_prob: 0.95 }] }), { status: 200 })
    expect((await transcribe(cfg, clip, 'audio/webm', {}, silent)).text).toBe('')
    const down = async () => new Response('no', { status: 503 })
    await expect(transcribe(cfg, clip, 'audio/webm', {}, down)).rejects.toThrow('503')
    let called = false
    const spy = async () => {
      called = true
      return new Response('{}')
    }
    await expect(transcribe(cfg, clip, 'text/plain', {}, spy)).rejects.toThrow('unsupported')
    expect(called).toBe(false)
  })
})

/** The real backend: the route's guards, with and without a key. */
async function start(port: number, env: Record<string, string>) {
  const proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: { ...process.env, API_PORT: String(port), ADMIN_TOKEN: 'integration-test-admin-token', GATEWAY_PROVIDERS: 'none', KEEPER_ENABLED: 'false', INDEXER_ENABLED: 'false', REDIS_URL: '', TRUSTED_PROXY_HOPS: '0', ALLOWED_ORIGINS: '', ...env },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return proc
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  proc.kill()
  throw new Error('backend did not start')
}

describe('POST /agent/transcribe', () => {
  const offPort = 4500 + Math.floor(Math.random() * 200)
  const onPort = offPort + 250
  let off: ReturnType<typeof Bun.spawn>
  let on: ReturnType<typeof Bun.spawn>
  beforeAll(async () => {
    off = await start(offPort, { GROQ_API_KEY: '', OPENAI_API_KEY: '', AGENT_STT_PROVIDER: '' })
    on = await start(onPort, { GROQ_API_KEY: 'gsk_test_key_that_is_not_real', AGENT_STT_PROVIDER: 'groq', AGENT_STT_MAX_SECONDS: '5' })
  })
  afterAll(() => {
    off?.kill()
    on?.kill()
  })
  const post = (port: number, body: Uint8Array | string, type = 'audio/webm') => fetch(`http://127.0.0.1:${port}/agent/transcribe`, { method: 'POST', headers: { 'content-type': type }, body: body as BodyInit })

  test('without a key voice is off, and health says so', async () => {
    expect((await post(offPort, new Uint8Array(3000))).status).toBe(503)
    const h = (await (await fetch(`http://127.0.0.1:${offPort}/health`)).json()) as { agentVoice?: { enabled: boolean } }
    expect(h.agentVoice?.enabled).toBe(false)
  })

  test('with a key: health shows voice on; a wrong type, an oversize clip and a GET are refused', async () => {
    const h = (await (await fetch(`http://127.0.0.1:${onPort}/health`)).json()) as { agentVoice?: { enabled: boolean; maxSeconds: number } }
    expect(h.agentVoice).toEqual({ enabled: true, maxSeconds: 5 })
    expect((await post(onPort, '<html>', 'text/html')).status).toBe(415)
    expect((await post(onPort, new Uint8Array(5 * 32_000 + 10))).status).toBe(413)
    expect((await fetch(`http://127.0.0.1:${onPort}/agent/transcribe`)).status).toBe(404)
  })

  test('a clip too short to hold speech is answered with empty text and never reaches the provider', async () => {
    const r = await post(onPort, new Uint8Array(200))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ text: '', language: null })
  })
})
