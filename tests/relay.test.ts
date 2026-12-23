import { describe, expect, test } from 'bun:test'
import { concat, encodeFunctionData, keccak256, numberToHex, pad, toBytes, type Address, type Hex } from 'viem'
import { ARC_CCTP, encodeHook } from '../src/trading/cctp'
import { bridgeReceiverFor, checkRelayBody, FORWARDABLE, forwarderAddressFor, Relayer, relayerKeyFor, type WriteRequest } from '../server/relay'
import { MemoryRelayState, RedisRelayState } from '../server/relay-state'
import { FakeRelayKv } from './fixtures/fake-relay-kv'
import { fakeChain } from './fixtures/fake-relay-chain'
import { ordersAbi } from '../src/trading/ordersAbi'

const ORDERS = `0x${'a1'.repeat(20)}` as Address
const FWD = `0x${'b2'.repeat(20)}` as Address
const ALICE = `0x${'c3'.repeat(20)}` as Address
const NOW = 1_800_000_000
const KEY = `0x${'11'.repeat(32)}` as Hex

const createOrder = encodeFunctionData({
  abi: ordersAbi,
  functionName: 'createOrder',
  args: [{ base: ALICE, side: 0, orderType: 0, amountIn: 5_000_000n, triggerPrice: 5n * 10n ** 22n, limitPrice: 0n, trailBps: 0, maxSlippageBps: 100, expiry: NOW + 86_400 }],
})
const sig = `0x${'ab'.repeat(65)}` as Hex
const good = (over: Record<string, unknown> = {}) => ({ request: { from: ALICE, to: ORDERS, nonce: '12345678901234567890123', deadline: String(NOW + 600), data: createOrder, ...over }, signature: sig })

describe('forwardable calls', () => {
  test('the four-byte selectors match the signatures the forwarder contract hashes', () => {
    // The relayer recognises a call by its first four bytes; the contract lists the same six by signature.
    const sigs: Record<string, string> = {
      createOrder: 'createOrder((address,uint8,uint8,uint256,uint256,uint256,uint16,uint16,uint40))',
      createDca: 'createDca(address,uint256,uint16,uint32,uint40,uint16,uint256)',
      cancelOrder: 'cancelOrder(uint256)',
      cancelDca: 'cancelDca(uint256)',
      pauseDca: 'pauseDca(uint256)',
      resumeDca: 'resumeDca(uint256)',
    }
    expect(Object.keys(sigs).sort()).toEqual(Object.keys(FORWARDABLE).sort())
    for (const [name, signature] of Object.entries(sigs)) {
      const selector = keccak256(toBytes(signature)).slice(0, 10)
      const data = name.startsWith('create') ? (name === 'createOrder' ? createOrder : encodeFunctionData({ abi: ordersAbi, functionName: 'createDca', args: [ALICE, 1n, 1, 3600, 0, 100, 0n] })) : encodeFunctionData({ abi: ordersAbi, functionName: name as 'cancelOrder', args: [1n] })
      expect(data.slice(0, 10)).toBe(selector)
      const r = checkRelayBody(good({ data }), ORDERS, NOW)
      expect(r.ok, name).toBe(true)
    }
  })
})

describe('what the relayer accepts', () => {
  test('a well-formed request is read back exactly, with big numbers kept whole', () => {
    const r = checkRelayBody(good(), ORDERS, NOW)
    if (!r.ok) throw new Error(r.message)
    expect(r.request.nonce).toBe(12345678901234567890123n)
    expect(r.request.from).toBe(ALICE)
    expect(r.action).toBe('create an order')
    expect(r.permit.token).toBe('0x0000000000000000000000000000000000000000')
  })
  test('a permit rides along when it is complete, and is refused when it is not', () => {
    const permit = { token: '0x3600000000000000000000000000000000000000', value: '5000000', deadline: String(NOW + 600), v: 27, r: `0x${'01'.repeat(32)}`, s: `0x${'02'.repeat(32)}` }
    const ok =checkRelayBody({ ...good(), permit }, ORDERS, NOW)
    expect(ok.ok && ok.permit.value === 5_000_000n && ok.permit.v === 27).toBe(true)
    expect(checkRelayBody({ ...good(), permit: { ...permit, r: '0x12' } }, ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody({ ...good(), permit: { ...permit, value: '-1' } }, ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody({ ...good(), permit: { ...permit, v: 999 } }, ORDERS, NOW).ok).toBe(false)
  })
  test('a permit is only taken for the token the call escrows', () => {
    const permit = (token: string) => ({ token, value: '5000000', deadline: String(NOW + 600), v: 27, r: `0x${'01'.repeat(32)}`, s: `0x${'02'.repeat(32)}` })
    const base = `0x${'7e'.repeat(20)}` as Address
    const order = (side: number) => encodeFunctionData({ abi: ordersAbi, functionName: 'createOrder', args: [{ base, side, orderType: 0, amountIn: 1n, triggerPrice: 1n, limitPrice: 0n, trailBps: 0, maxSlippageBps: 100, expiry: NOW + 86_400 }] })
    const usdc = '0x3600000000000000000000000000000000000000'
    const accepted = (data: Hex, token: string) => checkRelayBody({ ...good({ data }), permit: permit(token) }, ORDERS, NOW).ok
    expect(accepted(order(0), usdc)).toBe(true) // a buy escrows USDC
    expect(accepted(order(1), base)).toBe(true) // a sell escrows the coin
    expect(accepted(order(0), base)).toBe(false)
    expect(accepted(order(1), usdc)).toBe(false)
    expect(accepted(order(1), ALICE)).toBe(false) // any other contract's permit() would run at the relayer's expense
    expect(accepted(encodeFunctionData({ abi: ordersAbi, functionName: 'createDca', args: [base, 1n, 1, 3600, 0, 100, 0n] }), usdc)).toBe(true)
    expect(accepted(encodeFunctionData({ abi: ordersAbi, functionName: 'cancelOrder', args: [1n] }), usdc)).toBe(false) // nothing to permit
  })

  test('only the order contract is a valid target, in lower case too', () => {
    expect(checkRelayBody(good({ to: ORDERS.toLowerCase() }), ORDERS, NOW).ok).toBe(true)
    const other = checkRelayBody(good({ to: ALICE }), ORDERS, NOW)
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.status).toBe(403)
  })
  test('anything but the six user calls is refused, including keeper, owner and token calls', () => {
    for (const data of [
      encodeFunctionData({ abi: ordersAbi, functionName: 'execute', args: [1n, ALICE, '0x'] }),
      encodeFunctionData({ abi: ordersAbi, functionName: 'pause' }),
      encodeFunctionData({ abi: ordersAbi, functionName: 'setTreasury', args: [ALICE] }),
      encodeFunctionData({ abi: ordersAbi, functionName: 'expireOrder', args: [1n] }),
      '0xa9059cbb' + '00'.repeat(64),
      '0x',
      '0x12345678',
    ]) {
      const r = checkRelayBody(good({ data }), ORDERS, NOW)
      expect(r.ok, String(data).slice(0, 10)).toBe(false)
    }
  })
  test('an old request, a far-off deadline, oversized or malformed fields are refused', () => {
    const old = checkRelayBody(good({ deadline: String(NOW - 1) }), ORDERS, NOW)
    expect(old.ok).toBe(false)
    if (!old.ok) expect(old.status).toBe(410)
    expect(checkRelayBody(good({ deadline: String(NOW + 3 * 86_400) }), ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody(good({ data: ('0x' + '00'.repeat(2000)) as Hex }), ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody(good({ from: 'nope' }), ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody(good({ nonce: '1e9' }), ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody(good({ nonce: '9'.repeat(79) }), ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody({ ...good(), signature: '0x12' }, ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody(null, ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody({}, ORDERS, NOW).ok).toBe(false)
  })
})

describe('settings', () => {
  test('the forwarder and relayer key are per network and never shared with the keeper', () => {
    const env = { VITE_FORWARDER_ADDRESS_ARC_TESTNET: FWD, VITE_FORWARDER_ADDRESS_ARC_MAINNET: ALICE, KEEPER_PRIVATE_KEY: KEY, RELAYER_PRIVATE_KEY_ARC_TESTNET: KEY }
    expect(forwarderAddressFor('arc-testnet', env)).toBe(FWD)
    expect(forwarderAddressFor('arc', env)).toBe(ALICE)
    expect(relayerKeyFor('arc-testnet', env).key).toBe(KEY)
    expect(relayerKeyFor('arc', env).key).toBeUndefined() // the testnet key is not a mainnet fallback, and the keeper key is not a fallback at all
    expect(relayerKeyFor('arc', { KEEPER_PRIVATE_KEY: KEY }).error).toMatch(/RELAYER_PRIVATE_KEY_ARC/)
    expect(relayerKeyFor('arc-testnet', { RELAYER_PRIVATE_KEY_ARC_TESTNET: '0x12' }).error).toMatch(/malformed/)
    expect(relayerKeyFor('arc-testnet', { RELAYER_PRIVATE_KEY_FILE_ARC_TESTNET: '/k' }, () => KEY + '\n').key).toBe(KEY)
    expect(forwarderAddressFor('arc-testnet', { VITE_FORWARDER_ADDRESS_ARC_TESTNET: '0x123' })).toBeUndefined()
  })
})

describe('the relayer', () => {
  const env = { VITE_ORDERS_ADDRESS_ARC_TESTNET: ORDERS, VITE_FORWARDER_ADDRESS_ARC_TESTNET: FWD, RELAYER_PRIVATE_KEY_ARC_TESTNET: KEY }
  const client = (over: Record<string, unknown> = {}) => ({ getBalance: async () => 5n * 10n ** 18n, ...over }) as never

  test('says why it is off: no key, no forwarder, switched off, no gas money, daily limit', async () => {
    expect((await new Relayer('arc-testnet', {}, { publicClient: client() }).status()).reason).toMatch(/no order contract/i)
    expect((await new Relayer('arc-testnet', { VITE_ORDERS_ADDRESS_ARC_TESTNET: ORDERS }, { publicClient: client() }).status()).reason).toMatch(/No forwarder/)
    expect((await new Relayer('arc-testnet', { ...env, RELAYER_PRIVATE_KEY_ARC_TESTNET: undefined }, { publicClient: client() }).status()).reason).toMatch(/RELAYER_PRIVATE_KEY/)
    expect((await new Relayer('arc-testnet', { ...env, RELAY_ENABLED: 'false' }, { publicClient: client() }).status()).reason).toMatch(/switched off/)
    const broke = await new Relayer('arc-testnet', env, { publicClient: client({ getBalance: async () => 0n }) }).status()
    expect(broke.enabled).toBe(false)
    expect(broke.reason).toMatch(/gas money/)
    const on = await new Relayer('arc-testnet', env, { publicClient: client() }).status()
    expect(on).toMatchObject({ enabled: true, reason: null, forwarder: FWD, orders: ORDERS, dailyCap: 500 })
  })

  test('a request that would revert is refused with the reason, and nothing is sent', async () => {
    let sent = false
    const reverting = client({
      estimateContractGas: async () => {
        throw Object.assign(new Error('execution reverted'), { data: '0x' + keccak256(toBytes('NonceUsed()')).slice(2, 10) })
      },
      getTransactionCount: async () => {
        sent = true
        return 0
      },
    })
    const r = new Relayer('arc-testnet', env, { publicClient: reverting, now: () => NOW * 1000 })
    const out = await r.submit(good())
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.status).toBe(422)
      expect(out.message).toMatch(/already used/)
    }
    expect(sent).toBe(false)
  })

  test('a wrong target, an unsupported call and an expired request never reach the chain', async () => {
    let asked = 0
    const spy = client({ estimateContractGas: async () => { asked += 1; return 1n } })
    const r = new Relayer('arc-testnet', env, { publicClient: spy, now: () => NOW * 1000 })
    expect((await r.submit(good({ to: ALICE }))).ok).toBe(false)
    expect((await r.submit(good({ data: encodeFunctionData({ abi: ordersAbi, functionName: 'pause' }) }))).ok).toBe(false)
    expect((await r.submit(good({ deadline: String(NOW - 5) }))).ok).toBe(false)
    expect(asked).toBe(0)
  })

  test('a request that needs too much gas is refused before anything is sent', async () => {
    // What a smart-contract wallet that burns gas in its signature check would look like.
    const chain = fakeChain()
    const greedy = { ...chain.client, estimateContractGas: async () => 1_500_001n }
    const state = new MemoryRelayState()
    const r = new Relayer('arc-testnet', env, { publicClient: greedy as never, now: () => NOW * 1000, state, write: chain.write })
    const out = await r.submit(good(), { ip: '203.0.113.9' })
    expect(out).toMatchObject({ ok: false, status: 422 })
    expect(chain.writes).toBe(0)
    expect(await state.count('day', new Date(NOW * 1000).toISOString().slice(0, 10))).toBe(0)
    const raised = new Relayer('arc-testnet', { ...env, RELAY_MAX_GAS: '2000000' }, { publicClient: greedy as never, now: () => NOW * 1000, state: new MemoryRelayState(), write: chain.write })
    expect((await raised.submit(good())).ok).toBe(true)
  })

  test('one wallet cannot use the relayer without limit', async () => {
    const r = new Relayer('arc-testnet', { ...env, RELAY_PER_WALLET_HOURLY: '2' }, { publicClient: client({ estimateContractGas: async () => { throw new Error('execution reverted') } }), now: () => NOW * 1000 })
    expect((await r.submit(good())).ok).toBe(false) // 1: simulated, reverts
    expect((await r.submit(good())).ok).toBe(false) // 2: simulated, reverts
    const third = await r.submit(good())
    expect(third.ok).toBe(false)
    if (!third.ok) expect(third.status).toBe(429)
  })
})

describe('minting bridged USDC on Arc', () => {
  const env = { VITE_ORDERS_ADDRESS_ARC_TESTNET: ORDERS, RELAYER_PRIVATE_KEY_ARC_TESTNET: KEY } // no forwarder: minting does not need one
  const TM = ARC_CCTP.testnet.tokenMessenger
  const att = `0x${'cd'.repeat(65)}` as Hex
  const message = (o: { dst?: number; recipient?: Address; caller?: Hex; version?: number; amount?: bigint; mintTo?: Address; hook?: Hex } = {}) =>
    concat([
      numberToHex(o.version ?? 1, { size: 4 }),
      numberToHex(6, { size: 4 }),
      numberToHex(o.dst ?? 26, { size: 4 }),
      pad('0x01', { size: 32 }),
      pad(ALICE, { size: 32 }),
      pad(o.recipient ?? TM, { size: 32 }),
      o.caller ?? pad('0x', { size: 32 }),
      numberToHex(1000, { size: 4 }),
      numberToHex(1000, { size: 4 }),
      numberToHex(1, { size: 4 }),
      pad(ALICE, { size: 32 }),
      pad(o.mintTo ?? ORDERS, { size: 32 }),
      numberToHex(o.amount ?? 5_000_000n, { size: 32 }),
      pad(ALICE, { size: 32 }),
      numberToHex(0n, { size: 32 }),
      numberToHex(0n, { size: 32 }),
      numberToHex(0n, { size: 32 }),
      ...(o.hook ? [o.hook] : []),
    ])
  const client = (over: Record<string, unknown> = {}) => ({ getBalance: async () => 5n * 10n ** 18n, ...over }) as never

  test('is on with only a relayer key, and says so in the status', async () => {
    const st = await new Relayer('arc-testnet', env, { publicClient: client() }).status()
    expect(st.enabled).toBe(false) // order relaying still needs the forwarder
    expect(st.mint).toEqual({ enabled: true, reason: null })
    const off = await new Relayer('arc-testnet', { ...env, RELAYER_PRIVATE_KEY_ARC_TESTNET: undefined }, { publicClient: client() }).status()
    expect(off.mint.enabled).toBe(false)
    expect(off.mint.reason).toMatch(/RELAYER_PRIVATE_KEY/)
    const broke = await new Relayer('arc-testnet', env, { publicClient: client({ getBalance: async () => 0n }) }).status()
    expect(broke.mint).toEqual({ enabled: false, reason: 'The relayer wallet is out of gas money.' })
  })

  test('only a USDC burn for Arc, to Arc\'s token messenger, with nobody named to submit it, goes anywhere near the chain', async () => {
    let asked = 0
    const r = new Relayer('arc-testnet', env, { publicClient: client({ estimateContractGas: async () => { asked += 1; return 1n } }) })
    const refused = async (m: Hex, status: number) => {
      const out = await r.mint({ message: m, attestation: att })
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.status).toBe(status)
    }
    await refused(message({ dst: 3 }), 403) // for another chain
    await refused(message({ recipient: ALICE }), 403) // not the token messenger
    await refused(message({ caller: pad(ALICE, { size: 32 }) }), 403) // only the named address may submit it
    await refused(message({ version: 2 }), 400)
    await refused(message({ amount: 0n }), 400)
    await refused('0x1234', 400)
    expect((await r.mint({ message: 'nope', attestation: att })).ok).toBe(false)
    expect((await r.mint({ message: message(), attestation: '0x' })).ok).toBe(false)
    expect((await r.mint(null)).ok).toBe(false)
    expect(asked).toBe(0)
  })

  describe('deposits through the bridge receiver (the platform fee)', () => {
    const RECV = `0x${'d4'.repeat(20)}` as Address
    const renv = { ...env, VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET: RECV }
    const via = (o: { mintTo?: Address; caller?: Address; hook?: Hex } = {}) => message({ caller: pad(o.caller ?? RECV, { size: 32 }), mintTo: o.mintTo ?? RECV, hook: o.hook ?? encodeHook(ALICE, 10) })
    type Asked = { address?: string; functionName?: string }

    test('the receiver address is read from the settings, and only when it is an address', () => {
      expect(bridgeReceiverFor('arc-testnet', renv)).toBe(RECV)
      expect(bridgeReceiverFor('arc-testnet', { VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET: 'nope' })).toBeUndefined()
      expect(bridgeReceiverFor('arc', renv)).toBeUndefined()
    })

    test('a deposit that names the receiver is finished through the receiver', async () => {
      const seen: Asked[] = []
      const r = new Relayer('arc-testnet', renv, {
        publicClient: client({
          estimateContractGas: async (a: Asked) => {
            seen.push(a)
            throw new Error('execution reverted')
          },
        }),
      })
      const out = await r.mint({ message: via(), attestation: att })
      expect(out.ok).toBe(false) // the stand-in chain refuses, which is not the point: it was asked in the right place
      expect(seen).toHaveLength(1)
      expect(seen[0].address).toBe(RECV)
      expect(seen[0].functionName).toBe('finish')
    })

    test('a direct deposit still goes to the transmitter even when a receiver is set', async () => {
      const seen: Asked[] = []
      const r = new Relayer('arc-testnet', renv, {
        publicClient: client({
          estimateContractGas: async (a: Asked) => {
            seen.push(a)
            throw new Error('execution reverted')
          },
        }),
      })
      await r.mint({ message: message(), attestation: att })
      expect(seen[0].address).toBe(ARC_CCTP.testnet.messageTransmitter)
      expect(seen[0].functionName).toBe('receiveMessage')
    })

    test('anything that does not fully name the receiver is refused before the chain is asked', async () => {
      let asked = 0
      const spy = client({
        estimateContractGas: async () => {
          asked += 1
          return 1n
        },
      })
      const r = new Relayer('arc-testnet', renv, { publicClient: spy })
      const refused = async (m: Hex) => {
        const out = await r.mint({ message: m, attestation: att })
        expect(out.ok).toBe(false)
        if (!out.ok) expect(out.status).toBe(403)
      }
      await refused(via({ caller: ALICE })) // someone else is named to finish it
      await refused(via({ mintTo: ALICE })) // the receiver is not the one who gets the USDC
      await refused(via({ hook: '0x' })) // no hook data: nobody to pay
      await refused(via({ hook: '0x1234' }))
      // a receiver that is not configured on this network cannot be used at all
      const bare = new Relayer('arc-testnet', env, { publicClient: spy })
      expect((await bare.mint({ message: via(), attestation: att })).ok).toBe(false)
      expect(asked).toBe(0)
    })
  })

  test('a transfer that was already minted is said to be, and a bad attestation is refused before any gas is spent', async () => {
    let sent = false
    const used = new Relayer('arc-testnet', env, { publicClient: client({ estimateContractGas: async () => { throw new Error('execution reverted: Nonce already used') }, getTransactionCount: async () => { sent = true; return 0 } }) })
    const a = await used.mint({ message: message(), attestation: att })
    expect(a.ok).toBe(false)
    if (!a.ok) expect([a.status, a.message]).toEqual([409, 'This transfer was already minted.'])
    const bad = new Relayer('arc-testnet', env, { publicClient: client({ estimateContractGas: async () => { throw new Error('execution reverted') } }) })
    const b = await bad.mint({ message: message(), attestation: att })
    expect(b.ok).toBe(false)
    if (!b.ok) expect(b.status).toBe(422)
    expect(sent).toBe(false)
  })

  test('one recipient cannot make the relayer mint without limit', async () => {
    const r = new Relayer('arc-testnet', { ...env, RELAY_PER_WALLET_HOURLY: '1' }, { publicClient: client({ estimateContractGas: async () => { throw new Error('execution reverted') } }) })
    await r.mint({ message: message(), attestation: att })
    const second = await r.mint({ message: message(), attestation: att })
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.status).toBe(429)
  })

  describe('one burn is submitted once, however many ask', () => {
    const replica = (kv: FakeRelayKv, chain: ReturnType<typeof fakeChain>, over: Record<string, string> = {}) =>
      new Relayer('arc-testnet', { ...env, ...over }, { publicClient: chain.client as never, now: () => NOW * 1000, write: chain.write, state: new RedisRelayState('arc-testnet', kv, () => NOW * 1000, { pollMs: 2 }) })

    test('the browser and the watcher (or two replicas) asking at once: one mints, the other is told it is under way', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain({ simulateMs: 30 })
      const [a, b] = [replica(kv, chain), replica(kv, chain)]
      const out = await Promise.all([a.mint({ message: message(), attestation: att }), b.mint({ message: message(), attestation: att })])
      expect(out.filter((o) => o.ok)).toHaveLength(1)
      const other = out.find((o) => !o.ok)
      expect(other && !other.ok && [other.status, other.message]).toEqual([429, 'This transfer is being minted right now. Check again in a moment.'])
      expect(chain.sent).toHaveLength(1)
      expect(kv.keys().filter((k) => k.includes(':claim:'))).toEqual([]) // let go once it was done
    })

    test('two different deposits are not in each other\'s way', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain({ simulateMs: 20 })
      const [a, b] = [replica(kv, chain), replica(kv, chain)]
      const out = await Promise.all([a.mint({ message: message({ amount: 1_000_000n }), attestation: att }), b.mint({ message: message({ amount: 2_000_000n }), attestation: att })])
      expect(out.every((o) => o.ok)).toBe(true)
      expect(chain.sent.sort()).toEqual([0, 1])
    })

    test('a mint that fails lets go of the burn, so the next try is not told it is under way', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain({ simulateFails: 'execution reverted' })
      const a = replica(kv, chain)
      const first = await a.mint({ message: message(), attestation: att })
      const second = await a.mint({ message: message(), attestation: att })
      expect([first.ok, second.ok]).toEqual([false, false])
      if (!first.ok && !second.ok) expect([first.status, second.status]).toEqual([422, 422]) // not 429: the claim was let go
    })

    test('a burn that is being minted costs the trader nothing from their hourly share', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain({ simulateMs: 30 })
      const a = replica(kv, chain, { RELAY_PER_WALLET_HOURLY: '2' })
      const b = replica(kv, chain, { RELAY_PER_WALLET_HOURLY: '2' })
      const [first, second] = await Promise.all([a.mint({ message: message(), attestation: att }), b.mint({ message: message(), attestation: att })])
      expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1)
      const third = await a.mint({ message: message({ amount: 3_000_000n }), attestation: att })
      expect(third.ok).toBe(true) // two are allowed an hour: the first used one, the clash used none
      const clash = [first, second].find((o) => !o.ok)
      expect(clash && !clash.ok && clash.message).toMatch(/being minted/)
    })

    test('a mint counts against the day and the client network, like an order does', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain()
      const a = replica(kv, chain, { RELAY_PER_IP_DAILY: '1' })
      expect((await a.mint({ message: message({ amount: 1_000_000n }), attestation: att }, { ip: '198.51.100.7' })).ok).toBe(true)
      const second = await a.mint({ message: message({ amount: 2_000_000n }), attestation: att }, { ip: '198.51.100.7' })
      expect(second.ok).toBe(false)
      if (!second.ok) expect(second.status).toBe(429)
      expect((await a.status()).usedToday).toBe(1)
      // the server's own call for a deposit (the watcher) has no client address and is not held to a network's share
      expect((await a.mint({ message: message({ amount: 3_000_000n }), attestation: att })).ok).toBe(true)
    })
  })
})

// ---------------------------------------------------------------- several API replicas on one relayer key

describe('several API replicas on one relayer key', () => {
  const env = { VITE_ORDERS_ADDRESS_ARC_TESTNET: ORDERS, VITE_FORWARDER_ADDRESS_ARC_TESTNET: FWD, RELAYER_PRIVATE_KEY_ARC_TESTNET: KEY }
  const send = (i: number, over: Record<string, unknown> = {}) => good({ nonce: String(i), ...over })

  const replica = (kv: FakeRelayKv, chain: ReturnType<typeof fakeChain>, over: Record<string, string> = {}, opts: { lockWaitMs?: number } = {}) =>
    new Relayer('arc-testnet', { ...env, ...over }, { publicClient: chain.client as never, now: () => NOW * 1000, write: chain.write, state: new RedisRelayState('arc-testnet', kv, () => NOW * 1000, { pollMs: 2, ...opts }) })
  const two = (over: Record<string, string> = {}, chainOpts: Parameters<typeof fakeChain>[0] = {}) => {
    const kv = new FakeRelayKv()
    const chain = fakeChain(chainOpts)
    return { kv, chain, a: replica(kv, chain, over), b: replica(kv, chain, over) }
  }

  describe('the nonce', () => {
    test('20 submits at once across two replicas: all are sent, with consecutive nonces and no nonce error', async () => {
      const { chain, a, b } = two({}, { lag: true })
      const out = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).submit(send(i))))
      expect(out.filter((o) => o.ok)).toHaveLength(20)
      expect(chain.rejected).toBe(0) // nobody had to be told to try again
      expect([...chain.sent].sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i))
    })

    test('the same 20 without shared state do collide, which is why it is shared', async () => {
      const chain = fakeChain({ lag: true })
      const alone = () => new Relayer('arc-testnet', env, { publicClient: chain.client as never, now: () => NOW * 1000, write: chain.write, state: new MemoryRelayState(() => NOW * 1000) })
      const [a, b] = [alone(), alone()]
      await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).submit(send(i))))
      expect(chain.rejected).toBeGreaterThan(0)
    })

    test('a node that is a moment behind does not make a replica reuse a nonce', async () => {
      const { chain, a, b } = two({}, { lag: true })
      for (let i = 0; i < 6; i++) expect((await (i % 2 ? a : b).submit(send(i))).ok).toBe(true)
      expect(chain.rejected).toBe(0)
      expect(chain.sent).toEqual([0, 1, 2, 3, 4, 5])
    })

    test('a nonce error from the node is retried with the next nonce, and the transaction is counted once', async () => {
      const chain = fakeChain()
      const seen: number[] = []
      let first = true
      const r = new Relayer('arc-testnet', env, {
        publicClient: chain.client as never,
        now: () => NOW * 1000,
        state: new MemoryRelayState(() => NOW * 1000),
        write: async (w) => {
          seen.push(w.nonce)
          if (first) {
            first = false
            throw new Error('nonce too low')
          }
          return chain.write(w)
        },
      })
      const out = await r.submit(send(1))
      expect(out.ok).toBe(true)
      expect(seen).toEqual([0, 1])
      expect((await r.status()).usedToday).toBe(1)
    })

    test('three nonce errors in a row end in a failure that costs nothing', async () => {
      const chain = fakeChain()
      let calls = 0
      const r = new Relayer('arc-testnet', env, {
        publicClient: chain.client as never,
        now: () => NOW * 1000,
        state: new MemoryRelayState(() => NOW * 1000),
        write: async () => {
          calls += 1
          throw new Error('nonce too low')
        },
      })
      const out = await r.submit(send(1), { ip: '203.0.113.5' })
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.status).toBe(502)
      expect(calls).toBe(3)
      expect((await r.status()).usedToday).toBe(0)
    })

    test('any other send error is not retried', async () => {
      let calls = 0
      const r = new Relayer('arc-testnet', env, {
        publicClient: fakeChain().client as never,
        now: () => NOW * 1000,
        state: new MemoryRelayState(() => NOW * 1000),
        write: async () => {
          calls += 1
          throw new Error('insufficient funds for gas')
        },
      })
      expect((await r.submit(send(1))).ok).toBe(false)
      expect(calls).toBe(1)
    })

    test('the fee floor and a margin on the gas estimate reach the node', async () => {
      const seen: WriteRequest[] = []
      const chain = fakeChain()
      const r = new Relayer('arc-testnet', { ...env, RELAY_MIN_GAS_PRICE_GWEI: '50' }, { publicClient: chain.client as never, now: () => NOW * 1000, state: new MemoryRelayState(), write: async (w) => (seen.push(w), chain.write(w)) })
      await r.submit(send(1))
      expect(seen[0].gas).toBe(130_000n) // 100,000 estimated, plus 30%
      expect(seen[0].fees.maxFeePerGas).toBe(50_000_000_000n) // the estimate (30 gwei) is under the floor
      expect(seen[0].address).toBe(FWD)
      expect(seen[0].functionName).toBe('execute')
    })
  })

  describe('the send turn', () => {
    test('waiting for a receipt does not hold the turn: the next send goes while the last one confirms', async () => {
      const { chain, a, b } = two({}, { receiptMs: 40 })
      await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? a : b).submit(send(i))))
      expect(chain.receipts.most).toBeGreaterThan(1)
      expect(chain.sent).toHaveLength(6)
    })

    test('a turn that does not come in time is a busy answer, and nothing is used up', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain()
      kv.seed('tactora:relay:arc-testnet:send-lock', 'someone-slow', 60_000)
      const r = replica(kv, chain, { RELAY_PER_IP_DAILY: '1' }, { lockWaitMs: 30 })
      const out = await r.submit(send(1), { ip: '203.0.113.5' })
      expect(out.ok).toBe(false)
      if (!out.ok) expect([out.status, out.message]).toEqual([503, 'The relayer is busy with other requests. Try again in a moment, or send it from your own wallet.'])
      expect((await r.status()).usedToday).toBe(0)
      expect(chain.writes).toBe(0)
      // the network's share was given back: once the turn is free, the same client goes through
      kv.seed('tactora:relay:arc-testnet:send-lock', 'x', 1)
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect((await r.submit(send(2), { ip: '203.0.113.5' })).ok).toBe(true)
    })

    test('with Redis not answering, sending goes on from this process', async () => {
      const { kv, chain, a } = two({}, { lag: true })
      kv.down = true
      for (let i = 0; i < 4; i++) expect((await a.submit(send(i))).ok).toBe(true)
      expect(chain.sent).toEqual([0, 1, 2, 3])
      expect(chain.rejected).toBe(0)
    })
  })

  describe('the daily limit', () => {
    test('is the limit, not a multiple of it: 20 at once across two replicas, 5 allowed, exactly 5 sent', async () => {
      const { chain, a, b } = two({ RELAY_DAILY_TX: '5' })
      const out = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).submit(send(i))))
      expect(out.filter((o) => o.ok)).toHaveLength(5)
      const refused = out.filter((o) => !o.ok)
      expect(refused).toHaveLength(15)
      for (const o of refused) if (!o.ok) expect([o.status, o.message]).toEqual([503, 'The daily limit of gasless transactions is used up. Send it yourself instead.'])
      expect(chain.sent).toHaveLength(5)
    })

    test('either replica reports what both have used, and says when it is used up', async () => {
      const { a, b } = two({ RELAY_DAILY_TX: '3' })
      for (let i = 0; i < 3; i++) await a.submit(send(i))
      const st = await b.status()
      expect(st.usedToday).toBe(3)
      expect(st.enabled).toBe(false)
      expect(st.reason).toMatch(/daily limit/)
      expect(st.mint.enabled).toBe(false)
    })

    test('a transaction that was not sent gives its place back', async () => {
      const chain = fakeChain()
      let fail = true
      const r = new Relayer('arc-testnet', { ...env, RELAY_DAILY_TX: '1' }, {
        publicClient: chain.client as never,
        now: () => NOW * 1000,
        state: new MemoryRelayState(() => NOW * 1000),
        write: async (w) => {
          if (fail) throw new Error('rpc down')
          return chain.write(w)
        },
      })
      expect((await r.submit(send(1))).ok).toBe(false)
      expect((await r.status()).usedToday).toBe(0)
      fail = false
      expect((await r.submit(send(2))).ok).toBe(true)
      expect((await r.status()).usedToday).toBe(1)
    })

    test('a request the chain would refuse takes nothing from the day', async () => {
      const kv = new FakeRelayKv()
      const r = replica(kv, fakeChain({ simulateFails: 'execution reverted' }), { RELAY_DAILY_TX: '1' })
      for (let i = 0; i < 3; i++) {
        const out = await r.submit(send(i))
        if (!out.ok) expect(out.status).toBe(422)
      }
      expect((await r.status()).usedToday).toBe(0)
    })

    test('a new UTC day starts at zero', async () => {
      let now = NOW * 1000
      const chain = fakeChain()
      const r = new Relayer('arc-testnet', { ...env, RELAY_DAILY_TX: '1' }, { publicClient: chain.client as never, now: () => now, write: chain.write, state: new MemoryRelayState(() => now) })
      expect((await r.submit(send(1))).ok).toBe(true)
      expect((await r.submit(send(2))).ok).toBe(false)
      now += 86_400_000
      expect((await r.submit(send(3, { deadline: String(NOW + 87_000) }))).ok).toBe(true)
    })

    test('a trader\'s hourly share is shared too: two replicas cannot give them twice the number', async () => {
      const { a, b } = two({ RELAY_PER_WALLET_HOURLY: '3' })
      const out = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).submit(send(i))))
      expect(out.filter((o) => o.ok)).toHaveLength(3)
      const refused = out.filter((o) => !o.ok)
      for (const o of refused) if (!o.ok) expect(o.status).toBe(429)
    })
  })

  describe('the share of one client network', () => {
    test('one network gets a tenth of the day by default; the rest of the day stays for others', async () => {
      const { chain, a, b } = two({ RELAY_DAILY_TX: '100' })
      const out = []
      for (let i = 0; i < 15; i++) out.push(await (i % 2 ? a : b).submit(send(i), { ip: '203.0.113.9' }))
      expect(out.filter((o) => o.ok)).toHaveLength(10)
      for (const o of out.filter((x) => !x.ok)) if (!o.ok) expect([o.status, o.message]).toEqual([429, 'This network has used its share of gasless transactions today. Send it yourself, or try again tomorrow.'])
      expect((await a.submit(send(99), { ip: '203.0.113.10' })).ok).toBe(true) // another network is not affected
      expect(chain.sent).toHaveLength(11)
      expect((await b.status()).usedToday).toBe(11) // the refused ones took nothing from the day
    })

    test('the share is a tenth of the cap, never less than five, and can be set', async () => {
      const take = async (over: Record<string, string>) => {
        const { a } = two(over)
        let ok = 0
        for (let i = 0; i < 60; i++) if ((await a.submit(send(i), { ip: '203.0.113.9' })).ok) ok += 1
        return ok
      }
      expect(await take({ RELAY_DAILY_TX: '200' })).toBe(20)
      expect(await take({ RELAY_DAILY_TX: '20' })).toBe(5)
      expect(await take({ RELAY_DAILY_TX: '200', RELAY_PER_IP_DAILY: '7' })).toBe(7)
      expect(await take({ RELAY_DAILY_TX: '200', RELAY_PER_IP_DAILY: 'lots' })).toBe(20) // not a number: the default
    })

    test('the two replicas count one network together', async () => {
      const { chain, a, b } = two({ RELAY_PER_IP_DAILY: '4' })
      const out = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).submit(send(i), { ip: '198.51.100.20' })))
      expect(out.filter((o) => o.ok)).toHaveLength(4)
      expect(chain.sent).toHaveLength(4)
    })

    test('an IPv6 address counts as its /64, and an IPv4-mapped one as its IPv4 address', async () => {
      const { a } = two({ RELAY_PER_IP_DAILY: '1' })
      expect((await a.submit(send(1), { ip: '2001:db8:1:2::1' })).ok).toBe(true)
      expect((await a.submit(send(2), { ip: '2001:db8:1:2:aaaa:bbbb:cccc:5' })).ok).toBe(false) // same /64
      expect((await a.submit(send(3), { ip: '2001:db8:1:3::1' })).ok).toBe(true) // another /64
      expect((await a.submit(send(4), { ip: '203.0.113.7' })).ok).toBe(true)
      expect((await a.submit(send(5), { ip: '::ffff:203.0.113.7' })).ok).toBe(false) // the same client over IPv6
    })

    test('the server\'s own calls have no client address and are held only to the day', async () => {
      const { chain, a } = two({ RELAY_PER_IP_DAILY: '1' })
      for (let i = 0; i < 4; i++) expect((await a.submit(send(i))).ok).toBe(true)
      expect(chain.sent).toHaveLength(4)
    })

    test('a send that failed gives the network its place back', async () => {
      const chain = fakeChain()
      let fail = true
      const r = new Relayer('arc-testnet', { ...env, RELAY_PER_IP_DAILY: '1' }, {
        publicClient: chain.client as never,
        now: () => NOW * 1000,
        state: new MemoryRelayState(() => NOW * 1000),
        write: async (w) => {
          if (fail) throw new Error('rpc down')
          return chain.write(w)
        },
      })
      expect((await r.submit(send(1), { ip: '203.0.113.5' })).ok).toBe(false)
      fail = false
      expect((await r.submit(send(2), { ip: '203.0.113.5' })).ok).toBe(true)
    })

    test('a request the chain would refuse does not use the network\'s share', async () => {
      const sim = { fails: true }
      const chain = fakeChain()
      const client = { ...chain.client, estimateContractGas: async () => { if (sim.fails) throw new Error('execution reverted'); return 100_000n } }
      const r = new Relayer('arc-testnet', { ...env, RELAY_PER_IP_DAILY: '1' }, { publicClient: client as never, now: () => NOW * 1000, write: chain.write, state: new MemoryRelayState(() => NOW * 1000) })
      for (let i = 0; i < 3; i++) expect((await r.submit(send(i), { ip: '203.0.113.5' })).ok).toBe(false)
      sim.fails = false
      expect((await r.submit(send(9), { ip: '203.0.113.5' })).ok).toBe(true)
    })

    test('when the day runs out while a network\'s share was being taken, the share goes back', async () => {
      const kv = new FakeRelayKv()
      const chain = fakeChain()
      const a = replica(kv, chain, { RELAY_DAILY_TX: '1', RELAY_PER_IP_DAILY: '3' })
      const b = replica(kv, chain, { RELAY_DAILY_TX: '1', RELAY_PER_IP_DAILY: '3' })
      const out = await Promise.all([a.submit(send(1), { ip: '203.0.113.1' }), b.submit(send(2), { ip: '203.0.113.2' })])
      expect(out.filter((o) => o.ok)).toHaveLength(1)
      const day = new Date(NOW * 1000).toISOString().slice(0, 10)
      const state = new RedisRelayState('arc-testnet', kv)
      const held = [await state.count('ip-day', `${day}:203.0.113.1`), await state.count('ip-day', `${day}:203.0.113.2`)]
      expect(held.sort()).toEqual([0, 1]) // only the one that was sent holds a place
    })

    test('a network at its limit does not use up the day, even when it keeps asking', async () => {
      const { a, b } = two({ RELAY_DAILY_TX: '20', RELAY_PER_IP_DAILY: '2' })
      for (let i = 0; i < 10; i++) await (i % 2 ? a : b).submit(send(i), { ip: '203.0.113.5' })
      expect((await a.status()).usedToday).toBe(2)
      // other networks still have the other 18
      let ok = 0
      for (let i = 0; i < 18; i++) if ((await a.submit(send(100 + i), { ip: `198.51.100.${i + 1}` })).ok) ok += 1
      expect(ok).toBe(18)
    })
  })
})
