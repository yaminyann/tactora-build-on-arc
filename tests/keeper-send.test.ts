import { describe, expect, test } from 'bun:test'
import type { Hex } from 'viem'
import { bumpFees, confirmOrReplace, replaceBumpPercent, type Fees, type ReceiptClient } from '../server/keeper-send'

// Waiting for a keeper transaction and sending it again with a higher fee when it is stuck (M1-10).

const H1 = `0x${'01'.repeat(32)}` as Hex
const H2 = `0x${'02'.repeat(32)}` as Hex
const FEES: Fees = { maxFeePerGas: 40n * 10n ** 9n, maxPriorityFeePerGas: 2n * 10n ** 9n }

describe('fee bump', () => {
  test('raises both fields by the percent, rounded up', () => {
    expect(bumpFees(FEES, 25)).toEqual({ maxFeePerGas: 50n * 10n ** 9n, maxPriorityFeePerGas: 2_500_000_000n })
    expect(bumpFees({ maxFeePerGas: 7n, maxPriorityFeePerGas: 3n }, 10)).toEqual({ maxFeePerGas: 8n, maxPriorityFeePerGas: 4n })
    // A zero tip stays zero: nodes accept 0 over 0, and there is nothing to raise.
    expect(bumpFees({ maxFeePerGas: 100n, maxPriorityFeePerGas: 0n }, 25)).toEqual({ maxFeePerGas: 125n, maxPriorityFeePerGas: 0n })
  })

  test('the setting is read safely: unset is 25, 0 is off, anything else is held between 10 and 300', () => {
    expect(replaceBumpPercent(undefined)).toBe(25)
    expect(replaceBumpPercent('')).toBe(25)
    expect(replaceBumpPercent('abc')).toBe(25)
    expect(replaceBumpPercent('-5')).toBe(25)
    expect(replaceBumpPercent('0')).toBe(0)
    expect(replaceBumpPercent('3')).toBe(10)
    expect(replaceBumpPercent('50')).toBe(50)
    expect(replaceBumpPercent('9999')).toBe(300)
  })
})

interface Fake extends ReceiptClient {
  waits: Hex[]
  looked: Hex[]
}

function fake(o: { waitFor?: (h: Hex) => Promise<{ status: string; transactionHash?: Hex }>; receipt?: (h: Hex) => Promise<{ status: string }> }): Fake {
  const f: Fake = {
    waits: [],
    looked: [],
    waitForTransactionReceipt: async ({ hash }) => {
      f.waits.push(hash)
      return o.waitFor ? o.waitFor(hash) : { status: 'success' }
    },
    getTransactionReceipt: async ({ hash }) => {
      f.looked.push(hash)
      if (o.receipt) return o.receipt(hash)
      throw new Error('not found')
    },
  }
  return f
}

const never = () => Promise.reject(new Error('Timed out'))
const base = { fees: FEES, timeoutMs: 1000, bumpPercent: 25 }

describe('confirm or replace', () => {
  test('a transaction mined in time is confirmed and nothing is sent again', async () => {
    const c = fake({})
    let sent = 0
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async () => (sent++, H2) })
    expect(r).toEqual({ ok: true, hash: H1, replaced: false })
    expect(sent).toBe(0)
  })

  test('a transaction that was mined but reverted is a failure, and is not sent again', async () => {
    const c = fake({ waitFor: async () => ({ status: 'reverted' }) })
    let sent = 0
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async () => (sent++, H2) })
    expect(r).toEqual({ ok: false, hash: H1, replaced: false })
    expect(sent).toBe(0)
  })

  test('after a timeout it looks again, and a transaction that has been mined by now is taken as it is', async () => {
    const c = fake({ waitFor: never, receipt: async () => ({ status: 'success' }) })
    let sent = 0
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async () => (sent++, H2) })
    expect(r).toEqual({ ok: true, hash: H1, replaced: false })
    expect(sent).toBe(0)
  })

  test('a stuck transaction is sent again once with fees raised, and the one that is mined wins', async () => {
    const c = fake({ waitFor: async (h) => (h === H1 ? never() : { status: 'success' }) })
    const seen: Fees[] = []
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async (f) => (seen.push(f), H2) })
    expect(seen).toEqual([bumpFees(FEES, 25)])
    expect(r).toEqual({ ok: true, hash: H2, replaced: true })
  })

  test('the first transaction can still be the one that lands after the second was sent', async () => {
    const c = fake({
      waitFor: async (h) => {
        if (h === H2) return never()
        // The first one is mined a moment later: the wait on it is the second call.
        return c.waits.filter((x) => x === H1).length >= 2 ? { status: 'success' } : never()
      },
    })
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async () => H2 })
    expect(r).toEqual({ ok: true, hash: H1, replaced: true })
  })

  test('a replacement is not sent when the setting is 0, and the failure is reported', async () => {
    const c = fake({ waitFor: never })
    let sent = 0
    const r = await confirmOrReplace(c, H1, { ...base, bumpPercent: 0, stillWorks: async () => true, resend: async () => (sent++, H2) })
    expect(r).toEqual({ ok: false, hash: H1, replaced: false })
    expect(sent).toBe(0)
  })

  test('a replacement is not sent when the call would no longer succeed, or the check itself fails', async () => {
    let sent = 0
    const c = fake({ waitFor: never })
    expect(await confirmOrReplace(c, H1, { ...base, stillWorks: async () => false, resend: async () => (sent++, H2) })).toEqual({ ok: false, hash: H1, replaced: false })
    expect(await confirmOrReplace(c, H1, { ...base, stillWorks: () => Promise.reject(new Error('rpc down')), resend: async () => (sent++, H2) })).toEqual({ ok: false, hash: H1, replaced: false })
    expect(sent).toBe(0)
  })

  test('when sending again is refused, the first transaction is checked once more', async () => {
    let looks = 0
    const c = fake({ waitFor: never, receipt: async () => (++looks >= 2 ? { status: 'success' } : Promise.reject(new Error('not found'))) })
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: () => Promise.reject(new Error('nonce too low')) })
    expect(r).toEqual({ ok: true, hash: H1, replaced: false })
    const c2 = fake({ waitFor: never })
    expect(await confirmOrReplace(c2, H1, { ...base, stillWorks: async () => true, resend: () => Promise.reject(new Error('already known')) })).toEqual({ ok: false, hash: H1, replaced: false })
  })

  test('when neither transaction is mined in time it fails after one replacement only', async () => {
    const c = fake({ waitFor: never })
    let sent = 0
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async () => (sent++, H2) })
    expect(sent).toBe(1)
    expect(r).toEqual({ ok: false, hash: H2, replaced: true })
  })

  test('the receipt of whichever transaction was mined decides, so a replacement that reverted is a failure', async () => {
    const c = fake({ waitFor: async (h) => (h === H1 ? never() : { status: 'reverted', transactionHash: H2 }) })
    const r = await confirmOrReplace(c, H1, { ...base, stillWorks: async () => true, resend: async () => H2 })
    expect(r).toEqual({ ok: false, hash: H2, replaced: true })
  })
})
