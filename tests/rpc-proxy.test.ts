import { describe, expect, test } from 'bun:test'
import { MAX_BATCH, MAX_LOG_ADDRESSES, MAX_LOG_RANGE, RpcProxy, logRangeAgainstHead, logRangeNeedsHead, refuse } from '../server/rpc-proxy'

const TO = '0x3600000000000000000000000000000000000000'
const call = (data = '0x70a08231') => ({ to: TO, data })

function proxy(answer: (method: string) => unknown = (m) => `answer:${m}`) {
  const calls: string[] = []
  const p = new RpcProxy(async (method, params) => {
    calls.push(method + JSON.stringify(params))
    const a = answer(method)
    if (a instanceof Error) throw a
    return a
  }, 'test')
  return { p, calls }
}

const req = (method: string, params: unknown[] = [], id: unknown = 1) => ({ jsonrpc: '2.0', id, method, params })

describe('rpc proxy: what it forwards', () => {
  test('read methods are forwarded and the id comes back', async () => {
    const { p } = proxy()
    const { status, reply } = await p.handle(req('eth_call', [call(), 'latest'], 7))
    expect(status).toBe(200)
    expect(reply).toEqual({ jsonrpc: '2.0', id: 7, result: 'answer:eth_call' })
  })

  test('anything that sends, signs or scans is refused before it reaches a provider', async () => {
    const { p, calls } = proxy()
    for (const m of ['eth_sendRawTransaction', 'eth_sendTransaction', 'eth_sign', 'personal_sign', 'eth_subscribe', 'debug_traceTransaction', 'trace_block', 'eth_accounts', 'eth_getProof']) {
      const { reply } = await p.handle(req(m, []))
      expect((reply as { error: { code: number } }).error.code).toBe(-32601)
    }
    expect(calls).toEqual([])
  })

  test('a call needs a destination address, and a log query needs an address and a sane range', () => {
    expect(refuse(req('eth_call', [{ data: '0x' }]))?.code).toBe(-32602)
    expect(refuse(req('eth_call', [{ to: 'not an address' }]))?.code).toBe(-32602)
    expect(refuse(req('eth_getLogs', [{ fromBlock: '0x1', toBlock: '0x2' }]))?.message).toContain('address')
    expect(refuse(req('eth_getLogs', [{ address: TO, fromBlock: '0x1', toBlock: '0x3e8' }]))).toBeNull()
    expect(refuse(req('eth_getLogs', [{ address: TO, fromBlock: '0x0', toBlock: '0x2711' }]))?.code).toBe(-32012)
    expect(refuse({ method: 5 })?.code).toBe(-32600)
    expect(refuse(req('eth_call', [1, 2, 3, 4, 5]))?.code).toBe(-32602)
  })

  test('a batch is answered in order, one bad item does not spoil the rest, and an oversize batch is refused', async () => {
    const { p } = proxy()
    const { reply } = await p.handle([req('eth_chainId', [], 1), req('eth_sendRawTransaction', ['0x'], 2), req('eth_blockNumber', [], 3)])
    const r = reply as { id: number; result?: unknown; error?: unknown }[]
    expect(r.map((x) => x.id)).toEqual([1, 2, 3])
    expect(r[0].result).toBe('answer:eth_chainId')
    expect(r[1].error).toBeDefined()
    expect(r[2].result).toBe('answer:eth_blockNumber')
    const big = await p.handle(Array.from({ length: MAX_BATCH + 1 }, (_, i) => req('eth_chainId', [], i)))
    expect(big.status).toBe(413)
    expect((await p.handle([])).status).toBe(400)
    expect((await p.handle('nope')).status).toBe(400)
  })
})

describe('rpc proxy: sharing answers', () => {
  test('many visitors asking the same thing cost one upstream call', async () => {
    const { p, calls } = proxy()
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => p.handle(req('eth_call', [call(), 'latest'], i))))
    expect(results.every((r) => (r.reply as { result: string }).result === 'answer:eth_call')).toBe(true)
    expect(calls.length).toBe(1)
    // A different call is a different upstream call.
    await p.handle(req('eth_call', [call('0x12345678'), 'latest']))
    expect(calls.length).toBe(2)
  })

  test('the pending nonce is never shared', async () => {
    const { p, calls } = proxy()
    await p.handle(req('eth_getTransactionCount', [TO, 'pending']))
    await p.handle(req('eth_getTransactionCount', [TO, 'pending']))
    expect(calls.length).toBe(2)
  })

  test('an upstream failure is an error reply with the upstream code (a revert keeps its data), and is not remembered', async () => {
    let fail = true
    const calls: number[] = []
    const p = new RpcProxy(async () => {
      calls.push(1)
      if (fail) throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x08c379a0' })
      return '0x1'
    }, 'test2')
    const first = await p.handle(req('eth_call', [call(), 'latest']))
    expect((first.reply as { error: { code: number; data: string } }).error).toMatchObject({ code: 3, data: '0x08c379a0' })
    fail = false
    const second = await p.handle(req('eth_call', [call(), 'latest']))
    expect((second.reply as { result: string }).result).toBe('0x1')
    expect(calls.length).toBe(2)
  })

  test('an error without a code becomes an internal error reply, never a thrown exception', async () => {
    const { p } = proxy(() => new Error('socket hang up\nstack...'))
    const { status, reply } = await p.handle(req('eth_getBalance', [TO, 'latest']))
    expect(status).toBe(200)
    expect((reply as { error: { code: number; message: string } }).error).toEqual({ code: -32603, message: 'socket hang up' })
  })
})

describe('rpc proxy: log queries cannot be made wide', () => {
  const HEAD = 1_000_000
  const hex = (n: number) => '0x' + n.toString(16)
  const logs = (f: Record<string, unknown>) => req('eth_getLogs', [{ address: TO, ...f }])
  /** A proxy whose chain is at HEAD, counting what reaches the provider. */
  const chain = () => proxy((m) => (m === 'eth_blockNumber' ? hex(HEAD) : m === 'eth_getLogs' ? ['a log'] : 'x'))
  const errOf = (reply: unknown) => (reply as { error?: { code: number; message: string } }).error
  const asked = (calls: string[], method: string) => calls.filter((c) => c.startsWith(method)).length

  test('"latest" and a missing end are bounded by the chain head, not skipped', async () => {
    const { p, calls } = chain()
    for (const f of [{ fromBlock: '0x0', toBlock: 'latest' }, { fromBlock: 'earliest', toBlock: 'latest' }, { fromBlock: '0x1' }, { fromBlock: hex(HEAD - MAX_LOG_RANGE - 1) }, { fromBlock: 'earliest' }]) {
      const { reply } = await p.handle(logs(f))
      expect(errOf(reply)?.code).toBe(-32012)
      expect(errOf(reply)?.message).toContain(String(MAX_LOG_RANGE))
    }
    expect(asked(calls, 'eth_getLogs')).toBe(0)
  })

  test('a range that ends at the head and is within the limit is forwarded; so is one block, and a window with both ends given', async () => {
    const { p, calls } = chain()
    for (const f of [{ fromBlock: hex(HEAD - MAX_LOG_RANGE), toBlock: 'latest' }, { fromBlock: hex(HEAD - 5) }, { fromBlock: hex(HEAD) }, {}, { toBlock: hex(HEAD) }, { fromBlock: 'latest', toBlock: 'latest' }, { fromBlock: hex(5), toBlock: hex(5 + MAX_LOG_RANGE) }, { blockHash: '0x' + '11'.repeat(32) }]) {
      const { reply } = await p.handle(logs(f))
      expect(errOf(reply)).toBeUndefined()
    }
    expect(asked(calls, 'eth_getLogs')).toBe(8)
  })

  test('the limit is exact at the edge, with both ends given and with an open end', async () => {
    const { p } = chain()
    expect(errOf((await p.handle(logs({ fromBlock: hex(10), toBlock: hex(10 + MAX_LOG_RANGE) }))).reply)).toBeUndefined()
    expect(errOf((await p.handle(logs({ fromBlock: hex(10), toBlock: hex(10 + MAX_LOG_RANGE + 1) }))).reply)?.code).toBe(-32012)
    expect(errOf((await p.handle(logs({ fromBlock: hex(HEAD - MAX_LOG_RANGE) }))).reply)).toBeUndefined()
    expect(errOf((await p.handle(logs({ fromBlock: hex(HEAD - MAX_LOG_RANGE - 1) }))).reply)?.code).toBe(-32012)
  })

  test('many wide queries cost one shared head read, and the head is read only when the answer depends on it', async () => {
    const { p, calls } = chain()
    await Promise.all(Array.from({ length: 20 }, (_, i) => p.handle(logs({ fromBlock: hex(i), toBlock: 'latest' }))))
    expect(asked(calls, 'eth_blockNumber')).toBe(1)
    const fresh = chain()
    await fresh.p.handle(logs({ fromBlock: '0x1', toBlock: '0x9' }))
    await fresh.p.handle(logs({}))
    expect(asked(fresh.calls, 'eth_blockNumber')).toBe(0)
  })

  test('when the head cannot be read the query is not forwarded, and the reply says why', async () => {
    const { p, calls } = proxy((m) => (m === 'eth_blockNumber' ? new Error('upstream down') : ['a log']))
    const { reply } = await p.handle(logs({ fromBlock: '0x1', toBlock: 'latest' }))
    expect(errOf(reply)?.code).toBe(-32603)
    expect(asked(calls, 'eth_getLogs')).toBe(0)
    const junk = proxy((m) => (m === 'eth_blockNumber' ? 'not a number' : ['a log']))
    const r2 = await junk.p.handle(logs({ fromBlock: '0x1', toBlock: 'latest' }))
    expect(errOf(r2.reply)?.message).toContain('chain head')
    expect(asked(junk.calls, 'eth_getLogs')).toBe(0)
  })

  test('block bounds that are not numbers, "earliest" or "latest" are refused', () => {
    for (const bad of ['safe', 'finalized', 'pending', 'LATEST', '0x', '0xzz', '12', '', 5, {}, null, ['0x1'], '0x' + '1'.repeat(17)]) {
      expect(refuse(logs({ fromBlock: bad }))?.code).toBe(-32602)
      expect(refuse(logs({ toBlock: bad }))?.code).toBe(-32602)
    }
    expect(refuse(logs({ fromBlock: '0x' + 'f'.repeat(16), toBlock: '0x' + 'f'.repeat(16) }))).toBeNull()
  })

  test('the filter must name contracts: not null, not an empty list, not a long list, not anything that is not an address', () => {
    for (const address of [null, [], 'nope', 5, {}, [TO, 'nope'], [TO, 5], Array.from({ length: MAX_LOG_ADDRESSES + 1 }, () => TO), '0x1234']) {
      expect(refuse(req('eth_getLogs', [{ address, fromBlock: '0x1', toBlock: '0x2' }]))?.code).toBe(-32602)
    }
    expect(refuse(req('eth_getLogs', [{ address: [TO], fromBlock: '0x1', toBlock: '0x2' }]))).toBeNull()
    expect(refuse(req('eth_getLogs', [{ address: Array.from({ length: MAX_LOG_ADDRESSES }, () => TO) }]))).toBeNull()
    expect(refuse(req('eth_getLogs', [{ fromBlock: '0x1' }]))?.message).toContain('address')
    // "No address" in any spelling gets the plain explanation, not the one about malformed addresses.
    for (const none of [undefined, null, []]) expect(refuse(req('eth_getLogs', [{ address: none, fromBlock: '0x1', toBlock: '0x2' }]))?.message).toContain('needs an address')
  })

  test('a refused query in a batch does not spoil the rest, and nothing wide reaches a provider', async () => {
    const { p, calls } = chain()
    const { reply } = await p.handle([logs({ fromBlock: '0x0', toBlock: 'latest' }), req('eth_chainId', [], 2), logs({ fromBlock: hex(HEAD - 3) }), logs({ address: null })])
    const r = reply as { error?: { code: number } }[]
    expect(r.map((x) => x.error?.code)).toEqual([-32012, undefined, undefined, -32602])
    expect(asked(calls, 'eth_getLogs')).toBe(1)
  })

  test('the pure range check', () => {
    const q = (f: Record<string, unknown>) => req('eth_getLogs', [{ address: TO, ...f }])
    expect(logRangeNeedsHead(q({ fromBlock: '0x5' }))).toBe(true)
    expect(logRangeNeedsHead(q({ fromBlock: '0x5', toBlock: 'latest' }))).toBe(true)
    expect(logRangeNeedsHead(q({ fromBlock: 'earliest' }))).toBe(true)
    expect(logRangeNeedsHead(q({ fromBlock: '0x5', toBlock: '0x9' }))).toBe(false)
    expect(logRangeNeedsHead(q({}))).toBe(false)
    expect(logRangeNeedsHead(req('eth_call', []))).toBe(false)
    expect(logRangeAgainstHead(q({ fromBlock: '0x5' }), 10_005n)).toBeNull()
    expect(logRangeAgainstHead(q({ fromBlock: '0x5' }), 10_006n)?.code).toBe(-32012)
    expect(logRangeAgainstHead(q({ fromBlock: '0x5', toBlock: '0x9' }), 99_999_999n)).toBeNull()
    // A start after the head is not a scan.
    expect(logRangeAgainstHead(q({ fromBlock: hex(HEAD + 50) }), BigInt(HEAD))).toBeNull()
  })
})
