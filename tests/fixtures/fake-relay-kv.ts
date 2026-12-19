/**
 * A stand-in for Redis with the same one-step guarantees as the scripts in server/redis.ts: each method is atomic (nothing else runs
 * between its check and its change), and every method first waits a tick, like a network round trip, so requests from several "replicas"
 * interleave. Two RedisRelayState objects on one FakeRelayKv are two API processes on one Redis.
 */
import type { RelayKv } from '../../server/relay-state'

interface Entry {
  value: string
  expiresAt: number
}

export class FakeRelayKv implements RelayKv {
  /** A Redis that does not answer: every method returns null (or does nothing). */
  down = false
  calls = 0
  private data = new Map<string, Entry>()

  constructor(private readonly clock: () => number = Date.now) {}

  private live(key: string): Entry | undefined {
    const e = this.data.get(key)
    if (e && e.expiresAt <= this.clock()) {
      this.data.delete(key)
      return undefined
    }
    return e
  }

  private async hop(): Promise<boolean> {
    this.calls += 1
    await new Promise((resolve) => setTimeout(resolve, 0))
    return !this.down
  }

  /** Puts a key in place, as another process would have. */
  seed(key: string, value: string, ttlMs: number): void {
    this.data.set(key, { value, expiresAt: this.clock() + ttlMs })
  }

  keys(): string[] {
    return [...this.data.keys()].filter((k) => this.live(k))
  }

  async countUp(key: string, limit: number, windowMs: number) {
    if (!(await this.hop())) return null
    const e = this.live(key)
    const n = Number(e?.value ?? 0)
    if (n >= limit) return { ok: false, used: n, ttlMs: e ? e.expiresAt - this.clock() : windowMs }
    if (e) {
      e.value = String(n + 1)
      return { ok: true, used: n + 1, ttlMs: e.expiresAt - this.clock() }
    }
    this.data.set(key, { value: '1', expiresAt: this.clock() + windowMs })
    return { ok: true, used: 1, ttlMs: windowMs }
  }

  async countDown(key: string): Promise<void> {
    if (!(await this.hop())) return
    const e = this.live(key)
    if (e && Number(e.value) > 0) e.value = String(Number(e.value) - 1)
  }

  async countOf(key: string) {
    if (!(await this.hop())) return null
    return Number(this.live(key)?.value ?? 0)
  }

  async claim(key: string, owner: string, ttlMs: number) {
    if (!(await this.hop())) return null
    if (this.live(key)) return false
    this.data.set(key, { value: owner, expiresAt: this.clock() + ttlMs })
    return true
  }

  async unclaim(key: string, owner: string): Promise<void> {
    if (!(await this.hop())) return
    if (this.live(key)?.value === owner) this.data.delete(key)
  }

  async raiseTo(key: string, value: number, ttlMs: number): Promise<void> {
    if (!(await this.hop())) return
    const e = this.live(key)
    if (e === undefined || value > Number(e.value)) this.data.set(key, { value: String(value), expiresAt: this.clock() + ttlMs })
  }

  async numberOf(key: string) {
    if (!(await this.hop())) return null
    const e = this.live(key)
    return e ? Number(e.value) : -1
  }
}
