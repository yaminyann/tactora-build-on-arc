import { afterEach, describe, expect, test } from 'bun:test'
import { RPC_BATCH_SIZE, config } from '../src/config'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** Answers every JSON-RPC request with a block number and records how many requests each HTTP call carried. */
function fakeNode() {
  const batches: number[] = []
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body)) as { id: number } | { id: number }[]
    const list = Array.isArray(body) ? body : [body]
    batches.push(list.length)
    const answer = list.map((r) => ({ jsonrpc: '2.0', id: r.id, result: '0x10' }))
    return new Response(JSON.stringify(Array.isArray(body) ? answer : answer[0]), { headers: { 'content-type': 'application/json' } })
  }) as never
  return batches
}

describe('browser RPC batching', () => {
  test('the proxy takes big batches; the public endpoints get at most 10 (dRPC answers anything larger with HTTP 400)', () => {
    expect(RPC_BATCH_SIZE.proxy).toBe(50)
    expect(RPC_BATCH_SIZE.direct).toBeLessThanOrEqual(10)
    expect(RPC_BATCH_SIZE.direct).toBeGreaterThan(0)
  })

  test('reads sent straight to the public endpoint go out in batches of at most 10', async () => {
    const batches = fakeNode()
    const client = config.getClient({ chainId: 5042002 })
    await Promise.all(Array.from({ length: 35 }, () => client.request({ method: 'eth_blockNumber' })))
    expect(batches.reduce((a, b) => a + b, 0)).toBe(35)
    expect(Math.max(...batches)).toBeLessThanOrEqual(10)
    expect(batches.length).toBeGreaterThanOrEqual(4)
  })
})
