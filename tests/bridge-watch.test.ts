import { describe, expect, test } from 'bun:test'
import type { Hex } from 'viem'
import { BridgeWatcher, WATCH_MAX, type Attest, type MintResult } from '../server/bridge-watch'

const TX = `0x${'ab'.repeat(32)}` as Hex
const MSG = '0x1234' as Hex
const complete: Attest = { status: 'complete', message: MSG, attestation: '0x5678' as Hex }

function make(opts: { attest?: () => Promise<Attest>; mint?: () => Promise<MintResult> } = {}) {
  let t = 1_000_000
  const calls = { attest: 0, mint: 0 }
  const w = new BridgeWatcher({
    env: 'testnet',
    now: () => t,
    attest: () => {
      calls.attest += 1
      return (opts.attest ?? (() => Promise.resolve(complete)))()
    },
    mint: () => {
      calls.mint += 1
      return (opts.mint ?? (() => Promise.resolve({ ok: true } as MintResult)))()
    },
  })
  return { w, calls, advance: (ms: number) => (t += ms) }
}

describe('server-side bridge watcher', () => {
  test('rejects a bad hash and a chain that is not a supported source', () => {
    const { w } = make()
    expect(w.add(0, '0x12')).toBe('invalid')
    expect(w.add(999, TX)).toBe('invalid')
    expect(w.add(0, TX)).toBe('added')
    expect(w.add(0, TX.toUpperCase().replace('0X', '0x'))).toBe('known')
    expect(w.size).toBe(1)
  })

  test('mints once Circle has signed, then forgets the burn', async () => {
    const { w, calls } = make()
    w.add(0, TX)
    await w.tick()
    expect(calls.mint).toBe(1)
    expect(w.size).toBe(0)
    expect(w.done.minted).toBe(1)
  })

  test('waits while Circle has not signed yet, without minting', async () => {
    const { w, calls, advance } = make({ attest: () => Promise.resolve({ status: 'pending' }) })
    w.add(0, TX)
    await w.tick()
    advance(9_000)
    await w.tick()
    expect(calls.attest).toBe(2)
    expect(calls.mint).toBe(0)
    expect(w.size).toBe(1)
  })

  test('a mint that someone else finished (409, or Circle already shows a mint) ends the watch', async () => {
    const a = make({ mint: () => Promise.resolve({ ok: false, status: 409 }) })
    a.w.add(0, TX)
    await a.w.tick()
    expect(a.w.size).toBe(0)
    expect(a.w.done.already).toBe(1)

    const b = make({ attest: () => Promise.resolve({ ...complete, destinationMintTxHash: TX }) })
    b.w.add(0, TX)
    await b.w.tick()
    expect(b.calls.mint).toBe(0)
    expect(b.w.size).toBe(0)
  })

  test('a busy or empty relayer (503) is retried later and never dropped early', async () => {
    const { w, calls, advance } = make({ mint: () => Promise.resolve({ ok: false, status: 503 }) })
    w.add(0, TX)
    await w.tick()
    expect(w.size).toBe(1)
    await w.tick() // not due yet
    expect(calls.mint).toBe(1)
    advance(20_000)
    await w.tick()
    expect(calls.mint).toBe(2)
    expect(w.size).toBe(1)
  })

  test('a message the relayer refuses (403) is dropped after a few tries', async () => {
    const { w, calls, advance } = make({ mint: () => Promise.resolve({ ok: false, status: 403 }) })
    w.add(0, TX)
    for (let i = 0; i < 10; i++) {
      await w.tick()
      advance(25_000)
    }
    expect(calls.mint).toBe(6)
    expect(w.size).toBe(0)
    expect(w.done.dropped).toBe(1)
  })

  test('a burn Circle never sees is dropped after three hours, and the list has a ceiling', async () => {
    const { w, advance } = make({ attest: () => Promise.resolve({ status: 'pending' }) })
    w.add(0, TX)
    advance(3 * 3_600_000 + 1)
    await w.tick()
    expect(w.size).toBe(0)

    const full = make()
    for (let i = 0; i < WATCH_MAX; i++) expect(full.w.add(0, `0x${i.toString(16).padStart(64, '0')}`)).toBe('added')
    expect(full.w.add(0, TX)).toBe('full')
  })

  test('an error from Circle or the relayer never throws out of a pass', async () => {
    const { w } = make({ attest: () => Promise.reject(new Error('down')) })
    w.add(0, TX)
    await w.tick()
    expect(w.size).toBe(1)
    const m = make({ mint: () => Promise.reject(new Error('boom')) })
    m.w.add(0, TX)
    await m.w.tick()
    expect(m.w.size).toBe(1)
  })
})
