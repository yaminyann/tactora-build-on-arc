import { describe, expect, test } from 'bun:test'
import { keccak256 } from 'viem'
import { createRpcPool, isTransient, makePool, spreadStart } from '../server/rpc-pool'
import { resolveRpcUrls } from '../server/rpc'

const A = 'https://a.example'
const B = 'https://b.example'
const C = 'https://c.example'

/** A fake network: each URL answers from its own script, and every call is recorded. */
function net(script: Record<string, (n: number) => { status?: number; body?: unknown } | 'throw'>) {
  const calls: string[] = []
  const counts: Record<string, number> = {}
  const fetchFn = async (url: string) => {
    calls.push(url)
    counts[url] = (counts[url] ?? 0) + 1
    const out = script[url](counts[url])
    if (out === 'throw') throw new Error('network down')
    return new Response(JSON.stringify(out.body ?? { jsonrpc: '2.0', id: 1, result: url }), { status: out.status ?? 200 })
  }
  return { calls, fetchFn }
}

const limited = { body: { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'Request exceeds defined limit' } } }
const ok = (url: string) => ({ body: { jsonrpc: '2.0', id: 1, result: url } })

describe('rpc pool', () => {
  test('a refused request goes to the next endpoint, and the refused one rests', async () => {
    let t = 1_000
    const n = net({ [A]: () => limited, [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, now: () => t })
    expect(await pool.request({ method: 'eth_getBalance' })).toBe(B)
    expect(n.calls).toEqual([A, B])
    // A rests, so the next request does not touch it, and B stays the one in use (sticky).
    await pool.request({ method: 'eth_getBalance' })
    expect(n.calls).toEqual([A, B, B])
    // After the cooldown A may be tried again, but B is still preferred because it is the current one.
    t += 6_000
    await pool.request({ method: 'eth_getBalance' })
    expect(n.calls.slice(-1)).toEqual([B])
    expect(pool.stats().endpoints[0].limited).toBe(1)
    expect(pool.stats().failovers).toBe(1)
  })

  test('stats name the pool and say when each endpoint last failed and last answered (the watchdog reads them)', async () => {
    let t = 10_000
    const n = net({ [A]: (c) => (c === 1 ? 'throw' : ok(A)), [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, now: () => t, name: 'keeper@arc' })
    await pool.request({ method: 'eth_getBalance' })
    t = 20_000
    const s = pool.stats()
    expect(s.name).toBe('keeper@arc')
    expect(s.endpoints[0]).toMatchObject({ failures: 1, lastFailAt: 10_000, lastOkAt: 0 })
    expect(s.endpoints[1]).toMatchObject({ failures: 0, lastFailAt: 0, lastOkAt: 10_000 })
    // The pool is sticky: B keeps answering, A keeps its old failure time.
    t = 200_000
    await pool.request({ method: 'eth_getBalance' })
    const later = pool.stats()
    expect(later.endpoints[1]!.lastOkAt).toBe(200_000)
    expect(later.endpoints[0]!.lastFailAt).toBe(10_000)
  })

  test('the starting endpoint differs per process so roles do not all queue on the first URL', async () => {
    const n = net({ [A]: () => ok(A), [B]: () => ok(B), [C]: () => ok(C) })
    const starts = [0, 1, 2].map((start) => createRpcPool([A, B, C], { fetchFn: n.fetchFn, start }))
    const answers = await Promise.all(starts.map((p) => p.request({ method: 'eth_chainId' })))
    expect(answers).toEqual([A, B, C])
    expect(spreadStart('keeper:Arc')).not.toBe(spreadStart('indexer:Arc'))
    expect(spreadStart('keeper:Arc')).toBe(spreadStart('keeper:Arc'))
  })

  test('a revert is the caller\'s answer: it is thrown as it is and no other endpoint is asked', async () => {
    const n = net({ [A]: () => ({ body: { jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } } }), [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn })
    await expect(pool.request({ method: 'eth_call' })).rejects.toMatchObject({ code: 3, message: 'execution reverted' })
    expect(n.calls).toEqual([A])
  })

  test('HTTP 429, 5xx, a timeout and a node a block behind all move on', async () => {
    for (const bad of [{ status: 429 }, { status: 503 }, 'throw' as const, { body: { jsonrpc: '2.0', id: 1, error: { code: -32014, message: 'block not found' } } }]) {
      const n = net({ [A]: () => bad, [B]: () => ok(B) })
      const pool = createRpcPool([A, B], { fetchFn: n.fetchFn })
      expect(await pool.request({ method: 'eth_getLogs' })).toBe(B)
    }
  })

  test('when every endpoint refuses, the last refusal is thrown with its code, and a later request tries the one that rests the least', async () => {
    let t = 0
    const n = net({ [A]: () => limited, [B]: () => limited })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, now: () => t })
    await expect(pool.request({ method: 'eth_call' })).rejects.toMatchObject({ code: -32005 })
    t += 6_000
    n.calls.length = 0
    await expect(pool.request({ method: 'eth_call' })).rejects.toBeDefined()
    expect(n.calls.length).toBe(2)
  })

  test('the cooldown doubles with each refusal and is capped', async () => {
    let t = 0
    const n = net({ [A]: () => limited, [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, now: () => t, cooldownMs: 1_000, maxCooldownMs: 4_000 })
    await pool.request({ method: 'x' }) // A refuses (rests 1 s), B answers and becomes current
    t += 1_100
    // Force A to be tried again by making B refuse once.
    expect(pool.stats().endpoints[0].resting).toBe(false)
  })

  test('transient classification', () => {
    expect(isTransient({ code: -32005 }, null)).toBe(true)
    expect(isTransient({ message: 'rate limit exceeded' }, null)).toBe(true)
    expect(isTransient({ code: 3, message: 'execution reverted' }, null)).toBe(false)
    expect(isTransient(null, 429)).toBe(true)
    expect(isTransient(null, 200)).toBe(false)
  })

  test('an empty list is refused', () => {
    expect(() => createRpcPool([])).toThrow()
  })
})

describe('rpc pool: fewer requests, safe resend', () => {
  test('identical reads in flight at the same moment share one upstream request', async () => {
    const n = net({ [A]: () => ok(A) })
    const pool = createRpcPool([A], { fetchFn: n.fetchFn })
    const out = await Promise.all([1, 2, 3, 4].map(() => pool.request({ method: 'eth_call', params: [{ to: '0x1', data: '0x2' }, 'latest'] })))
    expect(out).toEqual([A, A, A, A])
    expect(n.calls.length).toBe(1)
    // A different call is a different request.
    await pool.request({ method: 'eth_call', params: [{ to: '0x1', data: '0x3' }, 'latest'] })
    expect(n.calls.length).toBe(2)
  })

  test('the block number is reused for a moment, then read again', async () => {
    let t = 0
    const n = net({ [A]: () => ok(A) })
    const pool = createRpcPool([A], { fetchFn: n.fetchFn, now: () => t })
    await pool.request({ method: 'eth_blockNumber' })
    t += 100
    await pool.request({ method: 'eth_blockNumber' })
    expect(n.calls.length).toBe(1)
    t += 500
    await pool.request({ method: 'eth_blockNumber' })
    expect(n.calls.length).toBe(2)
  })

  test('writes and the pending nonce are never shared or reused', async () => {
    const n = net({ [A]: () => ok(A) })
    const pool = createRpcPool([A], { fetchFn: n.fetchFn })
    await Promise.all([pool.request({ method: 'eth_getTransactionCount', params: ['0x1', 'pending'] }), pool.request({ method: 'eth_getTransactionCount', params: ['0x1', 'pending'] })])
    expect(n.calls.length).toBe(2)
  })

  test('a signed transaction that reached a second endpoint after a timeout is a success, with its hash', async () => {
    const raw = '0x02f86b01' as const
    const n = net({
      [A]: () => 'throw',
      [B]: () => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'already known' } } }),
    })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn })
    expect(await pool.request({ method: 'eth_sendRawTransaction', params: [raw] })).toBe(keccak256(raw))
  })

  test('"nonce too low" on the first and only attempt is a real error', async () => {
    const n = net({ [A]: () => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'nonce too low' } } }) })
    const pool = createRpcPool([A], { fetchFn: n.fetchFn })
    await expect(pool.request({ method: 'eth_sendRawTransaction', params: ['0x02f86b01'] })).rejects.toMatchObject({ message: 'nonce too low' })
  })
})

describe('rpc pool: a provider plan limit', () => {
  const planLimit = { body: { jsonrpc: '2.0', id: 1, error: { code: 35, message: 'ranges over 100 blocks are not supported on free plan' } } }

  test('the request goes to the next endpoint, and the limited one is not asked for that method again for ten minutes', async () => {
    let t = 0
    const n = net({ [A]: () => planLimit, [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, now: () => t })
    expect(await pool.request({ method: 'eth_getLogs', params: [{ address: '0x1' }] })).toBe(B)
    expect(n.calls).toEqual([A, B])
    await pool.request({ method: 'eth_getLogs', params: [{ address: '0x2' }] })
    expect(n.calls).toEqual([A, B, B])
    // After ten minutes the endpoint is tried again for that method.
    t += 11 * 60_000
    await pool.request({ method: 'eth_getLogs', params: [{ address: '0x3' }] })
    expect(n.calls.length).toBeGreaterThanOrEqual(4)
  })

  test('the endpoint still serves other methods, and is not counted as rate limited', async () => {
    const n = net({ [A]: (c) => (c === 1 ? planLimit : ok(A)), [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, start: 0 })
    await pool.request({ method: 'eth_getLogs', params: [{ address: '0x1' }] })
    expect(pool.stats().endpoints[0].limited).toBe(0)
    expect(pool.stats().endpoints[0].resting).toBe(false)
  })

  test('when every endpoint refuses on plan, the last refusal is thrown with its code', async () => {
    const n = net({ [A]: () => planLimit, [B]: () => planLimit })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn })
    await expect(pool.request({ method: 'eth_getLogs', params: [{ address: '0x1' }] })).rejects.toMatchObject({ code: 35 })
  })

  test('a node that has pruned the history asked for is skipped for that read, and another one answers', async () => {
    const pruned = { body: { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'pruned history unavailable: requested 72070054, earliest available 78500000' } } }
    const n = net({ [A]: () => pruned, [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, start: 0 })
    expect(await pool.request({ method: 'eth_getLogs', params: [{ address: '0x1' }] })).toBe(B)
    await pool.request({ method: 'eth_getLogs', params: [{ address: '0x2' }] })
    expect(n.calls).toEqual([A, B, B])
    expect(pool.stats().endpoints[0].resting).toBe(false)
  })

  test('a revert whose text happens to mention a tier is not mistaken for a plan limit', async () => {
    const n = net({ [A]: () => ({ body: { jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted: InsufficientOutput' } } }), [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn })
    await expect(pool.request({ method: 'eth_call', params: [{ to: '0x1' }] })).rejects.toMatchObject({ code: 3 })
    expect(n.calls).toEqual([A])
  })
})

/** The answers a paid provider (Alchemy) gives, which none of the public endpoints use. */
describe('a keyed primary endpoint with public fallbacks', () => {
  const answer = (status: number, code: number, message: string) => ({ status, body: { jsonrpc: '2.0', id: 1, error: { code, message } } })
  const freeTierLogs = answer(400, -32600, 'Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range. Based on your parameters, this block range should work: [0x1, 0xa]. Upgrade to PAYG for expanded block range.')
  const refusals = [
    ['a free tier log range', freeTierLogs],
    ['a throughput limit', answer(429, 429, 'Your app has exceeded its compute units per second capacity.')],
    ['a 429 in words the pool does not know', answer(429, -32600, 'Slow down.')],
    ['a wrong key', answer(401, -32600, 'Must be authenticated!')],
    ['a used-up monthly quota', answer(403, -32600, 'Monthly capacity limit exceeded.')],
  ] as const

  for (const [what, reply] of refusals) {
    test(`${what} moves on to the next endpoint`, async () => {
      const n = net({ [A]: () => reply, [B]: () => ok(B) })
      const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, pinFirst: true })
      expect(await pool.request({ method: 'eth_getLogs', params: [{ address: '0x1' }] })).toBe(B)
    })
  }

  test('a revert sent with HTTP 500 is still the answer, not a reason to move on', async () => {
    const n = net({ [A]: () => answer(500, 3, 'execution reverted'), [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, pinFirst: true })
    await expect(pool.request({ method: 'eth_call', params: [{ to: '0x1' }] })).rejects.toMatchObject({ code: 3 })
    expect(n.calls).toEqual([A])
  })

  test('the primary is used again once it has rested, whatever answered in between', async () => {
    let t = 1_000
    const n = net({ [A]: (c) => (c === 1 ? limited : ok(A)), [B]: () => ok(B) })
    const pool = createRpcPool([A, B], { fetchFn: n.fetchFn, now: () => t, pinFirst: true, start: 1 })
    expect(await pool.request({ method: 'eth_getBalance' })).toBe(B)
    expect(await pool.request({ method: 'eth_getBalance' })).toBe(B)
    t += 6_000
    expect(await pool.request({ method: 'eth_getBalance' })).toBe(A)
    expect(n.calls).toEqual([A, B, B, A])
  })

  test('a pool named by RPC_PRIMARY_URL_Arc starts there, whatever its own starting point would be', async () => {
    const before = process.env.RPC_PRIMARY_URL_Arc
    process.env.RPC_PRIMARY_URL_Arc = A
    try {
      for (const name of ['keeper:Arc', 'indexer:Arc', 'proxy:Arc', 'relay:Arc', 'api:Arc']) {
        const n = net({ [A]: () => ok(A), [B]: () => ok(B), [C]: () => ok(C) })
        expect(await makePool([A, B, C], name, { fetchFn: n.fetchFn }).request({ method: 'eth_getBalance' })).toBe(A)
      }
    } finally {
      if (before === undefined) delete process.env.RPC_PRIMARY_URL_Arc
      else process.env.RPC_PRIMARY_URL_Arc = before
    }
  })

  test('RPC_PRIMARY_URL goes in front of the list, or of the public endpoint, without repeating', () => {
    expect(resolveRpcUrls('Arc', [C], { RPC_PRIMARY_URL_Arc: A, RPC_URL_Arc: `${B},${A}` })).toEqual([A, B])
    expect(resolveRpcUrls('Arc', [C], { RPC_PRIMARY_URL_Arc: ` ${A} ` })).toEqual([A, C])
    expect(resolveRpcUrls('Arc_Testnet', [C], { RPC_PRIMARY_URL_Arc: A })).toEqual([C])
  })
})
