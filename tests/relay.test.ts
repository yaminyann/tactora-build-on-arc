import { describe, expect, test } from 'bun:test'
import { concat, encodeFunctionData, keccak256, numberToHex, pad, toBytes, type Address, type Hex } from 'viem'
import { ARC_CCTP, encodeHook } from '../src/trading/cctp'
import { bridgeReceiverFor, checkRelayBody, FORWARDABLE, forwarderAddressFor, Relayer, relayerKeyFor } from '../server/relay'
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
    const permit = { token: ALICE, value: '5000000', deadline: String(NOW + 600), v: 27, r: `0x${'01'.repeat(32)}`, s: `0x${'02'.repeat(32)}` }
    const ok = checkRelayBody({ ...good(), permit }, ORDERS, NOW)
    expect(ok.ok && ok.permit.value === 5_000_000n && ok.permit.v === 27).toBe(true)
    expect(checkRelayBody({ ...good(), permit: { ...permit, r: '0x12' } }, ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody({ ...good(), permit: { ...permit, value: '-1' } }, ORDERS, NOW).ok).toBe(false)
    expect(checkRelayBody({ ...good(), permit: { ...permit, v: 999 } }, ORDERS, NOW).ok).toBe(false)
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
})
