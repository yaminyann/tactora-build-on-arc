/**
 * Leader election on a Redis lock. Several workers of the same kind can run; only the holder of the lock does the work
 * (sends transactions, indexes blocks). The holder renews the lock every third of the TTL. If it dies or loses Redis,
 * the lock expires and a standby takes over within the TTL. Without Redis every process is its own leader.
 *
 * The leader works on a lease that ends before the lock can: a leader that has not had the lock confirmed for `ttl - margin`
 * (a slow or unreachable Redis, a stalled process) stands down on its own timer, at the latest `margin` before the key can
 * expire and a standby can take it. Two workers are therefore never leader at the same moment, as long as their clocks run at
 * the same speed. The lease is counted from the moment the confirming request was sent, not from the reply.
 */
import { randomBytes } from 'node:crypto'
import { redis, redisConfigured, releaseLock, renewLock, tryLock } from './redis'

export interface Clock {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (t: unknown) => void
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (t: unknown) => void
}

export interface ElectionDeps {
  configured: () => boolean
  reachable: () => Promise<boolean>
  tryLock: typeof tryLock
  renewLock: typeof renewLock
  releaseLock: typeof releaseLock
  clock: Clock
  log: (line: string) => void
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (t) => clearInterval(t as ReturnType<typeof setInterval>),
}

const realDeps: ElectionDeps = {
  configured: redisConfigured,
  reachable: async () => (await redis()) !== null,
  tryLock,
  renewLock,
  releaseLock,
  clock: realClock,
  log: (line) => console.error(line),
}

/** How long before the lock can expire a leader stands down: a sixth of the TTL, at most 5 s. */
export const leaseMargin = (ttlMs: number): number => Math.min(5_000, Math.floor(ttlMs / 6))

export class LeaderElection {
  private timer: unknown = null
  private leaseTimer: unknown = null
  private leader = false
  private busy = false
  /** Bumped whenever leadership is given up on purpose, so a round that was already waiting on Redis cannot take it back. */
  private epoch = 0
  /** When the lock was last confirmed ours (the time the confirming request was sent). */
  private confirmedAt = 0
  /** True while the key in Redis may still carry this id: after leading, until it is lost, released or taken by another. */
  private mayHold = false
  readonly id = randomBytes(8).toString('hex')
  private readonly d: ElectionDeps
  private readonly leaseMs: number
  private readonly stepMs: number

  constructor(
    private readonly name: string,
    private readonly onChange: (leader: boolean) => void,
    private readonly ttlMs = 30_000,
    deps: Partial<ElectionDeps> = {},
  ) {
    this.d = { ...realDeps, ...deps }
    this.leaseMs = ttlMs - leaseMargin(ttlMs)
    this.stepMs = Math.max(1000, Math.floor(ttlMs / 3))
  }

  get isLeader(): boolean {
    return this.leader
  }

  start(): void {
    if (this.timer) return
    void this.step()
    this.timer = this.d.clock.setInterval(() => void this.step(), this.stepMs)
  }

  async stop(): Promise<void> {
    if (this.timer) this.d.clock.clearInterval(this.timer)
    this.timer = null
    await this.giveUp()
  }

  /** Give up leadership now (used when an operator pauses the component) and let a standby take it. */
  async yieldNow(): Promise<void> {
    if (!this.leader) return
    await this.giveUp()
  }

  private async giveUp(): Promise<void> {
    this.clearLease()
    this.epoch += 1
    const hold = this.leader || this.mayHold
    const was = this.leader
    this.leader = false
    this.mayHold = false
    // The work stops first; handing the lock back may be slow, and a Redis that does not answer must not hold anything up.
    if (was) this.onChange(false)
    if (hold) {
      let cut: unknown = null
      await Promise.race([this.d.releaseLock(this.name, this.id).catch(() => undefined), new Promise<void>((res) => (cut = this.d.clock.setTimeout(res, this.stepMs)))])
      if (cut) this.d.clock.clearTimeout(cut)
    }
  }

  private clearLease(): void {
    if (this.leaseTimer) this.d.clock.clearTimeout(this.leaseTimer)
    this.leaseTimer = null
  }

  /** Stands the leader down when its lease has run out, whatever the step loop is doing (it may be waiting on a slow Redis). */
  private armLease(): void {
    this.clearLease()
    const left = Math.max(0, this.confirmedAt + this.leaseMs - this.d.clock.now())
    this.leaseTimer = this.d.clock.setTimeout(() => {
      this.leaseTimer = null
      if (!this.leader) return
      if (this.d.clock.now() - this.confirmedAt < this.leaseMs) return this.armLease()
      this.leader = false
      this.d.log(`[leader:${this.name}] lease ran out without a confirmation from Redis: standing down`)
      this.onChange(false)
    }, left)
  }

  /** One round with Redis: the lock was confirmed ours (true), taken or refused (false), or Redis could not be reached. */
  private async contact(): Promise<boolean | 'unreachable'> {
    const d = this.d
    if (d.configured() && !(await d.reachable())) return 'unreachable'
    const sentAt = d.clock.now()
    let got = false
    if (this.leader || this.mayHold) got = await d.renewLock(this.name, this.id, this.ttlMs)
    if (!got) {
      const wasLeader = this.leader
      this.mayHold = false
      if (!wasLeader) {
        // If this call is cut short it may still have taken the lock, so the next round renews before it asks again.
        this.mayHold = true
        got = await d.tryLock(this.name, this.id, this.ttlMs)
        this.mayHold = got
      }
    } else this.mayHold = true
    if (got) this.confirmedAt = Math.max(this.confirmedAt, sentAt)
    return got
  }

  private async step(): Promise<void> {
    if (this.busy) return
    this.busy = true
    let cut: unknown = null
    const epoch = this.epoch
    try {
      // A Redis call that never answers must not freeze the election: the round is given up after one step, and the lease
      // above stands the leader down meanwhile.
      const outcome = await Promise.race([
        this.contact(),
        new Promise<never>((_, reject) => {
          cut = this.d.clock.setTimeout(() => reject(new Error('Redis did not answer in time')), this.stepMs)
        }),
      ])
      // The worker gave leadership up (paused, stopped) while this round waited on Redis: its answer is out of date.
      if (epoch !== this.epoch) return
      // Redis not answering is not the same as the lock being taken. A leader that cannot reach Redis keeps going while its lease
      // lasts (nobody else can have won the lock in that time), then stands down.
      const now = outcome === 'unreachable' ? this.leader && this.d.clock.now() - this.confirmedAt < this.leaseMs : outcome
      if (now !== this.leader) {
        this.leader = now
        if (!now) this.clearLease()
        this.onChange(now)
      }
      if (now && outcome !== 'unreachable' && this.d.configured()) this.armLease()
    } catch (e) {
      // Never let one failed round become an unhandled rejection: the next round tries again.
      this.d.log(`[leader:${this.name}] election round failed: ${e instanceof Error ? e.message.slice(0, 160) : 'unknown error'}`)
    } finally {
      if (cut) this.d.clock.clearTimeout(cut)
      this.busy = false
    }
  }
}
