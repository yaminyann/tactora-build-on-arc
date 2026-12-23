import { describe, expect, test } from 'bun:test'
import { adminStrategies } from '../server/admin-strategies'
import { openDb, type Db } from '../server/indexer/db'
import { appendLogs, removeStrategy, saveStrategy, type StrategyStatus } from '../server/strategy-store'
import { saveWalletProfile } from '../server/wallet-events'
import { blankStrategy, validateStrategy, type Strategy } from '../src/trading/agent/strategy'

const CHAIN = 5042002
const PASSKEY = '0x1111111111111111111111111111111111111111'
const EOA = '0x2222222222222222222222222222222222222222'
const TX = `0x${'ab'.repeat(32)}`

let n = 0
async function save(db: Db, wallet: string, status: StrategyStatus, over: Partial<Strategy> = {}, chainId = CHAIN): Promise<string> {
  n += 1
  const s: Strategy = { ...blankStrategy({ quote: 'USDC', token: 'WETH' }), id: `strategy${String(n).padStart(3, '0')}`, name: 'my secret plan', status, owner: wallet, createdAt: 1000 + n, updatedAt: 1000 + n, ...over }
  await saveStrategy(db, wallet, { id: s.id, chainId, status, name: s.name, strategy: s as unknown as Record<string, unknown>, createdAt: s.createdAt, updatedAt: s.updatedAt })
  return s.id
}

async function seeded() {
  const db = await openDb('sqlite://:memory:')
  await saveWalletProfile(db, PASSKEY, 'passkey')
  const a = await save(db, PASSKEY, 'active', { source: 'template', template: 'dip-hunter', linked: { orders: ['4', '5'], dcas: [] }, txHashes: [TX] })
  const b = await save(db, PASSKEY, 'paused', { source: 'chat' })
  const c = await save(db, EOA, 'completed', { source: 'template', name: 'Smart DCA' }) // saved before the template id was recorded
  const d = await save(db, EOA, 'draft')
  await save(db, EOA, 'active', {}, 5042) // another network
  await appendLogs(db, PASSKEY, CHAIN, [{ id: 'log-000001', strategyId: a, chainId: CHAIN, kind: 'activated', message: 'Activated. Its orders are on chain.', meta: { txHashes: [TX] } }])
  await appendLogs(db, EOA, CHAIN, [{ id: 'log-000002', strategyId: c, chainId: CHAIN, kind: 'completed', message: 'Completed.', meta: {} }])
  return { db, a, b, c, d }
}

describe('admin Strategy Builder numbers', () => {
  test('counts by status, template, source and wallet kind, for one network', async () => {
    const { db } = await seeded()
    const s = await adminStrategies(db, { chainId: CHAIN })
    expect(s.totals).toEqual({ strategies: 4, wallets: 2, deleted: 0, logs: 2, truncated: false })
    expect(s.byStatus).toMatchObject({ active: 1, paused: 1, completed: 1, draft: 1 })
    expect(s.byTemplate).toEqual([{ id: 'dip-hunter', name: 'Dip Hunter', total: 1, active: 1 }, { id: 'smart-dca', name: 'Smart DCA', total: 1, active: 0 }])
    expect(s.bySource).toEqual({ template: 2, chat: 1, builder: 1 })
    expect(s.byWalletKind).toEqual([{ kind: 'passkey', wallets: 1, strategies: 2 }, { kind: 'unknown', wallets: 1, strategies: 2 }])
    expect(s.wallets.find((w) => w.wallet === PASSKEY)).toMatchObject({ walletKind: 'passkey', total: 2, active: 1, paused: 1, completed: 0 })
  })

  test('each strategy is described from its rules, with the wallet that owns it and never the typed name', async () => {
    const { db, a } = await seeded()
    const s = await adminStrategies(db, { chainId: CHAIN })
    const row = s.list.rows.find((r) => r.id === a)!
    expect(row).toMatchObject({ wallet: PASSKEY, walletKind: 'passkey', status: 'active', source: 'template', template: 'dip-hunter', orders: 2, txHashes: [TX], budgetUsdc: 10 })
    expect(row.what).toBe('Buys 10 USDC of WETH now.')
    expect(JSON.stringify(s)).not.toContain('my secret plan')
  })

  test('filters by wallet and status, pages, and shows the history newest first', async () => {
    const { db, a, d } = await seeded()
    const mine = await adminStrategies(db, { chainId: CHAIN, wallet: PASSKEY.toUpperCase().replace('0X', '0x') })
    expect(mine.list.total).toBe(2)
    expect(mine.history.rows.map((r) => [r.strategyId, r.kind, r.txHashes])).toEqual([[a, 'activated', [TX]]])
    const drafts = await adminStrategies(db, { chainId: CHAIN, status: 'draft' })
    expect(drafts.list.rows.map((r) => r.id)).toEqual([d])
    const second = await adminStrategies(db, { chainId: CHAIN, perPage: 3, page: 2 })
    expect([second.list.page, second.list.pages, second.list.rows.length]).toEqual([2, 2, 1])
    expect((await adminStrategies(db, { chainId: CHAIN, perPage: 1, logPage: 2 })).history.rows).toHaveLength(1)
    expect((await adminStrategies(db, { chainId: CHAIN, cap: 2 })).totals).toMatchObject({ strategies: 4, truncated: true })
  })

  test('a strategy the trader deleted leaves the counts and stays in the history', async () => {
    const { db, c } = await seeded()
    expect(await removeStrategy(db, EOA, c)).toBe('removed')
    const s = await adminStrategies(db, { chainId: CHAIN })
    expect(s.totals).toMatchObject({ strategies: 3, deleted: 1 })
    expect(s.byStatus.completed).toBe(0)
    expect(s.byTemplate.map((t) => t.id)).toEqual(['dip-hunter'])
    expect(s.history.rows.find((r) => r.strategyId === c)?.what).toBe('Buys 10 USDC of WETH now.')
    expect(s.list.rows.find((r) => r.id === c)?.deleted).toBe(true)
  })

  test('a stored strategy that no longer validates is listed as unreadable, not dropped', async () => {
    const db = await openDb('sqlite://:memory:')
    await saveStrategy(db, EOA, { id: 'broken00', chainId: CHAIN, status: 'active', name: 'x', strategy: { nonsense: true }, createdAt: 1, updatedAt: 1 })
    const s = await adminStrategies(db, { chainId: CHAIN })
    expect(s.list.rows[0]).toMatchObject({ what: 'This strategy could not be read.', action: 'unknown' })
  })

  test('the template id survives validation only for a known template', () => {
    const base = { ...blankStrategy({ quote: 'USDC', token: 'WETH' }), name: 'n', summary: 's', source: 'template' as const }
    const kept = validateStrategy({ ...base, template: 'profit-lock' }, { quote: 'USDC', tokens: [] })
    const dropped = validateStrategy({ ...base, template: '<script>' }, { quote: 'USDC', tokens: [] })
    expect(kept.ok && kept.strategy.template).toBe('profit-lock')
    expect(dropped.ok && dropped.strategy.template).toBeUndefined()
  })
})
