/**
 * A cap on how many calls to one upstream (the language model) run at once, with a short queue behind it.
 *
 * Every chat request is async, so a slow model never blocks another visitor's request. But the model provider, and this process's
 * memory, still have limits: without a cap, a burst of a thousand questions becomes a thousand open connections at once and the
 * provider starts refusing all of them. With the cap, up to `max` run together, a bounded number wait their turn for a few
 * seconds, and anything beyond that is told "busy" at once instead of piling up.
 */
export class BusyError extends Error {
  constructor() {
    super('busy')
    this.name = 'BusyError'
  }
}

export class ConcurrencyLimit {
  private active = 0
  private readonly waiting: { resolve: () => void; timer: ReturnType<typeof setTimeout> }[] = []

  constructor(
    private readonly max: number,
    private readonly maxQueue: number,
    private readonly waitMs: number,
  ) {}

  /** The most calls that may run at once. */
  get capacity(): number {
    return this.max
  }
  get running(): number {
    return this.active
  }
  get queued(): number {
    return this.waiting.length
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active += 1
      return Promise.resolve()
    }
    if (this.waiting.length >= this.maxQueue) return Promise.reject(new BusyError())
    return new Promise<void>((resolve, reject) => {
      const entry = {
        resolve: () => {
          clearTimeout(entry.timer)
          resolve()
        },
        timer: setTimeout(() => {
          const i = this.waiting.indexOf(entry)
          if (i >= 0) this.waiting.splice(i, 1)
          reject(new BusyError())
        }, this.waitMs),
      }
      this.waiting.push(entry)
    })
  }

  private release(): void {
    const next = this.waiting.shift()
    // The slot passes straight to the next in line, so `active` does not change.
    if (next) next.resolve()
    else this.active -= 1
  }

  /** Runs `fn` when a slot is free. Rejects with BusyError if the queue is full or the wait is too long. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }
}

/** Reads a positive whole number from an environment value, or the fallback. */
export const intFrom = (raw: string | undefined, fallback: number, min = 1, max = 100_000): number => {
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) && n >= min ? Math.min(n, max) : fallback
}
