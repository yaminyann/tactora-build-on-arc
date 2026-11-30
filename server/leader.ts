/**
 * Leader election on a Redis lock. Several workers of the same kind can run; only the holder of the lock does the work
 * (sends transactions, indexes blocks). The holder renews the lock every third of the TTL. If it dies or loses Redis,
 * the lock expires and a standby takes over within the TTL. Without Redis every process is its own leader.
 */
import { randomBytes } from 'node:crypto'
import { releaseLock, renewLock, tryLock } from './redis'

export class LeaderElection {
  private timer: ReturnType<typeof setInterval> | null = null
  private leader = false
  private busy = false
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
      const now = this.leader ? await renewLock(this.name, this.id, this.ttlMs) : await tryLock(this.name, this.id, this.ttlMs)
      if (now !== this.leader) {
        this.leader = now
        this.onChange(now)
      }
    } finally {
      this.busy = false
    }
  }
}
