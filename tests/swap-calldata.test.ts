import { describe, expect, test } from 'bun:test'
import { decodeFunctionData, encodeFunctionData, parseAbi, type Address, type Hex } from 'viem'
import { AggregatorError, assertNotWorseThanShown, assertSwapMatchesRequest, assertZeroExSettler, parseRawQuote, type SwapQuote, type SwapQuoteRequest } from '../src/trading/aggregator'
import fixture from './fixtures/kyber-usdc-eurc-quote.json'
import zeroExFixture from './fixtures/zeroex-exec-arc.json'

// A real KyberSwap quote for 10 USDC to EURC on Arc, captured through the gateway on 2026-11-26.
const TAKER = '0xD9fB5814Efc81848E654312860E0401AE88b115E' as Address
const USDC = '0x3600000000000000000000000000000000000000' as Address
const EURC = '0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1' as Address
const req: SwapQuoteRequest = { chainId: 5042, sellToken: USDC, buyToken: EURC, sellAmount: 10_000_000n, taker: TAKER, slippageBps: 50 }

const kyberAbi = parseAbi([
  'function swap((address callTarget,address approveTarget,bytes targetData,(address srcToken,address dstToken,address[] srcReceivers,uint256[] srcAmounts,address[] feeReceivers,uint256[] feeAmounts,address dstReceiver,uint256 amount,uint256 minReturnAmount,uint256 flags,bytes permit) desc,bytes clientData) execution) payable returns (uint256 returnAmount, uint256 gasUsed)',
])

function quote(): SwapQuote {
  const q = parseRawQuote(fixture as never)
  if (!q?.transaction) throw new Error('fixture has no transaction')
  return q
}

/** Re-encodes the real calldata with one field of the swap description changed. */
function tampered(change: (desc: Record<string, unknown>) => void): SwapQuote {
  const q = quote()
  const decoded = decodeFunctionData({ abi: kyberAbi, data: q.transaction!.data })
  const exec = structuredClone(decoded.args[0]) as unknown as { desc: Record<string, unknown> }
  change(exec.desc)
  const data = encodeFunctionData({ abi: kyberAbi, functionName: 'swap', args: [exec as never] })
  return { ...q, transaction: { ...q.transaction!, data } }
}

const refused = (q: SwapQuote, r: SwapQuoteRequest = req) => {
  try {
    assertSwapMatchesRequest(r, q)
  } catch (e) {
    expect(e).toBeInstanceOf(AggregatorError)
    expect((e as AggregatorError).code).toBe('CALLDATA_MISMATCH')
    return true
  }
  return false
}

describe('swap calldata is checked against what the user asked for', () => {
  test('the real KyberSwap calldata passes', () => {
    expect(() => assertSwapMatchesRequest(req, quote())).not.toThrow()
  })

  test('output paid to another address is refused', () => {
    expect(refused(tampered((d) => (d.dstReceiver = '0x000000000000000000000000000000000000dEaD')))).toBe(true)
  })

  test('a minimum return far below the accepted slippage is refused', () => {
    expect(refused(tampered((d) => (d.minReturnAmount = 1n)))).toBe(true)
    expect(refused(tampered((d) => (d.minReturnAmount = 5_000_000n)))).toBe(true)
  })

  test('different tokens or a different amount are refused', () => {
    expect(refused(tampered((d) => (d.dstToken = USDC)))).toBe(true)
    expect(refused(tampered((d) => (d.srcToken = EURC)))).toBe(true)
    expect(refused(tampered((d) => (d.amount = 99_000_000n)))).toBe(true)
  })

  test('the request itself must match: another taker, token or amount makes the real calldata wrong', () => {
    expect(refused(quote(), { ...req, taker: '0x0000000000000000000000000000000000000001' })).toBe(true)
    expect(refused(quote(), { ...req, sellAmount: 5_000_000n })).toBe(true)
    expect(refused(quote(), { ...req, buyToken: USDC })).toBe(true)
  })

  test('unrecognised calldata to the router is refused, not waved through', () => {
    const q = quote()
    expect(refused({ ...q, transaction: { ...q.transaction!, data: '0xdeadbeef' as Hex } })).toBe(true)
    expect(refused({ ...q, transaction: { ...q.transaction!, data: '0x' as Hex } })).toBe(true)
  })

  test('a fee taken from the sell amount is allowed when the parts add up', () => {
    expect(() => assertSwapMatchesRequest(req, tampered((d) => {
      d.amount = 9_970_000n
      d.feeReceivers = ['0x000000000000000000000000000000000000dEaD']
      d.feeAmounts = [30_000n]
    }))).not.toThrow()
  })

  const settlerAbi = parseAbi(['function execute((address recipient, address buyToken, uint256 minAmountOut) slippage, bytes[] actions, bytes32 zidAndAffiliate) payable returns (bool)'])
  /** The Settler call inside exec(): who receives, what, and at least how much. */
  const settle = (over: { recipient?: Address; buyToken?: Address; minAmountOut?: bigint } = {}): Hex =>
    encodeFunctionData({
      abi: settlerAbi,
      functionName: 'execute',
      args: [{ recipient: over.recipient ?? TAKER, buyToken: over.buyToken ?? EURC, minAmountOut: over.minAmountOut ?? quote().buyAmount }, [], `0x${'00'.repeat(32)}`],
    })

  test('0x exec: the token and amount that move are checked', () => {
    const zeroExAbi = parseAbi(['function exec(address operator, address token, uint256 amount, address target, bytes data) payable returns (bytes)'])
    const holder = '0x0000000000001fF3684f28c67538d4D072C22734' as Address
    const build = (token: Address, amount: bigint): SwapQuote => ({
      ...quote(),
      transaction: { to: holder, value: 0n, gas: null, data: encodeFunctionData({ abi: zeroExAbi, functionName: 'exec', args: [holder, token, amount, holder, settle()] }) },
    })
    expect(() => assertSwapMatchesRequest(req, build(USDC, 10_000_000n))).not.toThrow()
    expect(refused(build(EURC, 10_000_000n))).toBe(true)
    expect(refused(build(USDC, 20_000_000n))).toBe(true)
  })

  describe('0x exec: the Settler call inside is checked too', () => {
    const holder = '0x0000000000001fF3684f28c67538d4D072C22734' as Address
    const settler = '0x40eC7d1D7B35b54F8C20c4F00feA0f540cfd5A5A' as Address
    const zeroExAbi = parseAbi(['function exec(address operator, address token, uint256 amount, address target, bytes data) payable returns (bytes)'])
    const withCall = (data: Hex): SwapQuote => ({
      ...quote(),
      transaction: { to: holder, value: 0n, gas: null, data: encodeFunctionData({ abi: zeroExAbi, functionName: 'exec', args: [settler, USDC, 10_000_000n, settler, data] }) },
    })

    test('a swap that pays the taker at least what was quoted passes', () => {
      expect(() => assertSwapMatchesRequest(req, withCall(settle()))).not.toThrow()
    })

    test('output paid to another address is refused', () => {
      expect(refused(withCall(settle({ recipient: '0x000000000000000000000000000000000000dEaD' })))).toBe(true)
    })

    test('another token or a minimum far below the quote is refused', () => {
      expect(refused(withCall(settle({ buyToken: USDC })))).toBe(true)
      expect(refused(withCall(settle({ minAmountOut: 0n })))).toBe(true)
      expect(refused(withCall(settle({ minAmountOut: quote().buyAmount / 2n })))).toBe(true)
    })

    test('a call that is not a Settler swap is refused', () => {
      expect(refused(withCall('0x'))).toBe(true)
      expect(refused(withCall('0xdeadbeef'))).toBe(true)
    })

    test('USDC bought in its native 18-decimal form is compared at that scale', () => {
      const native = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as Address
      const buyUsdc = { ...req, sellToken: EURC, buyToken: USDC }
      const quoted = quote().buyAmount
      const q = (min: bigint): SwapQuote => ({
        ...quote(),
        transaction: { to: holder, value: 0n, gas: null, data: encodeFunctionData({ abi: zeroExAbi, functionName: 'exec', args: [settler, EURC, 10_000_000n, settler, settle({ buyToken: native, minAmountOut: min })] }) },
      })
      expect(() => assertSwapMatchesRequest(buyUsdc, q(quoted * 10n ** 12n))).not.toThrow()
      // The same number read as 6 decimals would be a millionth of a millionth of the price.
      expect(refused(q(quoted), buyUsdc)).toBe(true)
      // Only USDC has a native face.
      expect(refused(withCall(settle({ buyToken: native, minAmountOut: quoted * 10n ** 12n })))).toBe(true)
    })

    test('the calldata of a real swap on Arc mainnet is read correctly', () => {
      const [, token, amount, , inner] = decodeFunctionData({ abi: zeroExAbi, data: zeroExFixture.data as Hex }).args
      const [slippage] = decodeFunctionData({ abi: settlerAbi, data: inner }).args
      const real: SwapQuoteRequest = { chainId: 5042, sellToken: token, buyToken: slippage.buyToken, sellAmount: amount, taker: zeroExFixture.from as Address, slippageBps: 50 }
      const q: SwapQuote = { ...quote(), buyAmount: slippage.minAmountOut, transaction: { to: zeroExFixture.to as Address, value: 0n, gas: null, data: zeroExFixture.data as Hex } }
      expect(slippage.buyToken.toLowerCase()).toBe(USDC.toLowerCase())
      expect(() => assertSwapMatchesRequest(real, q)).not.toThrow()
      expect(refused(q, { ...real, taker: TAKER })).toBe(true)
    })
  })

  describe('0x exec: only a Settler that 0x lists may move the funds', () => {
    const zeroExAbi = parseAbi(['function exec(address operator, address token, uint256 amount, address target, bytes data) payable returns (bytes)'])
    const holder = '0x0000000000001fF3684f28c67538d4D072C22734' as Address
    const settler = '0x40eC7d1D7B35b54F8C20c4F00feA0f540cfd5A5A' as Address
    const previous = '0x786Ab803077ddc7Ad256BCD108E4Ad712Bf1e4d3' as Address
    const thief = '0x000000000000000000000000000000000000bEEF' as Address
    const exec = (operator: Address, target: Address): SwapQuote => ({
      ...quote(),
      transaction: { to: holder, value: 0n, gas: null, data: encodeFunctionData({ abi: zeroExAbi, functionName: 'exec', args: [operator, USDC, 10_000_000n, target, settle()] }) },
    })
    const listed = async () => [settler, previous]

    test('the current and the previous Settler pass', async () => {
      await expect(assertZeroExSettler(exec(settler, settler), listed)).resolves.toBeUndefined()
      await expect(assertZeroExSettler(exec(previous, previous), listed)).resolves.toBeUndefined()
    })

    test('an unlisted operator or target is refused, even with the right token and amount', async () => {
      for (const q of [exec(thief, settler), exec(settler, thief), exec(thief, thief)]) {
        expect(() => assertSwapMatchesRequest(req, q)).not.toThrow()
        await expect(assertZeroExSettler(q, listed)).rejects.toThrow('does not list')
      }
    })

    test('when the registry cannot be read the swap is refused', async () => {
      await expect(assertZeroExSettler(exec(settler, settler), async () => { throw new Error('rpc down') })).rejects.toThrow('could not be read')
    })

    test('other targets and price quotes do not read the registry', async () => {
      const never = async (): Promise<Address[]> => { throw new Error('should not be read') }
      await expect(assertZeroExSettler(quote(), never)).resolves.toBeUndefined()
      await expect(assertZeroExSettler({ ...quote(), transaction: undefined }, never)).resolves.toBeUndefined()
    })
  })

  test('a quote without a transaction (a price) and a testnet router call are not touched', () => {
    const q = quote()
    expect(() => assertSwapMatchesRequest(req, { ...q, transaction: undefined })).not.toThrow()
    const testRouter = '0x6812943fc8cf6acf9a098cbabb2277112d77a93f' as Address
    expect(() => assertSwapMatchesRequest(req, { ...q, transaction: { ...q.transaction!, to: testRouter, data: '0x1234' as Hex } })).not.toThrow()
  })
})

describe('the firm quote may not be worse than the one the user confirmed', () => {
  const shown = { buyAmount: 1_000_000n, minBuyAmount: 995_000n }

  test('the same, a better or a slightly moved quote goes through', () => {
    expect(() => assertNotWorseThanShown(shown, shown)).not.toThrow()
    expect(() => assertNotWorseThanShown(shown, { buyAmount: 1_100_000n, minBuyAmount: 1_090_000n })).not.toThrow()
    expect(() => assertNotWorseThanShown(shown, { buyAmount: 995_000n, minBuyAmount: 990_025n })).not.toThrow()
  })

  test('a lower expected amount or a lower minimum is refused', () => {
    expect(() => assertNotWorseThanShown(shown, { buyAmount: 994_999n, minBuyAmount: 995_000n })).toThrow('price moved')
    expect(() => assertNotWorseThanShown(shown, { buyAmount: 1_000_000n, minBuyAmount: 900_000n })).toThrow('price moved')
  })
})
