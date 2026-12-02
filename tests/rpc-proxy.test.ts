import { describe, expect, test } from 'bun:test'
import { MAX_BATCH, RpcProxy, refuse } from '../server/rpc-proxy'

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
