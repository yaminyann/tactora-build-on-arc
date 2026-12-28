/**
 * Short-lived answers of the chat model. The same question with the same live data (coin, rounded market figures, page,
 * account snapshot, history) asked again within a few seconds is answered without another model call, and identical
 * questions asked at the same moment share one call. The key is a hash of everything the model would be sent plus the
 * chosen models, so no text is kept in a key. Only a checked answer is stored: in memory, and in Redis when it is set up so
 * every API replica can use it.
 */
import { createHash } from 'node:crypto'
import { buildMessages, type AgentChatInput, type AgentChatOutput } from './agent-chat'
import type { LlmConfig } from './agent-llm'
import { intFrom } from './limiter'
import { getJson, redisConfigured, rkey, setJson } from './redis'

export interface CachedAnswer {
  out: AgentChatOutput
  via: 'primary' | 'fallback'
}

/** AGENT_CACHE_TTL_S: how long an answer is reused, 45 seconds by default, 0 to switch the cache off, at most ten minutes. */
export const answerTtlMs = (env: Record<string, string | undefined> = process.env): number => intFrom(env.AGENT_CACHE_TTL_S?.trim() || undefined, 45, 0, 600) * 1_000

export function answerKey(cfg: LlmConfig, input: AgentChatInput): string {
  const slots = [cfg.primary, cfg.fallback].map((s) => (s ? `${s.provider}:${s.model}` : '-')).join('|')
  return createHash('sha256').update(JSON.stringify([slots, buildMessages(input)])).digest('hex')
}

export class AnswerCache {
  private readonly entries = new Map<string, { value: CachedAnswer; expires: number }>()
  private readonly asking = new Map<string, Promise<CachedAnswer | null>>()

  constructor(
    readonly ttlMs: number = answerTtlMs(),
    private readonly maxEntries = 500,
    private readonly now: () => number = Date.now,
  ) {}

  /** A stored answer, or the one another request is getting right now, or null. */
  async find(key: string): Promise<CachedAnswer | null> {
    if (this.ttlMs <= 0) return null
    const hit = this.entries.get(key)
    if (hit && hit.expires > this.now()) return hit.value
    const waiting = this.asking.get(key)
    if (waiting) return waiting
    if (!redisConfigured()) return null
    const shared = await getJson<CachedAnswer>(rkey('cache', 'agent', key))
    return shared && typeof shared.out?.reply === 'string' ? shared : null
  }

  /** This request is asking now: others with the same question wait for it. Call the result once, with the answer or null. */
  claim(key: string): (answer: CachedAnswer | null) => void {
    if (this.ttlMs <= 0) return () => undefined
    let resolve: (value: CachedAnswer | null) => void = () => undefined
    const pending = new Promise<CachedAnswer | null>((done) => (resolve = done))
    this.asking.set(key, pending)
    return (answer) => {
      if (this.asking.get(key) === pending) this.asking.delete(key)
      if (answer) this.store(key, answer)
      resolve(answer)
    }
  }

  private store(key: string, value: CachedAnswer): void {
    this.entries.delete(key)
    this.entries.set(key, { value, expires: this.now() + this.ttlMs })
    if (redisConfigured()) void setJson(rkey('cache', 'agent', key), value, this.ttlMs)
    if (this.entries.size <= this.maxEntries) return
    const now = this.now()
    for (const [k, v] of this.entries) if (v.expires <= now) this.entries.delete(k)
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string)
  }

  get size(): number {
    return this.entries.size
  }

  /** Forgets the answers held here (those in Redis expire by themselves within the time limit). Returns how many went. */
  clear(): number {
    const n = this.entries.size
    this.entries.clear()
    return n
  }
}
