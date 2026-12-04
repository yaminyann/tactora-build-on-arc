import { describe, expect, test } from 'bun:test'
import { concat, numberToHex, pad, type Address, type Hex } from 'viem'
import { ARC_CCTP, ARC_DOMAIN, CCTP_ROUTES, decodeMessage, fastFee, FINALITY, isSaved, loadTransfers, maxFeeFor, parseIris, quoteFor, routeById, routesFor, saveTransfers, toBytes32, type FeeRow, type SavedTransfer } from '../src/trading/cctp'

const A = '0x1111111111111111111111111111111111111111' as Address
const B = '0x2222222222222222222222222222222222222222' as Address

describe('fees', () => {
  test('the Fast fee is amount x basis points, rounded up, and Standard is free', () => {
    expect(fastFee(10_000_000n, 1.3)).toBe(1_300n) // the worked example in Circle's docs
    expect(fastFee(10_000_000n, 1)).toBe(1_000n)
    expect(fastFee(1_000_001n, 1)).toBe(101n) // rounds up: 100.0001 -> 101
    expect(fastFee(0n, 1)).toBe(0n)
    expect(fastFee(5_000_000n, 0)).toBe(0n)
    expect(fastFee(5_000_000n, -3)).toBe(0n)
  })
  test('maxFee is the fee plus 20%, so a small change does not make the burn revert', () => {
    expect(maxFeeFor(1_300n)).toBe(1_560n)
    expect(maxFeeFor(1n)).toBe(2n)
    expect(maxFeeFor(0n)).toBe(0n)
  })
  const rows: FeeRow[] = [
    { finalityThreshold: 1000, minimumFee: 1.3 },
    { finalityThreshold: 2000, minimumFee: 0 },
  ]
  const eth = routeById('ethereum')!
  test('a Fast quote shows the exact amount that arrives; Standard arrives whole', () => {
    const fast = quoteFor(eth, 'fast', 10_000_000n, rows)!
    expect(fast).toMatchObject({ fee: 1_300n, receive: 9_998_700n, maxFee: 1_560n, eta: 'about 8 to 20 seconds' })
    expect(fast.receive + fast.fee).toBe(fast.amount)
    const std = quoteFor(eth, 'standard', 10_000_000n, rows)!
    expect(std).toMatchObject({ fee: 0n, receive: 10_000_000n, maxFee: 0n })
  })
  test('there is no Fast quote without Circle\'s number, on a chain without Fast, or when the fee would eat the amount', () => {
    expect(quoteFor(eth, 'fast', 10_000_000n, undefined)).toBeNull()
    expect(quoteFor(eth, 'fast', 10_000_000n, [{ finalityThreshold: 2000, minimumFee: 0 }])).toBeNull()
    expect(quoteFor(routeById('polygon')!, 'fast', 10_000_000n, rows)).toBeNull()
    expect(quoteFor(eth, 'fast', 5n, [{ finalityThreshold: 1000, minimumFee: 20_000 }])).toBeNull()
    expect(quoteFor(eth, 'standard', 0n, rows)).toBeNull()
    // Polygon still has the free, quick Standard route.
    expect(quoteFor(routeById('polygon')!, 'standard', 7_000_000n, rows)?.receive).toBe(7_000_000n)
  })
  test('the thresholds are the ones the contract expects', () => {
    expect(FINALITY).toEqual({ fast: 1000, standard: 2000 })
  })
})

describe('routes', () => {
  test('every route has distinct ids, a source domain that is not Arc, and a contract set that matches its network', () => {
    expect(new Set(CCTP_ROUTES.map((r) => r.id)).size).toBe(CCTP_ROUTES.length)
    for (const r of CCTP_ROUTES) {
      expect(r.domain).not.toBe(ARC_DOMAIN)
      const arc = ARC_CCTP[r.env]
      expect(r.tokenMessenger).toBe(arc.tokenMessenger) // CCTP uses the same addresses on every chain of one network
      expect(r.messageTransmitter).toBe(arc.messageTransmitter)
      expect(r.usdc).toMatch(/^0x[0-9a-fA-F]{40}$/)
    }
    expect(routesFor('testnet').every((r) => r.env === 'testnet')).toBe(true)
    expect(routesFor('mainnet').length).toBeGreaterThanOrEqual(4)
    expect(ARC_DOMAIN).toBe(26)
  })
  test('the testnet and mainnet contract sets differ, so a mainnet burn can never go to a testnet contract', () => {
    expect(ARC_CCTP.testnet.tokenMessenger).not.toBe(ARC_CCTP.mainnet.tokenMessenger)
    expect(ARC_CCTP.testnet.messageTransmitter).not.toBe(ARC_CCTP.mainnet.messageTransmitter)
  })
})

describe('bytes', () => {
  test('the mint recipient is the address left-padded to 32 bytes', () => {
    expect(toBytes32(A)).toBe(`0x${'0'.repeat(24)}${'11'.repeat(20)}`)
    expect(toBytes32(A).length).toBe(66)
  })

  const header = (o: { version?: number; src?: number; dst?: number; recipient?: Address; caller?: Hex; min?: number; done?: number } = {}) =>
    concat([
      numberToHex(o.version ?? 1, { size: 4 }),
      numberToHex(o.src ?? 6, { size: 4 }),
      numberToHex(o.dst ?? 26, { size: 4 }),
      pad('0x01', { size: 32 }), // nonce
      pad(A, { size: 32 }), // sender
      pad(o.recipient ?? B, { size: 32 }), // recipient: the destination token messenger
      o.caller ?? pad('0x', { size: 32 }),
      numberToHex(o.min ?? 1000, { size: 4 }),
      numberToHex(o.done ?? 1000, { size: 4 }),
    ])
  const burnBody = (mintTo: Address, amount: bigint) =>
    concat([numberToHex(1, { size: 4 }), pad(A, { size: 32 }), pad(mintTo, { size: 32 }), numberToHex(amount, { size: 32 }), pad(A, { size: 32 }), numberToHex(1_300n, { size: 32 }), numberToHex(1_300n, { size: 32 }), numberToHex(0n, { size: 32 })])

  test('the header and the burn body are read back from the bytes Circle returns', () => {
    const msg = concat([header(), burnBody(A, 10_000_000n)])
    const d = decodeMessage(msg)!
    expect(d).toMatchObject({ version: 1, sourceDomain: 6, destinationDomain: 26, recipient: B, minFinalityThreshold: 1000, finalityThresholdExecuted: 1000, mintRecipient: A, amount: 10_000_000n })
    expect(d.destinationCaller).toBe(`0x${'0'.repeat(64)}`)
  })
  test('a message with a destination caller, another destination or another version is visibly so', () => {
    const caller = decodeMessage(concat([header({ caller: pad(A, { size: 32 }) }), burnBody(A, 1n)]))!
    expect(caller.destinationCaller).toBe(pad(A, { size: 32 }))
    expect(decodeMessage(concat([header({ dst: 3 }), burnBody(A, 1n)]))!.destinationDomain).toBe(3)
    expect(decodeMessage(concat([header({ version: 2 }), burnBody(A, 1n)]))!.version).toBe(2)
  })
  test('a message with no burn body has no mint recipient, and junk is not a message', () => {
    expect(decodeMessage(header())).toMatchObject({ mintRecipient: null, amount: null })
    expect(decodeMessage('0x1234')).toBeNull()
    expect(decodeMessage('not hex' as Hex)).toBeNull()
    expect(decodeMessage('0x')).toBeNull()
  })
})

describe('Circle\'s answer', () => {
  const msg = `0x${"ab".repeat(200)}` as Hex
  const att = `0x${"cd".repeat(65)}` as Hex
  test('only a complete answer with both byte strings counts as ready', () => {
    expect(parseIris({ messages: [{ status: 'complete', message: msg, attestation: att }] })).toEqual({ status: 'complete', message: msg, attestation: att, destinationMintTxHash: undefined })
    expect(parseIris({ messages: [{ status: 'pending_confirmations', message: '0x', attestation: 'PENDING' }] }).status).toBe('pending')
    expect(parseIris({ messages: [{ status: 'complete', message: msg, attestation: 'PENDING' }] }).status).toBe('pending')
    expect(parseIris({ messages: [{ status: 'complete', message: 'zz', attestation: att }] }).status).toBe('pending')
    expect(parseIris({ messages: [] }).status).toBe('pending')
    expect(parseIris(null).status).toBe('pending')
    expect(parseIris('nonsense').status).toBe('pending')
  })
  test('a mint transaction Circle already knows about is passed on', () => {
    const tx = `0x${"ee".repeat(32)}` as Hex
    expect(parseIris({ messages: [{ status: 'complete', message: msg, attestation: att, destinationMintTxHash: tx }] }).destinationMintTxHash).toBe(tx)
    expect(parseIris({ messages: [{ status: 'complete', message: msg, attestation: att, destinationMintTxHash: 'nope' }] }).destinationMintTxHash).toBeUndefined()
  })
})

describe('saved transfers', () => {
  const good: SavedTransfer = { id: 't1', env: 'testnet', sourceId: 'base-sepolia', speed: 'fast', amount: '10000000', receive: '9998700', recipient: A, burnTx: `0x${'12'.repeat(32)}`, startedAt: 1_800_000_000_000, state: 'attesting' }
  test('a stored list is read back, and hand-edited or foreign entries are dropped', () => {
    const store = new Map<string, string>()
    const api = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    saveTransfers([good, { ...good, id: 't2', state: 'done' }], api)
    expect(loadTransfers(api).map((t) => t.id)).toEqual(['t1', 't2'])
    store.set([...store.keys()][0], JSON.stringify([good, { ...good, sourceId: 'nowhere' }, { ...good, burnTx: '0x12' }, { ...good, amount: '-1' }, { ...good, state: 'hacked' }, 'x', null]))
    expect(loadTransfers(api)).toHaveLength(1)
    store.set([...store.keys()][0], 'not json')
    expect(loadTransfers(api)).toEqual([])
    expect(isSaved({ ...good, speed: 'warp' })).toBe(false)
  })
})
