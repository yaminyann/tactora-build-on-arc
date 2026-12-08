import { describe, expect, test } from 'bun:test'
import { Backoff, retryDelay } from '../server/scale'
import { LeaderElection } from '../server/leader'
import { MAX_RETRIES, isTransient, retryDelay as queryDelay, shouldRetry, statusOf } from '../src/lib/queryRetry'
import { safeText } from '../src/lib/safeText'

describe('worker restart pause', () => {
  test('grows, is capped, and has jitter', () => {
    const zero = () => 0
    expect(retryDelay(1, 1_000, 60_000, zero)).toBe(1_000)
    expect(retryDelay(2, 1_000, 60_000, zero)).toBe(2_000)
    expect(retryDelay(4, 1_000, 60_000, zero)).toBe(8_000)
    expect(retryDelay(20, 1_000, 60_000, zero)).toBe(60_000)
    const high = retryDelay(1, 1_000, 60_000, () => 0.999)
    expect(high).toBeGreaterThan(1_000)
    expect(high).toBeLessThan(2_100)
  })
  test('a first attempt number below 1 is treated as the first', () => {
    expect(retryDelay(0, 1_000, 60_000, () => 0)).toBe(1_000)
  })
})

describe('items that keep failing', () => {
  test('only items with enough failures are listed, worst first, with the time left', () => {
    const b = new Backoff(1_000, 60_000)
    const now = 1_000_000
    for (let i = 0; i < 5; i++) b.fail('o7', now)
    for (let i = 0; i < 3; i++) b.fail('d2', now)
    b.fail('o9', now)
    const s = b.stuck(3, now)
    expect(s.map((x) => x.key)).toEqual(['o7', 'd2'])
    expect(s[0].fails).toBe(5)
    expect(s[0].retryInMs).toBe(16_000)
    expect(b.stuck(3, now + 100_000)[0].retryInMs).toBe(0)
  })
  test('one stuck item does not block the others', () => {
    const b = new Backoff(1_000, 60_000)
    b.fail('o1', 0)
    expect(b.ready('o1', 10)).toBe(false)
    expect(b.ready('o2', 10)).toBe(true)
  })
  test('the list is capped', () => {
    const b = new Backoff(1_000, 60_000)
    for (let i = 0; i < 50; i++) for (let j = 0; j < 3; j++) b.fail(`o${i}`, 0)
    expect(b.stuck(3, 0, 20).length).toBe(20)
  })
})

describe('leader election without Redis', () => {
  test('a process with nothing to coordinate with leads at once and gives it back on stop', async () => {
    const seen: boolean[] = []
    const e = new LeaderElection('keeper@test', (l) => seen.push(l), 30_000)
    e.start()
    await new Promise((r) => setTimeout(r, 50))
    expect(e.isLeader).toBe(true)
    await e.stop()
    expect(e.isLeader).toBe(false)
    expect(seen).toEqual([true, false])
  })
})

describe('read retries', () => {
  test('a rate limit or a server error is retried, a revert or a bad request is not', () => {
    expect(isTransient({ status: 429 })).toBe(true)
    expect(isTransient({ status: 503 })).toBe(true)
    expect(isTransient({ status: 400 })).toBe(false)
    expect(isTransient({ status: 404 })).toBe(false)
    expect(isTransient(new Error('Request exceeds defined limit'))).toBe(true)
    expect(isTransient(new Error('Failed to fetch'))).toBe(true)
    expect(isTransient(new Error('execution reverted: InvalidParameters'))).toBe(false)
    expect(isTransient(new Error('HTTP 502 Bad Gateway'))).toBe(true)
  })
  test('at most three more tries', () => {
    expect(MAX_RETRIES).toBe(3)
    expect(shouldRetry(0, { status: 500 })).toBe(true)
    expect(shouldRetry(2, { status: 500 })).toBe(true)
    expect(shouldRetry(3, { status: 500 })).toBe(false)
    expect(shouldRetry(0, { status: 400 })).toBe(false)
  })
  test('the pause grows, stays under 15 s, and a server-given wait wins', () => {
    const lo = () => 0
    const hi = () => 0.999
    expect(queryDelay(1, undefined, lo)).toBe(1_000)
    expect(queryDelay(1, undefined, hi)).toBeLessThan(2_000)
    expect(queryDelay(2, undefined, lo)).toBe(2_000)
    expect(queryDelay(30, undefined, hi)).toBeLessThanOrEqual(15_000)
    expect(queryDelay(1, { retryAfter: 7 })).toBe(7_000)
  })
  test('a status is found in the error, its cause or its text', () => {
    expect(statusOf({ response: { status: 429 } })).toBe(429)
    expect(statusOf({ cause: { status: 502 } })).toBe(502)
    expect(statusOf(new Error('Backend answered status 503'))).toBe(503)
    expect(statusOf(new Error('nothing'))).toBeNull()
  })
})

describe('text shown to people', () => {
  test('an RPC address with a key in it keeps only its host', () => {
    const t = safeText(new Error('HTTP request failed. URL: https://rpc.example.com/v1/SECRETKEY123456?apikey=abc Request body: {}'))
    expect(t).not.toContain('SECRETKEY')
    expect(t).not.toContain('apikey')
    expect(t).toContain('https://rpc.example.com')
  })
  test('a 32-byte hex value and long call data are hidden', () => {
    const key = '0x' + 'ab'.repeat(32)
    expect(safeText(`bad key ${key}`)).not.toContain('abab')
    expect(safeText('data 0x' + 'cd'.repeat(80))).not.toContain('cdcd')
  })
  test('a bearer value and a stack are removed', () => {
    expect(safeText('failed, token: abcdefghijklmnop12345')).not.toContain('abcdefghijklmnop')
    expect(safeText('boom\n    at fn (file.ts:1:2)\n    at other (x.ts:3:4)')).toBe('boom')
  })
  test('a short error keeps its words and an empty one gets a plain line', () => {
    expect(safeText(new Error('The oracle price is stale'))).toBe('The oracle price is stale')
    expect(safeText(undefined)).toMatch(/Something went wrong/)
    expect(safeText('x'.repeat(500)).length).toBeLessThanOrEqual(240)
  })
})
