import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, pad, parseAbi, type Address, type Hex } from 'viem'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import harness from '../src/trading/testnet-harness.json'
import { openDb } from '../server/indexer/db'
import { recordSwap, type TxReader } from '../server/indexer/swaps'
import { saveStrategy } from '../server/strategy-store'
import { blankStrategy } from '../src/trading/agent/strategy'

/**
 * The admin user counts with the real backend: passkey wallets (smart accounts) that trade, that only signed up, and browser wallets
 * beside them, each counted once. Swaps are recorded through the same verification the app's report goes through.
 */
setDefaultTimeout(60_000)
const TOKEN = 'admin-test-token'
const CHAIN = 5042002
const dir = mkdtempSync(path.join(tmpdir(), 'tactora-wallets-'))
const url = `sqlite://${path.join(dir, 'wallets.db').split(path.sep).join('/')}`

const PASSKEY = '0x1000000000000000000000000000000000000001' as Address
const PASSKEY_ONLY_SIGNED_UP = '0x1000000000000000000000000000000000000002' as Address
const BROWSER = '0x2000000000000000000000000000000000000001' as Address
const UNREPORTED = '0x3000000000000000000000000000000000000001' as Address
const BUNDLER = '0x4000000000000000000000000000000000000001' as Address
const USDC = '0x3600000000000000000000000000000000000000' as Address
const TOKEN_B = '0x661bf226688f011115a84f5a1243ca6b467c8dfe' as Address
const ROUTER = (harness as { marketRouter: string }).marketRouter as Address

const transfer = (token: Address, from: Address, to: Address, value: bigint) => ({ address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from, to } }) as Hex[], data: encodeAbiParameters([{ type: 'uint256' }], [value]) })
const swapLogs = (who: Address, usdc: bigint) => [transfer(USDC, who, ROUTER, usdc), transfer(TOKEN_B, ROUTER, who, 1n)]
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex

/** A passkey swap as it lands on chain: the bundler sends handleOps, the smart account's operation calls the router. */
function passkeyReader(sender: Address): TxReader {
  const account = parseAbi(['function execute(address target, uint256 value, bytes data)'])
  const callData = encodeFunctionData({ abi: account, functionName: 'execute', args: [ROUTER, 0n, '0xabcdef01'] })
  const input = encodeFunctionData({
    abi: entryPoint07Abi,
    functionName: 'handleOps',
    args: [[{ sender, nonce: 0n, initCode: '0x', callData, accountGasLimits: pad('0x'), preVerificationGas: 0n, gasFees: pad('0x'), paymasterAndData: '0x', signature: '0x' }], BUNDLER],
  })
  const epLog = (topics: unknown, data: Hex = '0x') => ({ address: entryPoint07Address, topics: topics as Hex[], data })
  const logs = [
    epLog(encodeEventTopics({ abi: entryPoint07Abi, eventName: 'BeforeExecution' })),
    ...swapLogs(sender, 25_000_000n),
    epLog(encodeEventTopics({ abi: entryPoint07Abi, eventName: 'UserOperationEvent', args: { userOpHash: hash(1), sender, paymaster: BUNDLER } }), encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }], [0n, true, 1n, 1n])),
  ]
  return {
    getTransactionReceipt: async () => ({ status: 'success', blockNumber: 10n, from: BUNDLER, to: entryPoint07Address, logs }),
    getBlockTime: async () => Math.floor(Date.now() / 1000) - 60,
    getTransactionInput: async () => input,
  }
}

const plainReader = (who: Address, usdc: bigint): TxReader => ({
  getTransactionReceipt: async () => ({ status: 'success', blockNumber: 11n, from: who, to: ROUTER, logs: swapLogs(who, usdc) }),
  getBlockTime: async () => Math.floor(Date.now() / 1000) - 30,
  getTransactionInput: async () => null,
})

let proc: ReturnType<typeof Bun.spawn>
let BASE = ''
const get = async <T>(p: string) => (await (await fetch(`${BASE}${p}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as T
const report = (body: unknown) => fetch(`${BASE}/wallet/event`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  const db = await openDb(url)
  const args = (n: number) => ({ chainId: CHAIN, allowedTargets: [ROUTER], hash: hash(n) })
  expect((await recordSwap(db, passkeyReader(PASSKEY), args(1))).ok).toBe(true)
  expect((await recordSwap(db, plainReader(BROWSER, 10_000_000n), args(2))).ok).toBe(true)
  expect((await recordSwap(db, plainReader(UNREPORTED, 5_000_000n), args(3))).ok).toBe(true)
  const strategy = { ...blankStrategy({ quote: 'USDC', token: 'WETH' }), name: 'Plan', id: 'passkey-plan-1', status: 'active' as const, owner: PASSKEY, createdAt: 1, updatedAt: 1 }
  await saveStrategy(db, PASSKEY, { id: strategy.id, chainId: CHAIN, status: 'active', name: 'Plan', strategy: strategy as unknown as Record<string, unknown>, createdAt: 1, updatedAt: 1 })
  await db.close()

  const port = 5400 + Math.floor(Math.random() * 300)
  BASE = `http://127.0.0.1:${port}`
  proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(port),
      ADMIN_TOKEN: TOKEN,
      ROLE: 'api',
      API_NETWORKS: 'arc-testnet',
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'true',
      INDEXER_START_BLOCK: '1',
      VITE_ORDERS_ADDRESS_ARC_TESTNET: '0x3d77826ee65c042d016a12568320e1a8ae877a52',
      PLATFORM_FEE_RECIPIENT: '',
      PLATFORM_FEE_BPS: '',
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      ALLOWED_ORIGINS: '',
      RATE_LIMIT_SCALE: '100',
      DATA_DIR: dir,
      DATABASE_URL: url,
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) break
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  for (const body of [
    { connector: 'passkey', action: 'connected', wallet: PASSKEY },
    { connector: 'passkey', action: 'connected', wallet: PASSKEY },
    { connector: 'passkey', action: 'register', ok: true },
    { connector: 'passkey', action: 'connected', wallet: PASSKEY_ONLY_SIGNED_UP.toUpperCase().replace('0X', '0x') },
    { connector: 'injected', action: 'connected', wallet: BROWSER },
  ]) {
    expect((await report(body)).status).toBe(200)
  }
  // Reports are saved without holding up the request.
  await new Promise((r) => setTimeout(r, 300))
})

afterAll(async () => {
  proc?.kill()
  await proc?.exited
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows may still hold the database file for a moment */
  }
})

interface Row { address: string; kind: string; traded: boolean; swaps: number; volumeUnits: string }
interface Kinds { all: number; traded: number; active7d: number }
interface Wallets { all: number; traded: number; connectedOnly: number; active7d: number; byKind: Record<string, Kinds> }
interface Users { rows: Row[]; total: number; usersTotal: number; active7d: number; wallets: Wallets }

describe('admin user counts with passkey wallets', () => {
  test('traders and signed-up wallets are each counted once, with their kind', async () => {
    const u = await get<Users>('/admin/platform/users?network=arc-testnet&limit=50')
    expect(u.usersTotal).toBe(3)
    expect(u.wallets).toMatchObject({ all: 4, traded: 3, connectedOnly: 1, active7d: 4 })
    expect(u.wallets.byKind.passkey).toEqual({ all: 2, traded: 1, active7d: 2 })
    expect(u.wallets.byKind.injected).toEqual({ all: 1, traded: 1, active7d: 1 })
    expect(u.wallets.byKind.unknown).toEqual({ all: 1, traded: 1, active7d: 1 })
    expect(u.total).toBe(4)
    expect(new Set(u.rows.map((r) => r.address)).size).toBe(4)
    expect(u.rows.find((r) => r.address === PASSKEY)).toMatchObject({ kind: 'passkey', traded: true, swaps: 1, volumeUnits: '25000000' })
    expect(u.rows.find((r) => r.address === PASSKEY_ONLY_SIGNED_UP)).toMatchObject({ kind: 'passkey', traded: false, swaps: 0 })
    expect(u.rows.some((r) => r.address === BUNDLER)).toBe(false)
  })

  test('the list filters by wallet type', async () => {
    const u = await get<Users>('/admin/platform/users?network=arc-testnet&kind=passkey')
    expect(u.rows.map((r) => r.address).sort()).toEqual([PASSKEY, PASSKEY_ONLY_SIGNED_UP])
    expect(u.total).toBe(2)
  })

  test('the statistics carry the same wallet counts, and do not carry the list', async () => {
    const s = await get<{ stats: { users: { total: number } }; wallets: Wallets; listed?: unknown }>('/admin/platform/stats?network=arc-testnet&users=10')
    expect(s.stats.users.total).toBe(3)
    expect(s.wallets.byKind.passkey.all).toBe(2)
    expect(s.listed).toBeUndefined()
  })

  test('the Strategy Builder numbers come with each owner and its wallet type, for admins only', async () => {
    const s = await get<{ totals: { strategies: number; wallets: number }; byStatus: { active: number }; list: { rows: { wallet: string; walletKind: string; what: string }[] } }>(`/admin/strategies?chainId=${CHAIN}`)
    expect(s.totals).toMatchObject({ strategies: 1, wallets: 1 })
    expect(s.byStatus.active).toBe(1)
    expect(s.list.rows[0]).toMatchObject({ wallet: PASSKEY, walletKind: 'passkey', what: 'Buys 10 USDC of WETH now.' })
    expect((await fetch(`${BASE}/admin/strategies?chainId=${CHAIN}`)).status).toBe(403)
  })

  test('one wallet page says which kind of wallet it is', async () => {
    const d = await get<{ connection: { kind: string } | null; stats: { swaps: { count: number } } }>(`/admin/user?network=arc-testnet&address=${PASSKEY}`)
    expect(d.connection?.kind).toBe('passkey')
    expect(d.stats.swaps.count).toBe(1)
  })
})
