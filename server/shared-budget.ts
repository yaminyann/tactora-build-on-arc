/**
 * The day's chat-model calls and voice clips, counted in Redis so that every API replica draws on the same budget (M2-5).
 *
 * With one counter per process the real total could reach N times AGENT_LLM_DAILY_CALLS (or AGENT_STT_DAILY_CALLS) on N replicas, and a
 * wallet's share (M3-4) would multiply the same way. Here the day's total, one wallet's use and the sign-in-less callers' use are three
 * counters per UTC day, each raised by one script that refuses to pass its limit (the counters of the relayer use the same scripts).
 *
 * When Redis cannot answer, a call is counted by this process's own DailyBudget instead, so the chat keeps working with per-process counts.
 */
import { DailyBudget, type BudgetShares, type BudgetVerdict } from './agent-chat'
import { countDown, countOf, countUp, rkey } from './redis'

export interface BudgetKv {
  countUp(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; used: number; ttlMs: number } | null>
  countDown(key: string): Promise<void>
  countOf(key: string): Promise<number | null>
}

export const redisBudgetKv: BudgetKv = { countUp, countDown, countOf }

/** What index.ts needs from a budget: count one call, and how many are left. */
export interface Budget {
  reserve(wallet?: string | null): BudgetVerdict | Promise<BudgetVerdict>
  readonly remaining: number
}

const HOUR = 3_600_000

export class SharedBudget implements Budget {
  private readonly local: DailyBudget
  private seen: { day: string; used: number } | null = null

  constructor(
    private readonly kind: string,
    private readonly limit: number,
    shares: BudgetShares = {},
    private readonly kv: BudgetKv = redisBudgetKv,
    private readonly now: () => number = Date.now,
  ) {
    this.local = new DailyBudget(limit, now, shares)
  }

  private today(): { day: string; ttl: number } {
    const at = this.now()
    const day = new Date(at).toISOString().slice(0, 10)
    // The counters live until the day is over, plus an hour so a call a moment after midnight never meets a counter that is half gone.
    return { day, ttl: new Date(`${day}T00:00:00Z`).getTime() + 24 * HOUR - at + HOUR }
  }

  /** Counts one call for this wallet (or for a caller with no sign-in when none is given) unless a limit is reached. */
  async reserve(wallet?: string | null): Promise<BudgetVerdict> {
    const { day, ttl } = this.today()
    // The share is counted first and the day's total second. The other way round, a flood of calls with no sign-in would fill the
    // total for a moment before each was turned away at its share, and a wallet arriving then would be told the day is over.
    const mine = wallet ? rkey('budget', this.kind, day, 'w', wallet.toLowerCase()) : rkey('budget', this.kind, day, 'anon')
    const s = await this.kv.countUp(mine, wallet ? this.local.walletCap : this.local.anonCap, ttl)
    if (!s) return this.local.reserve(wallet)
    if (!s.ok) return wallet ? 'wallet' : 'anon'
    const total = rkey('budget', this.kind, day)
    const t = await this.kv.countUp(total, this.limit, ttl)
    if (!t || !t.ok) {
      await this.kv.countDown(mine)
      if (!t) return this.local.reserve(wallet)
      this.seen = { day, used: t.used }
      return 'full'
    }
    this.seen = { day, used: t.used }
    return 'ok'
  }

  /** Calls left today as this replica last saw them (it asks Redis on every call and on refresh()). */
  get remaining(): number {
    if (this.seen && this.seen.day === this.today().day) return Math.max(0, this.limit - this.seen.used)
    return this.local.remaining
  }

  /** Reads the day's count again, so the admin page is right on a replica that has served no call for a while. */
  async refresh(): Promise<void> {
    const { day } = this.today()
    const n = await this.kv.countOf(rkey('budget', this.kind, day))
    if (n !== null) this.seen = { day, used: n }
  }
}
