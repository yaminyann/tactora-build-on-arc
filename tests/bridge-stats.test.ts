import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BridgeStats, summarize, type Deposit } from '../server/bridge-stats'

const A = `0x${'a1'.repeat(20)}` as `0x${string}`
const B = `0x${'b2'.repeat(20)}` as `0x${string}`
const RECV = `0x${'d4'.repeat(20)}` as `0x${string}`
const TREASURY = `0x${'e5'.repeat(20)}` as `0x${string}`
const OWNER = `0x${'f6'.repeat(20)}` as `0x${string}`
const NOW = 1_800_000_000 // a fixed "today"
const DAY = 86_400

const dep = (over: Partial<Deposit> = {}): Deposit => ({ tx: `0x${'11'.repeat(32)}`, block: 100, time: NOW - 3600, recipient: A, caller: B, minted: '1000000000', fee: '1000000', net: '999000000', feeBps: 10, ...over })

describe('summary of finished deposits', () => {
  test('totals, average, largest, users and the split into fee and net', () => {
    const s = summarize([dep(), dep({ recipient: B, minted: '3000000000', fee: '3000000', net: '2997000000', time: NOW - 2 * DAY }), dep({ minted: '500000000', fee: '500000', net: '499500000', time: NOW - 40 * DAY })], NOW, 30)
    expect(s.deposits).toBe(3)
    expect(s.users).toBe(2)
    expect(s.mintedUnits).toBe('4500000000')
    expect(s.feeUnits).toBe('4500000')
    expect(BigInt(s.feeUnits) + BigInt(s.netUnits)).toBe(BigInt(s.mintedUnits))
    expect(s.averageUnits).toBe('1500000000')
    expect(s.largestUnits).toBe('3000000000')
  })

  test('the last 24 hours and 7 days, and a daily series that ends today with a zero on quiet days', () => {
    const s = summarize([dep(), dep({ time: NOW - 2 * DAY }), dep({ time: NOW - 20 * DAY })], NOW, 30)
    expect(s.last24h.deposits).toBe(1)
    expect(s.last7d.deposits).toBe(2)
    expect(s.days).toHaveLength(30)
    expect(s.days[29].date).toBe(new Date(NOW * 1000).toISOString().slice(0, 10))
    expect(s.days[29].deposits).toBe(1)
    expect(s.days.filter((d) => d.deposits === 0).length).toBe(27)
    expect(s.days.reduce((n, d) => n + d.deposits, 0)).toBe(3) // the 40-day-old one is outside a 30-day series
  })

  test('top depositors by volume, the fee levels deposits were charged at, and the newest first', () => {
    const s = summarize([dep({ minted: '100', fee: '0', net: '100', feeBps: 0, time: NOW - 5 * DAY }), dep({ recipient: B, minted: '900', fee: '9', net: '891', feeBps: 100, time: NOW - 100 }), dep({ minted: '300', fee: '0', net: '300', feeBps: 0, time: NOW - 50 })], NOW)
    expect(s.top.map((t) => t.address)).toEqual([B, A])
    expect(s.top[1]).toMatchObject({ deposits: 2, mintedUnits: '400' })
    expect(s.byFee).toEqual([{ feeBps: 0, deposits: 2, feeUnits: '0' }, { feeBps: 100, deposits: 1, feeUnits: '9' }])
    expect(s.recent.map((d) => d.time)).toEqual([NOW - 50, NOW - 100, NOW - 5 * DAY])
  })

  test('no deposits is all zeros, not an error', () => {
    const s = summarize([], NOW)
    expect(s).toMatchObject({ deposits: 0, users: 0, mintedUnits: '0', averageUnits: '0', top: [], recent: [] })
  })
})

describe('reading the ledger from the chain', () => {
  const log = (block: number, recipient: `0x${string}`, minted: bigint, fee: bigint, tx = `0x${block.toString(16).padStart(64, '0')}`) => ({
    transactionHash: tx,
    blockNumber: BigInt(block),
    args: { recipient, caller: B, minted, fee, net: minted - fee, feeBps: 10 },
  })
  const client = (logs: ReturnType<typeof log>[], over: Record<string, unknown> = {}) => {
    const calls: { from: bigint; to: bigint }[] = []
    const c = {
      getBlockNumber: async () => 130_000n,
      getTransactionReceipt: async () => ({ blockNumber: 100_000n }),
      getLogs: async (a: { fromBlock: bigint; toBlock: bigint }) => {
        calls.push({ from: a.fromBlock, to: a.toBlock })
        return logs.filter((l) => l.blockNumber >= a.fromBlock && l.blockNumber <= a.toBlock)
      },
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: BigInt(NOW - 1000 + Number(blockNumber % 1000n)) }),
      readContract: async ({ functionName }: { functionName: string }) =>
        ({ feeBps: 10, MAX_FEE_BPS: 100, treasury: TREASURY, owner: OWNER, pendingOwner: '0x0000000000000000000000000000000000000000', balanceOf: 7n })[functionName] ?? 0n,
      ...over,
    }
    return { c: c as never, calls }
  }
  const env = { VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET: RECV, VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_TESTNET: `0x${'99'.repeat(32)}` }

  test('starts at the deployment block, reads every deposit and keeps the block times', async () => {
    const { c, calls } = client([log(100_005, A, 1_000_000n, 1_000n), log(120_000, B, 5_000_000n, 5_000n)])
    const s = new BridgeStats('arc-testnet', { client: c, file: null, env, now: () => NOW * 1000, fetchFn: (async () => new Response('[]', { status: 200 })) as never })
    const v = await s.view(30)
    expect(calls[0].from).toBe(100_000n)
    expect(v.summary?.deposits).toBe(2)
    expect(v.summary?.mintedUnits).toBe('6000000')
    expect(v.summary?.recent[0].time).toBeGreaterThan(NOW - 2000)
    expect(v.scan).toMatchObject({ from: 100_000, head: 130_000, lagBlocks: 0, error: null })
    expect(v.config).toMatchObject({ feeBps: 10, maxFeeBps: 100, treasury: TREASURY, owner: OWNER, pendingOwner: null })
  })

  test('a second look scans only the new blocks, and a refused wide range is retried in smaller ones', async () => {
    let refuse = true
    const { c, calls } = client([log(100_005, A, 1n, 0n)], {
      getLogs: async (a: { fromBlock: bigint; toBlock: bigint }) => {
        calls.push({ from: a.fromBlock, to: a.toBlock })
        if (refuse && a.toBlock - a.fromBlock > 20_000n) throw new Error('range too wide')
        refuse = false
        return a.fromBlock <= 100_005n && a.toBlock >= 100_005n ? [log(100_005, A, 1n, 0n)] : []
      },
    })
    const s = new BridgeStats('arc-testnet', { client: c, file: null, env, now: () => NOW * 1000, fetchFn: (async () => new Response('[]')) as never })
    await s.view()
    expect(calls.some((x) => x.to - x.from < 20_000n)).toBe(true) // it narrowed
    const before = calls.length
    await s.view()
    expect(calls.length).toBe(before) // nothing new to read
    expect((await s.view()).summary?.deposits).toBe(1)
  })

  test('the ledger is kept in a file, so a restart continues where it stopped and a different contract starts afresh', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'))
    const file = path.join(dir, 'ledger.json')
    const a = client([log(100_005, A, 2_000_000n, 2_000n)])
    await new BridgeStats('arc-testnet', { client: a.c, file, env, fetchFn: (async () => new Response('[]')) as never }).view()
    const b = client([])
    const again = await new BridgeStats('arc-testnet', { client: b.c, file, env, fetchFn: (async () => new Response('[]')) as never }).view()
    expect(again.summary?.deposits).toBe(1)
    expect(b.calls.length).toBe(0) // already scanned up to the head
    const other = client([])
    const fresh = await new BridgeStats('arc-testnet', { client: other.c, file, env: { ...env, VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET: A }, fetchFn: (async () => new Response('[]')) as never }).view()
    expect(fresh.summary?.deposits).toBe(0)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('without a receiver the screen says so and still has Circle\'s rates; a chain that fails shows the error, not a crash', async () => {
    const rates = (async () => new Response(JSON.stringify([{ finalityThreshold: 1000, minimumFee: 1.3 }, { finalityThreshold: 2000, minimumFee: 0 }]), { status: 200 })) as never
    const none = await new BridgeStats('arc-testnet', { client: client([]).c, file: null, env: {}, fetchFn: rates }).view()
    expect(none.configured).toBe(false)
    expect(none.reason).toMatch(/VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET/)
    expect(none.rates.length).toBe(4)
    expect(none.rates[0]).toMatchObject({ chain: 'Ethereum Sepolia', fastBps: 1.3 })
    const down = await new BridgeStats('arc-testnet', { client: client([], { getBlockNumber: async () => { throw new Error('rpc down') } }).c, file: null, env, fetchFn: rates }).view()
    expect(down.configured).toBe(true)
    expect(down.scan.error).toBe('rpc down')
    expect(down.summary?.deposits).toBe(0)
  })
})
