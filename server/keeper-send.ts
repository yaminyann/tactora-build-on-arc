/**
 * Waiting for a keeper transaction, and sending it again with a higher fee when it is stuck (M1-10).
 *
 * The keeper used to wait 60 seconds, call the item failed and move on. A transaction that nobody mines (priced under the base fee
 * after a jump, or dropped by one node) keeps its nonce, so every later transaction from the same wallet queues behind it. After the
 * wait, if the transaction is still not in a block, it is sent again with the same nonce and fees raised by KEEPER_REPLACE_BUMP_PERCENT,
 * but only when the call would still succeed (someone else may have filled the order meanwhile). Only one of the two can be mined,
 * since they share a nonce. Arc finalises in about a second, so this is rare: it exists so a keeper does not stall silently.
 */
import type { Hex } from 'viem'

export interface Fees {
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

/** Raises both fee fields by `percent`, rounded up. Nodes ask for at least 10% on each to accept a replacement. */
export function bumpFees(fees: Fees, percent: number): Fees {
  const p = BigInt(Math.max(0, Math.round(percent)))
  const up = (v: bigint) => (v === 0n ? 0n : v + (v * p + 99n) / 100n)
  return { maxFeePerGas: up(fees.maxFeePerGas), maxPriorityFeePerGas: up(fees.maxPriorityFeePerGas) }
}

/** KEEPER_REPLACE_BUMP_PERCENT: 0 turns replacement off, otherwise 10 to 300 (default 25). */
export function replaceBumpPercent(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 25
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return 25
  if (n === 0) return 0
  return Math.min(300, Math.max(10, Math.round(n)))
}

export interface ReceiptClient {
  waitForTransactionReceipt(a: { hash: Hex; timeout: number }): Promise<{ status: string; transactionHash?: Hex }>
  /** Rejects when the transaction is not in a block (as viem does). */
  getTransactionReceipt(a: { hash: Hex }): Promise<{ status: string }>
}

export interface ConfirmResult {
  /** Mined and succeeded. */
  ok: boolean
  /** The transaction that was mined, or the last one sent when none was. */
  hash: Hex
  /** A second transaction with a higher fee was sent. */
  replaced: boolean
}

/**
 * Waits for `hash`. On a timeout with the transaction still out of a block, calls `stillWorks` and, if the call would still succeed,
 * `resend` with the raised fees, then waits for either of the two. Never sends more than one replacement.
 */
export async function confirmOrReplace(
  client: ReceiptClient,
  hash: Hex,
  o: {
    fees: Fees
    timeoutMs: number
    bumpPercent: number
    /** Would the call still succeed now? A false answer or an error means do not send it again. */
    stillWorks: () => Promise<boolean>
    resend: (fees: Fees) => Promise<Hex>
  },
): Promise<ConfirmResult> {
  try {
    return { ok: (await client.waitForTransactionReceipt({ hash, timeout: o.timeoutMs })).status === 'success', hash, replaced: false }
  } catch {
    // Not seen in a block in time (or the node failed to answer). Look again before deciding anything.
  }
  const mined = await client.getTransactionReceipt({ hash }).catch(() => null)
  if (mined) return { ok: mined.status === 'success', hash, replaced: false }
  if (o.bumpPercent <= 0) return { ok: false, hash, replaced: false }
  if (!(await o.stillWorks().catch(() => false))) return { ok: false, hash, replaced: false }
  let again: Hex
  try {
    again = await o.resend(bumpFees(o.fees, o.bumpPercent))
  } catch {
    // "nonce too low" and "already known" mean the first one was mined or is being: look once more.
    const late = await client.getTransactionReceipt({ hash }).catch(() => null)
    return { ok: late?.status === 'success', hash, replaced: false }
  }
  const watch = async (h: Hex) => {
    const r = await client.waitForTransactionReceipt({ hash: h, timeout: o.timeoutMs })
    return { ok: r.status === 'success', hash: r.transactionHash ?? h }
  }
  try {
    const won = await firstFulfilled([watch(hash), watch(again)])
    return { ok: won.ok, hash: won.hash, replaced: true }
  } catch {
    return { ok: false, hash: again, replaced: true }
  }
}

/** The first promise to succeed wins; rejects only when every one rejected (Promise.any needs a newer lib setting than this project uses). */
function firstFulfilled<T>(promises: Promise<T>[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let failed = 0
    for (const p of promises) {
      p.then(resolve, () => {
        failed += 1
        if (failed === promises.length) reject(new Error('none of the transactions was mined in time'))
      })
    }
  })
}
