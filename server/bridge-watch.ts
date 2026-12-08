/**
 * Finishes bridge deposits on the server, so a trader who closes the tab after the burn still gets their USDC on Arc.
 *
 * The browser tells this server "watch this burn" right after it confirms. The server then asks Circle's attestation service until the
 * burn is signed and has the relayer mint it. Nothing here can redirect funds: the mint goes to the address named inside Circle's own
 * signed message, and Relayer.mint() re-checks the message (destination, token messenger, receiver) before it spends any gas.
 *
 * Kept in memory on purpose. A restart forgets the list, and the browser registers its waiting transfers again the next time the Bridge
 * page is open, so nothing is lost for good: the USDC is burned and attested, and can always be minted from the trader's own wallet.
 */
import type { Hex } from 'viem'
import { CCTP_ROUTES, type Attestation, type CctpEnv } from '../src/trading/cctp'

export type Attest = Attestation
export type MintResult = { ok: true } | { ok: false; status: number }

export interface WatchDeps {
  env: CctpEnv
  attest(domain: number, tx: Hex): Promise<Attest>
  mint(message: Hex, attestation: Hex): Promise<MintResult>
  now?: () => number
}

interface Item {
  domain: number
  tx: Hex
  addedAt: number
  nextAt: number
  /** Circle has the burn (it answered with a signed message at least once). */
  seen: boolean
  failures: number
}

export const WATCH_MAX = 2000
const GIVE_UP_MS = 24 * 3_600_000
const UNSEEN_MS = 3 * 3_600_000
const MAX_FAILURES = 6
const PER_TICK = 25

export class BridgeWatcher {
  private readonly items = new Map<string, Item>()
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false
  readonly done = { minted: 0, already: 0, dropped: 0 }

  constructor(private readonly deps: WatchDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  get size(): number {
    return this.items.size
  }

  /** Starts watching a burn. Returns what happened, so the caller can answer the browser. */
  add(domain: number, tx: string): 'added' | 'known' | 'full' | 'invalid' {
    if (!/^0x[0-9a-fA-F]{64}$/.test(tx) || !CCTP_ROUTES.some((r) => r.env === this.deps.env && r.domain === domain)) return 'invalid'
    const id = `${domain}:${tx.toLowerCase()}`
    if (this.items.has(id)) return 'known'
    if (this.items.size >= WATCH_MAX) return 'full'
    const at = this.now()
    this.items.set(id, { domain, tx: tx.toLowerCase() as Hex, addedAt: at, nextAt: at, seen: false, failures: 0 })
    return 'added'
  }

  start(everyMs = 6_000): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), everyMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** One pass over the items that are due. Safe to call while another pass is still running (it returns at once). */
  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const at = this.now()
      let handled = 0
      for (const [id, it] of [...this.items]) {
        if (at - it.addedAt > GIVE_UP_MS || (!it.seen && at - it.addedAt > UNSEEN_MS)) {
          this.items.delete(id)
          this.done.dropped += 1
          continue
        }
        if (it.nextAt > at || handled >= PER_TICK) continue
        handled += 1
        await this.one(id, it)
      }
    } finally {
      this.running = false
    }
  }

  private retryIn(it: Item, ms: number): void {
    it.nextAt = this.now() + ms
  }

  private async one(id: string, it: Item): Promise<void> {
    let a: Attest
    try {
      a = await this.deps.attest(it.domain, it.tx)
    } catch {
      this.retryIn(it, 15_000)
      return
    }
    if (a.status !== 'complete' || !a.message || !a.attestation) {
      this.retryIn(it, 8_000)
      return
    }
    it.seen = true
    // Circle already shows a mint transaction: someone (the trader, or an earlier pass) finished it.
    if (a.destinationMintTxHash) {
      this.items.delete(id)
      this.done.already += 1
      return
    }
    let out: MintResult
    try {
      out = await this.deps.mint(a.message, a.attestation)
    } catch {
      out = { ok: false, status: 502 }
    }
    if (out.ok) {
      this.items.delete(id)
      this.done.minted += 1
      return
    }
    if (out.status === 409) {
      this.items.delete(id)
      this.done.already += 1
      return
    }
    // 429, 502, 503: the relayer is busy, out of daily budget or out of gas. Try again later, without giving up.
    if (out.status === 429 || out.status === 502 || out.status === 503) {
      this.retryIn(it, Math.min(120_000, 15_000 * 2 ** Math.min(it.failures, 3)))
      it.failures += 1
      return
    }
    // 400, 403, 422: this relayer will not accept the message. A few tries (a 422 can be a slow node), then drop it.
    it.failures += 1
    if (it.failures >= MAX_FAILURES) {
      this.items.delete(id)
      this.done.dropped += 1
      return
    }
    this.retryIn(it, 20_000)
  }
}
