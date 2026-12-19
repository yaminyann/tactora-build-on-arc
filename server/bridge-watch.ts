/**
 * Finishes bridge deposits on the server, so a trader who closes the tab after the burn still gets their USDC on Arc.
 *
 * The browser tells this server "watch this burn" right after it confirms. The server first checks on the source chain that the hash is
 * a real burn (bridge-source.ts, M3-5), then asks Circle's attestation service until the burn is signed and has the relayer mint it. Nothing here can redirect funds: the mint goes to the address named inside Circle's own
 * signed message, and Relayer.mint() re-checks the message (destination, token messenger, receiver) before it spends any gas.
 *
 * Kept in memory on purpose. A restart forgets the list, and the browser registers its waiting transfers again the next time the Bridge
 * page is open, so nothing is lost for good: the USDC is burned and attested, and can always be minted from the trader's own wallet.
 */
import type { Hex } from 'viem'
import { CCTP_ROUTES, type Attestation, type CctpEnv } from '../src/trading/cctp'
import type { BurnCheck } from './bridge-source'

export type Attest = Attestation
export type MintResult = { ok: true } | { ok: false; status: number }

export interface WatchDeps {
  env: CctpEnv
  attest(domain: number, tx: Hex): Promise<Attest>
  /** Is this hash a successful burn on the source chain? Asked before Circle is. */
  burn(domain: number, tx: Hex): Promise<BurnCheck>
  mint(message: Hex, attestation: Hex): Promise<MintResult>
  now?: () => number
}

interface Item {
  domain: number
  tx: Hex
  addedAt: number
  nextAt: number
  /** The source chain has this burn (its receipt succeeded and carries a TokenMessenger log). Until then Circle is not asked. */
  checked: boolean
  /** Circle has the burn (it answered with a signed message at least once). */
  seen: boolean
  failures: number
}

export const WATCH_MAX = 2000
/** Hashes the source chain has not confirmed yet. They are the only ones a flood of made-up hashes can fill, so they have their own small limit. */
export const UNCHECKED_MAX = 200
/** A hash the source chain does not confirm within this time is dropped (a real burn is there within a minute or two). */
const UNCHECKED_MS = 10 * 60_000
const GIVE_UP_MS = 24 * 3_600_000
const UNSEEN_MS = 3 * 3_600_000
const MAX_FAILURES = 6
const PER_TICK = 25

export class BridgeWatcher {
  private readonly items = new Map<string, Item>()
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false
  readonly done = { minted: 0, already: 0, dropped: 0, notBurn: 0 }

  constructor(private readonly deps: WatchDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  get size(): number {
    return this.items.size
  }

  /** Hashes still waiting for the source chain to confirm them. */
  get unchecked(): number {
    let n = 0
    for (const it of this.items.values()) if (!it.checked) n += 1
    return n
  }

  /** Starts watching a burn. Returns what happened, so the caller can answer the browser. */
  add(domain: number, tx: string): 'added' | 'known' | 'full' | 'invalid' {
    if (!/^0x[0-9a-fA-F]{64}$/.test(tx) || !CCTP_ROUTES.some((r) => r.env === this.deps.env && r.domain === domain)) return 'invalid'
    const id = `${domain}:${tx.toLowerCase()}`
    if (this.items.has(id)) return 'known'
    if (this.items.size >= WATCH_MAX || this.unchecked >= UNCHECKED_MAX) return 'full'
    const at = this.now()
    this.items.set(id, { domain, tx: tx.toLowerCase() as Hex, addedAt: at, nextAt: at, checked: false, seen: false, failures: 0 })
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
        if (at - it.addedAt > GIVE_UP_MS || (!it.checked && at - it.addedAt > UNCHECKED_MS) || (it.checked && !it.seen && at - it.addedAt > UNSEEN_MS)) {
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

  /** The source chain decides first. Returns true when this pass may go on to Circle. */
  private async confirm(id: string, it: Item): Promise<boolean> {
    let verdict: BurnCheck
    try {
      verdict = await this.deps.burn(it.domain, it.tx)
    } catch {
      verdict = 'unknown'
    }
    if (verdict === 'burn') {
      it.checked = true
      return true
    }
    if (verdict === 'not_burn') {
      this.items.delete(id)
      this.done.notBurn += 1
      this.done.dropped += 1
      return false
    }
    // 'missing' (the node has not seen the block yet) or 'unknown' (the node could not be asked): ask again shortly.
    this.retryIn(it, 10_000)
    return false
  }

  private async one(id: string, it: Item): Promise<void> {
    if (!it.checked && !(await this.confirm(id, it))) return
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
