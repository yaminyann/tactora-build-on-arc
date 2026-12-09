/**
 * Leader election on a Redis lock. Several workers of the same kind can run; only the holder of the lock does the work
 * (sends transactions, indexes blocks). The holder renews the lock every third of the TTL. If it dies or loses Redis,
 * the lock expires and a standby takes over within the TTL. Without Redis every process is its own leader.
 */
import { randomBytes } from 'node:crypto'
import { redis, redisConfigured, releaseLock, renewLock, tryLock } from './redis'

export class LeaderElection {
  private timer: ReturnType<typeof setInterval> | null = null
  private leader = false
  private busy = false
  /** When the lock was last confirmed ours. During a Redis outage a leader keeps working until a TTL has passed since this. */
  private confirmedAt = 0
  readonly id = randomBytes(8).toString('hex')

  constructor(
    private readonly name: string,
    private readonly onChange: (leader: boolean) => void,
    private readonly ttlMs = 30_000,
  ) {}

  get isLeader(): boolean {
    return this.leader
  }

  start(): void {
    if (this.timer) return
    void this.step()
    this.timer = setInterval(() => void this.step(), Math.max(1000, Math.floor(this.ttlMs / 3)))
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.leader) {
      this.leader = false
      await releaseLock(this.name, this.id)
      this.onChange(false)
    }
  }

  /** Give up leadership now (used when an operator pauses the component) and let a standby take it. */
  async yieldNow(): Promise<void> {
    if (!this.leader) return
    this.leader = false
    await releaseLock(this.name, this.id)
    this.onChange(false)
  }

  private async step(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      // Redis not answering is not the same as the lock being taken. A leader that cannot reach Redis keeps going for one TTL (nobody
      // else can have won the lock in that time, and the lock key would have expired by then anyway), then stands down.
      const reachable = !redisConfigured() || (await redis()) !== null
      let now: boolean
      if (!reachable) now = this.leader && Date.now() - this.confirmedAt < this.ttlMs
      else {
        now = this.leader ? await renewLock(this.name, this.id, this.ttlMs) : await tryLock(this.name, this.id, this.ttlMs)
        if (now) this.confirmedAt = Date.now()
      }
      if (now !== this.leader) {
        this.leader = now
        this.onChange(now)
      }
    } catch (e) {
      // Never let one failed round become an unhandled rejection: the next round tries again.
      console.error(`[leader:${this.name}] election round failed: ${e instanceof Error ? e.message.slice(0, 160) : 'unknown error'}`)
    } finally {
      this.busy = false
    }
  }
}
