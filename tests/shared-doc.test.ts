import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LlmConfigStore } from '../server/agent-llm'
import { SettingsStore } from '../server/admin-settings'
import { SecretStore } from '../server/secrets'
import { DocSync, syncIntervalMs, type SharedDocs } from '../server/shared-doc'

/** Redis stand-in with the same rules as the real scripts: a revision per document, seed only when nothing is shared. */
function fakeDocs(): SharedDocs & { docs: Map<string, { rev: number; value: string }>; down: boolean; published: number } {
  const docs = new Map<string, { rev: number; value: string }>()
  const state = {
    docs,
    down: false,
    published: 0,
    publish: async (name: string, value: string) => {
      if (state.down) return null
      state.published += 1
      const rev = (docs.get(name)?.rev ?? 0) + 1
      docs.set(name, { rev, value })
      return rev
    },
    fetch: async (name: string, have: number) => {
      if (state.down) return null
      const d = docs.get(name)
      if (!d) return { rev: 0 }
      return d.rev === have ? { rev: d.rev } : { rev: d.rev, value: d.value }
    },
    seed: async (name: string, value: string) => {
      if (state.down) return null
      if (docs.has(name)) return false
      docs.set(name, { rev: 1, value })
      return true
    },
  }
  return state
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactora-shared-'))
let n = 0
const file = (name: string) => path.join(dir, `${name}-${n++}.json`)
const KEY = 'a-long-enough-encryption-key'
const OPENAI = 'sk-test-openai-key-0001'

/** One API replica: its own environment object and its own files. */
function replica(docs: SharedDocs, opts: { env?: Record<string, string>; key?: string } = {}) {
  const env: Record<string, string | undefined> = { ...(opts.env ?? {}) }
  const secrets = new SecretStore(file('secrets'), opts.key ?? KEY, env)
  const llmFile = file('llm')
  const llm = new LlmConfigStore(llmFile, env)
  const voice = new SettingsStore(file('settings'))
  const syncs = {
    secrets: new DocSync('secrets', secrets.sharing(), docs),
    llm: new DocSync('agent-llm', llm.sharing(), docs),
    voice: new DocSync('admin-settings', voice.sharing(), docs),
  }
  secrets.onChange(() => syncs.secrets.changed())
  llm.onChange(() => syncs.llm.changed())
  voice.onChange(() => syncs.voice.changed())
  return { env, secrets, llm, llmFile, voice, syncs }
}
const settle = () => new Promise((r) => setTimeout(r, 5))

describe('an API key saved on one replica reaches the others (M2-5)', () => {
  test('replica B uses a key saved on replica A at its next look, and a removed key goes back to the environment value', async () => {
    const docs = fakeDocs()
    const a = replica(docs)
    const b = replica(docs, { env: { OPENAI_API_KEY: 'sk-from-the-environment' } })
    await a.syncs.secrets.sync()
    await b.syncs.secrets.sync()
    expect(b.env.OPENAI_API_KEY).toBe('sk-from-the-environment')

    a.secrets.set('OPENAI_API_KEY', OPENAI)
    await settle()
    expect(a.env.OPENAI_API_KEY).toBe(OPENAI)
    expect(b.env.OPENAI_API_KEY).toBe('sk-from-the-environment') // not yet: B has not looked
    await b.syncs.secrets.sync()
    expect(b.env.OPENAI_API_KEY).toBe(OPENAI)
    expect(b.secrets.status().secrets.find((s) => s.name === 'OPENAI_API_KEY')).toMatchObject({ source: 'admin', hint: OPENAI.slice(-4) })

    a.secrets.remove('OPENAI_API_KEY')
    await settle()
    await b.syncs.secrets.sync()
    expect(b.env.OPENAI_API_KEY).toBe('sk-from-the-environment')
    expect(b.secrets.status().secrets.find((s) => s.name === 'OPENAI_API_KEY')?.source).toBe('env')
  })

  test('the shared copy holds the sealed value only: the key itself is never in Redis', async () => {
    const docs = fakeDocs()
    const a = replica(docs)
    a.secrets.set('OPENAI_API_KEY', OPENAI)
    await settle()
    const shared = docs.docs.get('secrets')?.value ?? ''
    expect(shared).not.toContain(OPENAI)
    expect(shared).not.toContain('sk-test')
    expect(shared).toContain('"iv"')
  })

  test('a replica that starts later takes the shared keys, and the file it writes keeps them across its own restart', async () => {
    const docs = fakeDocs()
    const a = replica(docs)
    a.secrets.set('OPENAI_API_KEY', OPENAI)
    await settle()
    const late = replica(docs)
    await late.syncs.secrets.start(60_000)
    late.syncs.secrets.stop()
    expect(late.env.OPENAI_API_KEY).toBe(OPENAI)
  })

  test('a deployment that already has a key file shares it when Redis has nothing, and an emptied Redis is filled again from a replica', async () => {
    const docs = fakeDocs()
    const f = file('secrets-existing')
    const first = new SecretStore(f, KEY, {})
    first.set('GROQ_API_KEY', 'gsk-existing-0000')
    const env: Record<string, string | undefined> = {}
    const migrated = new SecretStore(f, KEY, env)
    const sync = new DocSync('secrets', migrated.sharing(), docs)
    await sync.sync()
    expect(docs.docs.get('secrets')?.rev).toBe(1)
    // Redis is emptied (a restart without its data): the next look shares what this replica holds.
    docs.docs.clear()
    await sync.sync()
    expect(docs.docs.get('secrets')?.rev).toBe(1)
    const other = replica(docs)
    await other.syncs.secrets.sync()
    expect(other.env.GROQ_API_KEY).toBe('gsk-existing-0000')
  })

  test('a replica with nothing saved shares nothing, so the environment of the next start still decides', async () => {
    const docs = fakeDocs()
    const a = replica(docs, { env: { AGENT_LLM_URL: 'http://localhost:11434/v1', AGENT_LLM_MODEL: 'llama' } })
    await a.syncs.secrets.sync()
    await a.syncs.llm.sync()
    await a.syncs.voice.sync()
    expect(docs.docs.size).toBe(0)
    expect(a.llm.get().enabled).toBe(true) // from the environment, never saved
  })

  test('a change that Redis could not take is sent again on the next look, and does not stop the replica meanwhile', async () => {
    const docs = fakeDocs()
    const a = replica(docs)
    a.secrets.set('GROQ_API_KEY', 'gsk-first-0000001')
    await settle()
    expect(docs.docs.get('secrets')?.rev).toBe(1)
    docs.down = true
    a.secrets.set('OPENAI_API_KEY', OPENAI)
    await settle()
    expect(docs.docs.get('secrets')?.rev).toBe(1) // Redis took nothing
    expect(a.env.OPENAI_API_KEY).toBe(OPENAI) // but this replica uses it at once
    docs.down = false
    await a.syncs.secrets.sync()
    expect(docs.docs.get('secrets')?.rev).toBe(2)
    const b = replica(docs)
    await b.syncs.secrets.sync()
    expect([b.env.OPENAI_API_KEY, b.env.GROQ_API_KEY]).toEqual([OPENAI, 'gsk-first-0000001'])
  })

  test('a copy sealed with another encryption key is refused and changes nothing', async () => {
    const docs = fakeDocs()
    const a = replica(docs, { key: 'another-encryption-key-entirely' })
    a.secrets.set('OPENAI_API_KEY', OPENAI)
    await settle()
    const b = replica(docs, { env: { OPENAI_API_KEY: 'sk-from-the-environment' } })
    await b.syncs.secrets.sync()
    expect(b.env.OPENAI_API_KEY).toBe('sk-from-the-environment')
  })
})

describe('the chat model choice and the voice switch follow too (M2-5)', () => {
  test('a model choice saved on replica A is the choice on replica B, and the file on B keeps it', async () => {
    const docs = fakeDocs()
    const a = replica(docs)
    const b = replica(docs)
    expect(b.llm.get().enabled).toBe(false)
    a.llm.set({ enabled: true, primary: { provider: 'openrouter', model: 'google/gemma-3-27b-it' } })
    await settle()
    await b.syncs.llm.sync()
    expect(b.llm.get()).toMatchObject({ enabled: true, primary: { provider: 'openrouter', model: 'google/gemma-3-27b-it' } })
    expect(JSON.parse(fs.readFileSync(b.llmFile, 'utf8')).enabled).toBe(true)
  })

  test('the voice switch turned off on one replica is off on the other', async () => {
    const docs = fakeDocs()
    const a = replica(docs)
    const b = replica(docs)
    expect(b.voice.get().voiceEnabled).toBe(true)
    a.voice.set({ voiceEnabled: false })
    await settle()
    await b.syncs.voice.sync()
    expect(b.voice.get().voiceEnabled).toBe(false)
  })

  test('a document that cannot be used is skipped, and the revision still moves on so it is not tried every round', async () => {
    const docs = fakeDocs()
    docs.docs.set('admin-settings', { rev: 4, value: '{not json' })
    const b = replica(docs)
    await b.syncs.voice.sync()
    expect(b.voice.get().voiceEnabled).toBe(true)
    expect(b.syncs.voice.revision).toBe(4)
  })
})

describe('the rounds', () => {
  test('a round never throws, even when the store does', async () => {
    const boom: SharedDocs = {
      publish: () => Promise.reject(new Error('down')),
      fetch: () => Promise.reject(new Error('down')),
      seed: () => Promise.reject(new Error('down')),
    }
    const sync = new DocSync('x', { read: () => 'x', apply: () => undefined }, boom)
    await sync.sync()
    sync.changed()
    await settle()
  })
  test('the look interval is 10 s unless SHARED_SYNC_MS says otherwise, never under a second', () => {
    expect(syncIntervalMs({})).toBe(10_000)
    expect(syncIntervalMs({ SHARED_SYNC_MS: '3000' })).toBe(3_000)
    expect(syncIntervalMs({ SHARED_SYNC_MS: '5' })).toBe(1_000)
    expect(syncIntervalMs({ SHARED_SYNC_MS: 'abc' })).toBe(10_000)
  })
})
