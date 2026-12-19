/**
 * Settings an admin saves from the panel (the API keys, the chat model choice, the voice switch) live in files in DATA_DIR, and a running
 * process keeps what it read. With more than one API replica, a change saved on replica A was invisible to replica B until B restarted (M2-5).
 *
 * DocSync keeps a copy of each such document in Redis with a revision number. A save publishes the new copy; every replica looks at the
 * revision every few seconds and takes a newer one. A replica that starts takes the shared copy if there is one; when Redis has none (a new
 * install, or Redis was emptied) it shares its own, so a single-replica deployment moves over without anyone re-entering anything.
 *
 * Without Redis nothing here runs and the files work exactly as before. When Redis cannot be reached, a change stays local and is sent again
 * on the next round (the later write wins, which fits settings an admin changes by hand).
 */
import { docFetch, docPublish, docSeed } from './redis'

export interface SharedDocs {
  /** Stores the document and raises its revision. Answers the new revision, or null when Redis cannot take it. */
  publish(name: string, value: string): Promise<number | null>
  /** `{ rev: 0 }` nothing shared, `{ rev }` the caller already has the latest, `{ rev, value }` a newer copy; null when Redis cannot say. */
  fetch(name: string, have: number): Promise<{ rev: number; value?: string } | null>
  /** Shares the document only when nothing is shared yet: true shared it, false somebody had, null when Redis cannot say. */
  seed(name: string, value: string): Promise<boolean | null>
}

export const redisDocs: SharedDocs = { publish: docPublish, fetch: docFetch, seed: docSeed }

export interface DocHooks {
  /**
   * The current document as text (what this process holds now), or null when nobody has saved anything here yet. A setting that only
   * follows the environment is not shared: the environment of the next start must still win over a copy made from an old one.
   */
  read(): string | null
  /** Takes a newer document from another replica: update memory and the local file. May throw on a document it cannot use. */
  apply(value: string): void
}

/** How often a replica looks for a change another one made (SHARED_SYNC_MS, default 10 s, at least 1 s). */
export const syncIntervalMs = (env: Record<string, string | undefined> = process.env): number => Math.max(1_000, Number(env.SHARED_SYNC_MS) || 10_000)

export class DocSync {
  private rev = 0
  private dirty = false
  private busy = false
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    readonly name: string,
    private readonly hooks: DocHooks,
    private readonly docs: SharedDocs = redisDocs,
  ) {}

  get revision(): number {
    return this.rev
  }

  /** A local save happened: send it now, and again on the next round if Redis could not take it. */
  changed(): void {
    this.dirty = true
    void this.sync()
  }

  /** One round: send a change that is waiting, else take a newer copy, else share this one when nothing is shared. Never throws. */
  async sync(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      // Twice at most: a save that arrives while this round is running is sent by the second pass.
      for (let pass = 0; pass < 2; pass++) {
        if (this.dirty) {
          this.dirty = false
          const mine = this.hooks.read()
          if (mine === null) continue
          const rev = await this.docs.publish(this.name, mine)
          if (rev === null) {
            this.dirty = true
            return
          }
          this.rev = rev
          continue
        }
        const got = await this.docs.fetch(this.name, this.rev)
        if (!got) return
        if (got.rev === 0) {
          const mine = this.hooks.read()
          if (mine !== null && (await this.docs.seed(this.name, mine))) this.rev = 1
        } else if (got.value !== undefined) {
          try {
            this.hooks.apply(got.value)
          } catch (e) {
            console.warn(`[shared] ${this.name}: the copy from another replica could not be used (${e instanceof Error ? e.message.slice(0, 120) : 'error'})`)
          }
          this.rev = got.rev
        } else {
          this.rev = got.rev
        }
        if (!this.dirty) return
      }
    } catch {
      /* a failed round is tried again on the next one */
    } finally {
      this.busy = false
    }
  }

  /** Takes or shares the document once, then looks again every `everyMs`. */
  async start(everyMs = syncIntervalMs()): Promise<void> {
    await this.sync()
    if (this.timer) return
    this.timer = setInterval(() => void this.sync(), everyMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}
