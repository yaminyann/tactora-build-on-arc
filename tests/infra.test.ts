/**
 * Redis and Postgres behaviour. These need real servers, so they run only when you point them at throwaway ones:
 *   TEST_REDIS_URL=redis://127.0.0.1:6390 TEST_DATABASE_URL=postgres://postgres:devpass@127.0.0.1:5440/tactora bun test tests/infra.test.ts
 * Without the variables every test here is skipped (CI without services still passes).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { AdminSessions } from '../server/admin-auth'
import { DocSync } from '../server/shared-doc'
import { SharedBudget } from '../server/shared-budget'
import { LeaderElection } from '../server/leader'
import { claimKey, COMMANDS, countDown, countOf, countUp, delKey, docFetch, docPublish, docSeed, getJson, isPaused, lockHolder, numberOf, popCommand, publishHeartbeat, pushCommand, raiseTo, readHeartbeat, redis, redisHealthy, releaseLock, renewLock, rkey, setJson, setPaused, sharedAllow, takeJson, tryLock, unclaimKey } from '../server/redis'
import { Relayer } from '../server/relay'
import { RedisRelayState } from '../server/relay-state'
import { fakeChain, RELAY_NOW, relayEnv, relayRequest } from './fixtures/fake-relay-chain'
import { redisSessionStore } from '../server/session-store'
import { parseSnapshot, redisSnapshotStore, takeSnapshot } from '../server/keeper-state'
import { TtlCache } from '../server/scale'
import { migrate, openDb, SCHEMA_VERSION } from '../server/indexer/db'
const SITE = { domain: 'tactora.xyz', uri: 'https://tactora.xyz', chainId: 5042002 }

const REDIS = process.env.TEST_REDIS_URL
const PG = process.env.TEST_DATABASE_URL
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const uniq = () => Math.random().toString(36).slice(2, 10)

describe.skipIf(!REDIS)('redis', () => {
  beforeAll(() => {
    process.env.REDIS_URL = REDIS
    process.env.REDIS_PREFIX = `test-${uniq()}`
  })
  afterAll(() => {
    delete process.env.REDIS_URL
    delete process.env.REDIS_PREFIX
  })

  test('answers a ping', async () => {
    expect(await redisHealthy()).toBe(true)
  })

  test('a lock is held by one owner, renewed by it, and freed on release', async () => {
    const name = `l-${uniq()}`
    expect(await tryLock(name, 'a', 5000)).toBe(true)
    expect(await tryLock(name, 'b', 5000)).toBe(false)
    expect(await lockHolder(name)).toBe('a')
    expect(await renewLock(name, 'b', 5000)).toBe(false)
    expect(await renewLock(name, 'a', 5000)).toBe(true)
    await releaseLock(name, 'b') // not the owner: no effect
    expect(await lockHolder(name)).toBe('a')
    await releaseLock(name, 'a')
    expect(await tryLock(name, 'b', 5000)).toBe(true)
    await releaseLock(name, 'b')
  })

  test('a lock expires, so a crashed holder cannot block forever', async () => {
    const name = `x-${uniq()}`
    expect(await tryLock(name, 'a', 300)).toBe(true)
    await wait(450)
    expect(await tryLock(name, 'b', 300)).toBe(true)
    await releaseLock(name, 'b')
  })

  test('only one of two elections leads, and the other takes over when it stops', async () => {
    const name = `lead-${uniq()}`
    const log: string[] = []
    // A lease renews at most once a second (see leader.ts stepMs), so the TTL must outlast one step.
    const a = new LeaderElection(name, (l) => log.push(`a:${l}`), 3000)
    const b = new LeaderElection(name, (l) => log.push(`b:${l}`), 3000)
    a.start()
    await wait(150)
    b.start()
    await wait(400)
    expect([a.isLeader, b.isLeader]).toEqual([true, false])
    await a.stop()
    await wait(1500)
    expect(b.isLeader).toBe(true)
    await b.stop()
    expect(log[0]).toBe('a:true')
    expect(log).toContain('b:true')
  })

  test('the rate limit counts across callers and reports a retry time', async () => {
    const who = uniq()
    const results = []
    for (let i = 0; i < 4; i++) results.push(await sharedAllow('t', who, 3, 5000))
    expect(results.map((r) => r?.allowed)).toEqual([true, true, true, false])
    expect(results[3]?.retryAfter).toBeGreaterThan(0)
  })

  test('the rate limit counter always has a lifetime, even one written without it, and a window ends', async () => {
    const who = uniq()
    const key = rkey('rl', 't2', who)
    const c = (await redis())!
    await c.send('SET', [key, '9']) // a counter an older version left without an expiry
    expect(Number(await c.send('PTTL', [key]))).toBe(-1)
    expect((await sharedAllow('t2', who, 3, 5000))?.allowed).toBe(false)
    const ttl = Number(await c.send('PTTL', [key]))
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(5000)
    const brief = uniq()
    expect((await sharedAllow('t3', brief, 1, 300))?.allowed).toBe(true)
    expect((await sharedAllow('t3', brief, 1, 300))?.allowed).toBe(false)
    await wait(450)
    expect((await sharedAllow('t3', brief, 1, 300))?.allowed).toBe(true)
  })

  test('a bounded counter lets exactly its limit through when many ask at once, gives uses back, and never goes below zero', async () => {
    const key = rkey('t', `c-${uniq()}`)
    const asked = await Promise.all(Array.from({ length: 30 }, () => countUp(key, 7, 5000)))
    expect(asked.filter((r) => r?.ok)).toHaveLength(7)
    expect(await countOf(key)).toBe(7)
    const full = await countUp(key, 7, 5000)
    expect(full).toMatchObject({ ok: false, used: 7 })
    expect(full!.ttlMs).toBeGreaterThan(0)
    expect(full!.ttlMs).toBeLessThanOrEqual(5000)
    await countDown(key)
    expect(await countOf(key)).toBe(6)
    expect((await countUp(key, 7, 5000))?.ok).toBe(true)
    for (let i = 0; i < 10; i++) await countDown(key)
    expect(await countOf(key)).toBe(0)
    expect(await countOf(rkey('t', `none-${uniq()}`))).toBe(0)
    const c = (await redis())!
    expect(Number(await c.send('PTTL', [key]))).toBeGreaterThan(0) // it expires by itself
  })

  test('a claim has one holder at a time, and only its holder can let it go', async () => {
    const key = rkey('t', `claim-${uniq()}`)
    const got = await Promise.all(['a', 'b', 'c', 'd'].map((o) => claimKey(key, o, 5000)))
    expect(got.filter((g) => g === true)).toHaveLength(1)
    expect(got.filter((g) => g === false)).toHaveLength(3)
    const owner = ['a', 'b', 'c', 'd'][got.indexOf(true)]
    await unclaimKey(key, owner === 'a' ? 'b' : 'a') // not the holder
    expect(await claimKey(key, 'z', 5000)).toBe(false)
    await unclaimKey(key, owner)
    expect(await claimKey(key, 'z', 200)).toBe(true)
    await wait(350)
    expect(await claimKey(key, 'y', 5000)).toBe(true) // the first one expired by itself
  })

  test('a shared number only goes up, and a missing one reads as -1', async () => {
    const key = rkey('t', `n-${uniq()}`)
    expect(await numberOf(key)).toBe(-1)
    await raiseTo(key, 5, 5000)
    await raiseTo(key, 3, 5000)
    expect(await numberOf(key)).toBe(5)
    await raiseTo(key, 12, 5000)
    expect(await numberOf(key)).toBe(12)
    await raiseTo(key, 0, 200)
    await wait(350)
    expect(await numberOf(key)).toBe(12) // a lower write did not shorten or replace it
  })

  test('two relayers on one Redis: 20 submits at once are all sent with their own nonce, and the daily limit is the limit', async () => {
    const net = `n-${uniq()}`
    const chain = fakeChain({ lag: true })
    const mk = (extra: Record<string, string> = {}) => new Relayer('arc-testnet', { ...relayEnv, ...extra }, { publicClient: chain.client as never, now: () => RELAY_NOW * 1000, write: chain.write, state: new RedisRelayState(net) })
    const [a, b] = [mk(), mk()]
    const out = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).submit(relayRequest(i))))
    expect(out.filter((o) => o.ok)).toHaveLength(20)
    expect(chain.rejected).toBe(0)
    expect([...chain.sent].sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i))
    expect((await a.status()).usedToday).toBe(20)
    const c = (await redis())!
    expect(Number(await c.send('EXISTS', [rkey('relay', net, 'send-lock')]))).toBe(0) // the turn was given back

    const capNet = `n-${uniq()}`
    const chain2 = fakeChain()
    const mk2 = () => new Relayer('arc-testnet', { ...relayEnv, RELAY_DAILY_TX: '5', RELAY_PER_WALLET_HOURLY: '100' }, { publicClient: chain2.client as never, now: () => RELAY_NOW * 1000, write: chain2.write, state: new RedisRelayState(capNet) })
    const [c1, c2] = [mk2(), mk2()]
    const capped = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? c1 : c2).submit(relayRequest(i))))
    expect(capped.filter((o) => o.ok)).toHaveLength(5)
    expect(chain2.sent).toHaveLength(5)
  })

  test('JSON values expire, and takeJson reads once', async () => {
    const k = rkey('t', uniq())
    await setJson(k, { a: 1 }, 5000)
    expect(await getJson(k)).toEqual({ a: 1 })
    expect(await takeJson(k)).toEqual({ a: 1 })
    expect(await takeJson(k)).toBeNull()
    await setJson(k, { b: 2 }, 200)
    await wait(350)
    expect(await getJson(k)).toBeNull()
    await delKey(k)
  })

  test('heartbeats are read back with their age, and commands and pause flags work', async () => {
    await publishHeartbeat('keeper', { leader: true, paused: false, status: { running: true, executed: 3 } })
    const hb = await readHeartbeat('keeper')
    expect(hb?.leader).toBe(true)
    expect((hb?.status as { executed: number }).executed).toBe(3)
    expect(hb?.ageSec).toBeLessThan(3)
    expect(await popCommand('indexer')).toBeNull()
    expect(await pushCommand('indexer', 'restart')).toBe(true)
    expect(await popCommand('indexer')).toBe('restart')
    expect(COMMANDS).toContain('pause')
    expect(await isPaused('indexer')).toBe(false)
    await setPaused('indexer', true)
    expect(await isPaused('indexer')).toBe(true)
    await setPaused('indexer', false)
    expect(await isPaused('indexer')).toBe(false)
  })

  test('testnet and mainnet workers do not see each other: heartbeats, pause flags, commands and leaders are separate', async () => {
    await publishHeartbeat('keeper@arc-testnet', { leader: true, paused: false, status: { running: true, executed: 7 } })
    expect(await readHeartbeat('keeper@arc')).toBeNull()
    expect((await readHeartbeat('keeper@arc-testnet'))?.leader).toBe(true)
    await setPaused('keeper@arc', true)
    expect(await isPaused('keeper@arc')).toBe(true)
    expect(await isPaused('keeper@arc-testnet')).toBe(false)
    await setPaused('keeper@arc', false)
    expect(await pushCommand('keeper@arc', 'restart')).toBe(true)
    expect(await popCommand('keeper@arc-testnet')).toBeNull()
    expect(await popCommand('keeper@arc')).toBe('restart')
    // Both networks have a leader at the same time.
    const t = new LeaderElection('keeper@arc-testnet', () => undefined, 900)
    const m = new LeaderElection('keeper@arc', () => undefined, 900)
    t.start()
    m.start()
    await wait(400)
    expect([t.isLeader, m.isLeader]).toEqual([true, true])
    await t.stop()
    await m.stop()
  })

  test('the keeper saved state round-trips, and each network and shard has its own', async () => {
    const shard = { index: 0, count: 1 }
    const ctx = { chainId: 5042002, address: '0x00000000000000000000000000000000000000c1', shard, orderCursor: 120n, dcaCursor: 9n, openOrders: new Set([4n, 77n]), openDcas: new Set([2n]), retryOrders: new Set<bigint>(), retryDcas: new Set<bigint>() }
    const store = redisSnapshotStore('arc-testnet', shard)
    expect(await store.get()).toBeNull()
    await store.set(takeSnapshot(ctx, Date.now())!)
    expect(parseSnapshot(await store.get(), ctx)).toMatchObject({ orderCursor: 120n, dcaCursor: 9n, orders: [4n, 77n], dcas: [2n] })
    expect(await redisSnapshotStore('arc', shard).get()).toBeNull()
    expect(await redisSnapshotStore('arc-testnet', { index: 0, count: 2 }).get()).toBeNull()
    expect(await redisSnapshotStore('arc-testnet', { index: 1, count: 1 }).get()).toBeNull()
  })

  test('a shared cache serves the second replica from Redis', async () => {
    const name = `c-${uniq()}`
    let loads = 0
    const one = new TtlCache<{ n: number }>(5000, 10, name)
    const two = new TtlCache<{ n: number }>(5000, 10, name)
    const loader = async () => ({ n: ++loads })
    expect(await one.get('k', loader)).toEqual({ n: 1 })
    expect(await two.get('k', loader)).toEqual({ n: 1 })
    expect(loads).toBe(1)
  })

  test('an admin session made on one replica is accepted by another, and logout reaches both', async () => {
    const admin = '0x00000000000000000000000000000000000000aa'
    const recover = async () => admin
    const a = new AdminSessions([admin], { store: redisSessionStore, recover })
    const b = new AdminSessions([admin], { store: redisSessionStore, recover })
    const c = await a.challengeAsync(admin, SITE)
    if (!c.ok) throw new Error('challenge refused')
    const login = await b.login(admin, c.nonce, '0x' + '11'.repeat(65)) // another replica finishes the sign-in
    if (!login.ok) throw new Error(login.message)
    expect((await a.verifyAsync(login.token))?.address).toBe(admin)
    // The challenge works once.
    expect((await a.login(admin, c.nonce, '0x' + '11'.repeat(65))).ok).toBe(false)
    await a.logoutAsync(login.token)
    expect(await b.verifyAsync(login.token)).toBeNull()
  })

  test('a shared document: nothing, then a first copy, then newer copies with a rising revision (M2-5)', async () => {
    const name = `doc-${uniq()}`
    expect(await docFetch(name, 0)).toEqual({ rev: 0 })
    expect(await docPublish(name, 'one')).toBe(1)
    expect(await docFetch(name, 0)).toEqual({ rev: 1, value: 'one' })
    expect(await docFetch(name, 1)).toEqual({ rev: 1 })
    expect(await docPublish(name, 'two')).toBe(2)
    expect(await docFetch(name, 1)).toEqual({ rev: 2, value: 'two' })
    // The value keeps spaces, quotes and non-ASCII text exactly.
    const odd = '{"a": "b c", "d": "\u00e9\u4e2d"}'
    await docPublish(name, odd)
    expect((await docFetch(name, 0))?.value).toBe(odd)
  })

  test('seeding a shared document works for exactly one of many replicas at once and never overwrites a saved copy', async () => {
    const name = `doc-${uniq()}`
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => docSeed(name, `copy-${i}`)))
    expect(results.filter((r) => r === true)).toHaveLength(1)
    expect(results.filter((r) => r === false)).toHaveLength(7)
    const first = await docFetch(name, 0)
    expect(first?.rev).toBe(1)
    expect(await docSeed(name, 'late')).toBe(false)
    expect((await docFetch(name, 0))?.value).toBe(first?.value)
  })

  test('the daily budget through real Redis: replicas calling at once never pass the day, a wallet or the anonymous share (M2-5)', async () => {
    const kind = `b${uniq()}`
    const replicas = [0, 1, 2].map(() => new SharedBudget(kind, 30, { wallet: 0.2, anon: 0.3 }))
    // 30 a day, a wallet may use 6, callers with no sign-in 9 together. 3 replicas x 20 anonymous calls at the same moment.
    const anon = await Promise.all(Array.from({ length: 60 }, (_, i) => replicas[i % 3]!.reserve()))
    expect(anon.filter((v) => v === 'ok')).toHaveLength(9)
    expect(anon.filter((v) => v === 'anon')).toHaveLength(51)
    const wallet = await Promise.all(Array.from({ length: 30 }, (_, i) => replicas[i % 3]!.reserve('0xAbC')))
    expect(wallet.filter((v) => v === 'ok')).toHaveLength(6)
    // 15 of the 30 are used. Other wallets take the rest; the day then ends for everyone.
    const rest = await Promise.all(Array.from({ length: 40 }, (_, i) => replicas[i % 3]!.reserve(`0x${i}`)))
    expect(rest.filter((v) => v === 'ok')).toHaveLength(15)
    expect(rest.filter((v) => v === 'full')).toHaveLength(25)
    await replicas[0]!.refresh()
    expect(replicas[0]!.remaining).toBe(0)
  })

  test('two replicas through real Redis: a change saved on one is taken by the other, and a removal too', async () => {
    const name = `doc-${uniq()}`
    const held = { a: '{"keys":["x"]}', b: null as string | null }
    const a = new DocSync(name, { read: () => held.a, apply: (v) => void (held.a = v) })
    const b = new DocSync(name, { read: () => held.b, apply: (v) => void (held.b = v) })
    await a.sync() // nothing shared: a shares its copy
    await b.sync() // b takes it
    expect(held.b).toBe('{"keys":["x"]}')
    held.a = '{"keys":[]}'
    a.changed()
    await wait(100)
    await b.sync()
    expect(held.b).toBe('{"keys":[]}')
    expect(b.revision).toBe(a.revision)
  })
})

describe.skipIf(!PG)('postgres', () => {
  test('migrations run once and record the version, even when several processes start together', async () => {
    const url = PG as string
    const dbs = await Promise.all([openDb(url), openDb(url), openDb(url)])
    const rows = (await dbs[0]`select value from meta where key = 'schema_version'`) as { value: string }[]
    expect(rows[0]?.value).toBe(String(SCHEMA_VERSION))
    await migrate(dbs[1], true) // running again changes nothing
    const idx = (await dbs[0]`select indexname from pg_indexes where tablename = 'events'`) as { indexname: string }[]
    const names = idx.map((r) => r.indexname)
    expect(names).toContain('events_owner')
    expect(names).toContain('events_name_block')
    for (const d of dbs) await d.close()
  })

  test('events round-trip with large amounts as text', async () => {
    const db = await openDb(PG as string)
    const id = `t-${uniq()}`
    await db`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args) values (${id}, 1, '0xc', 10, 20, '0xh', 0, 'Test', '0xo', '1', ${JSON.stringify({ big: '340282366920938463463374607431768211455' })})`
    const rows = (await db`select args from events where id = ${id}`) as { args: string }[]
    expect(JSON.parse(rows[0].args).big).toBe('340282366920938463463374607431768211455')
    await db`delete from events where id = ${id}`
    await db.close()
  })
})
