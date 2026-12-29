/**
 * KyberSwap limit orders on Arc, for coins the order contract has no price feed for.
 *
 * The trader's coins stay in their wallet (nothing is escrowed): they approve KyberSwap's limit order contract for the amount and
 * sign an order. It fills when someone takes it at its price (KyberSwap's own swaps use these orders as a source), and the trader
 * then receives exactly the amount the order asks. KyberSwap's fee comes out of what the taker gets.
 *
 * Nothing KyberSwap returns is signed as it comes. The order is rebuilt here from what the trader typed and from the chain, KyberSwap's
 * answer has to match it field by field, and only its salt and fee setting are taken over, the fee capped. The browser calls
 * KyberSwap directly (it allows any site), so the orders never pass through our server.
 */
import { concat, encodeAbiParameters, encodeFunctionData, isAddress, parseAbi, toFunctionSelector, type Address, type Hex } from 'viem'
import { safeText } from '@/lib/safeText'
import { averagePrice18, WAD } from './math'

export const KYBER_LIMIT_ORDER: Address = '0xcab2FA2eeab7065B45CBcF6E3936dDE2506b4f6C'
export const KYBER_LIMIT_API = 'https://limit-order.kyberswap.com'
/** The only chain the address above is on. */
export const KYBER_CHAIN_ID = 5042
/** KyberSwap charges 0.1% today (100 of 100,000). A setting above 1% is refused rather than signed. */
export const MAX_FEE_RATE = 1_000n

const ZERO: Address = '0x0000000000000000000000000000000000000000'

export const limitOrderAbi = parseAbi(['function nonce(address maker) view returns (uint256)', 'function increaseNonce()'])
const predicateAbi = parseAbi([
  'function and(address[] targets, bytes[] data) view returns (bool)',
  'function nonceEquals(address makerAddress, uint256 makerNonce) view returns (bool)',
  'function timestampBelow(uint256 time) view returns (bool)',
])

export const ORDER_DOMAIN = { name: 'Kyber DSLO Protocol', version: '1', chainId: KYBER_CHAIN_ID, verifyingContract: KYBER_LIMIT_ORDER } as const
export const ORDER_TYPES = {
  Order: [
    { name: 'salt', type: 'uint256' },
    { name: 'makerAsset', type: 'address' },
    { name: 'takerAsset', type: 'address' },
    { name: 'maker', type: 'address' },
    { name: 'receiver', type: 'address' },
    { name: 'allowedSender', type: 'address' },
    { name: 'makingAmount', type: 'uint256' },
    { name: 'takingAmount', type: 'uint256' },
    { name: 'feeConfig', type: 'uint256' },
    { name: 'makerAssetData', type: 'bytes' },
    { name: 'takerAssetData', type: 'bytes' },
    { name: 'getMakerAmount', type: 'bytes' },
    { name: 'getTakerAmount', type: 'bytes' },
    { name: 'predicate', type: 'bytes' },
    { name: 'interaction', type: 'bytes' },
  ],
} as const

/** KyberSwap's cancel message is read by its server only, so its domain names no contract. */
export const CANCEL_DOMAIN = { name: 'Kyber Limit Order Protocol', version: '1', chainId: KYBER_CHAIN_ID } as const
export const CANCEL_TYPES = {
  CancelOrder: [
    { name: 'chainId', type: 'string' },
    { name: 'maker', type: 'address' },
    { name: 'orderIds', type: 'uint64[]' },
  ],
} as const

export class KyberLimitError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message)
  }
}

/** What the trader asked for. */
export interface LimitIntent {
  maker: Address
  makerAsset: Address
  takerAsset: Address
  makingAmount: bigint
  takingAmount: bigint
  /** Unix seconds. */
  expiredAt: number
}

export interface LimitOrderMessage {
  salt: bigint
  makerAsset: Address
  takerAsset: Address
  maker: Address
  receiver: Address
  allowedSender: Address
  makingAmount: bigint
  takingAmount: bigint
  feeConfig: bigint
  makerAssetData: Hex
  takerAssetData: Hex
  getMakerAmount: Hex
  getTakerAmount: Hex
  predicate: Hex
  interaction: Hex
}

const GET_MAKER_AMOUNT = toFunctionSelector('function getMakerAmount(uint256,uint256,uint256)')
const GET_TAKER_AMOUNT = toFunctionSelector('function getTakerAmount(uint256,uint256,uint256)')
/** The contract's own amount getters with the order's two amounts filled in; the third is appended when it fills. */
const getterData = (selector: Hex, making: bigint, taking: bigint): Hex => concat([selector, encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [making, taking])])

/** Fillable only while the maker's nonce is unchanged ("cancel all" raises it) and before the expiry. */
export function predicateFor(maker: Address, nonce: bigint, expiredAt: number): Hex {
  return encodeFunctionData({
    abi: predicateAbi,
    functionName: 'and',
    args: [
      [KYBER_LIMIT_ORDER, KYBER_LIMIT_ORDER],
      [encodeFunctionData({ abi: predicateAbi, functionName: 'nonceEquals', args: [maker, nonce] }), encodeFunctionData({ abi: predicateAbi, functionName: 'timestampBelow', args: [BigInt(expiredAt)] })],
    ],
  })
}

/** The order as it has to be signed, apart from the salt and fee setting KyberSwap picks. */
export function expectedOrder(i: LimitIntent, nonce: bigint): Omit<LimitOrderMessage, 'salt' | 'feeConfig'> {
  return {
    makerAsset: i.makerAsset,
    takerAsset: i.takerAsset,
    maker: i.maker,
    receiver: i.maker,
    allowedSender: ZERO,
    makingAmount: i.makingAmount,
    takingAmount: i.takingAmount,
    makerAssetData: '0x',
    takerAssetData: '0x',
    getMakerAmount: getterData(GET_MAKER_AMOUNT, i.makingAmount, i.takingAmount),
    getTakerAmount: getterData(GET_TAKER_AMOUNT, i.makingAmount, i.takingAmount),
    predicate: predicateFor(i.maker, nonce, i.expiredAt),
    interaction: '0x',
  }
}

/** The fee setting packed into an order: whether the taker pays it on top, its rate out of 100,000 and who receives it. */
export function feeOf(config: bigint): { fromTaker: boolean; rate: bigint; recipient: Address } | null {
  const flag = config >> 192n
  if (config < 0n || flag > 1n) return null
  return { fromTaker: flag === 1n, rate: (config >> 160n) & 0xffffffffn, recipient: `0x${(config & ((1n << 160n) - 1n)).toString(16).padStart(40, '0')}` }
}

const uint = (v: unknown): bigint | null => (typeof v === 'string' && /^\d{1,78}$/.test(v) && BigInt(v) < 1n << 256n ? BigInt(v) : null)
const sameAddress = (a: unknown, b: Address) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
const sameBytes = (a: unknown, b: Hex) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase()

interface TypedAnswer {
  domain?: Record<string, unknown>
  primaryType?: unknown
  message?: Record<string, unknown>
}

/** Checks KyberSwap's message against what the trader asked for and returns the message to sign. Throws, saying what differs. */
export function checkOrderMessage(data: unknown, intent: LimitIntent, nonce: bigint): LimitOrderMessage {
  const bad = (what: string) => new KyberLimitError(`KyberSwap's order does not match yours (${what}). Nothing was signed.`)
  const d = (data ?? {}) as TypedAnswer
  const domain = d.domain
  if (!domain || domain.name !== ORDER_DOMAIN.name || domain.version !== '1' || Number(domain.chainId) !== KYBER_CHAIN_ID || !sameAddress(domain.verifyingContract, KYBER_LIMIT_ORDER)) throw bad('domain')
  const m = d.message
  if (d.primaryType !== 'Order' || !m) throw bad('type')
  const want = expectedOrder(intent, nonce)
  for (const key of ['makerAsset', 'takerAsset', 'maker', 'receiver', 'allowedSender'] as const) if (!sameAddress(m[key], want[key])) throw bad(key)
  for (const key of ['makingAmount', 'takingAmount'] as const) if (uint(m[key]) !== want[key]) throw bad(key)
  for (const key of ['makerAssetData', 'takerAssetData', 'getMakerAmount', 'getTakerAmount', 'predicate', 'interaction'] as const) if (!sameBytes(m[key], want[key])) throw bad(key)
  const salt = uint(m.salt)
  if (salt === null) throw bad('salt')
  const feeConfig = uint(m.feeConfig)
  const fee = feeConfig === null ? null : feeOf(feeConfig)
  if (feeConfig === null || !fee) throw bad('fee')
  if (fee.rate > MAX_FEE_RATE) throw new KyberLimitError(`KyberSwap asks a ${Number(fee.rate) / 1000}% fee, more than expected. Nothing was signed.`)
  return { salt, ...want, feeConfig }
}

/** The same check for KyberSwap's message that cancels one order. */
export function checkCancelMessage(data: unknown, maker: Address, orderId: number): { chainId: string; maker: Address; orderIds: bigint[] } {
  const bad = () => new KyberLimitError("KyberSwap's cancel message does not match this order. Nothing was signed.")
  const d = (data ?? {}) as TypedAnswer
  const domain = d.domain
  if (!domain || domain.name !== CANCEL_DOMAIN.name || domain.version !== '1' || Number(domain.chainId) !== KYBER_CHAIN_ID || domain.verifyingContract !== undefined) throw bad()
  const m = d.message
  const ids = m?.orderIds
  if (d.primaryType !== 'CancelOrder' || !m || m.chainId !== String(KYBER_CHAIN_ID) || !sameAddress(m.maker, maker) || !Array.isArray(ids) || ids.length !== 1 || Number(ids[0]) !== orderId) throw bad()
  return { chainId: String(KYBER_CHAIN_ID), maker, orderIds: [BigInt(orderId)] }
}

/** What an order asks for at `price18` (USDC per coin), rounded up: the price it gets is never worse than the one typed. */
export function takingFor(buy: boolean, making: bigint, price18: bigint, baseDecimals: number, quoteDecimals: number): bigint {
  if (price18 <= 0n || making <= 0n) return 0n
  const num = buy ? making * WAD * 10n ** BigInt(baseDecimals) : making * price18 * 10n ** BigInt(quoteDecimals)
  const den = buy ? price18 * 10n ** BigInt(quoteDecimals) : WAD * 10n ** BigInt(baseDecimals)
  return (num + den - 1n) / den
}

/** The price an order asks, in USDC per coin. */
export function orderPrice18(buy: boolean, making: bigint, taking: bigint, baseDecimals: number, quoteDecimals: number): bigint {
  return buy ? averagePrice18(making, taking, baseDecimals, quoteDecimals) : averagePrice18(taking, making, baseDecimals, quoteDecimals)
}

/**
 * How far past the market a price is, as a fraction. Above zero the order would fill at once, and as it fills only at its own price,
 * the trader would get less than a market swap gives.
 */
export function pastMarket(buy: boolean, price18: bigint, market18: bigint): number {
  if (market18 <= 0n) return 0
  const diff = buy ? price18 - market18 : market18 - price18
  return Number((diff * 1_000_000n) / market18) / 1_000_000
}

/**
 * The allowance to give: this order and the open ones that sell the same coin, but never more than the wallet holds (or this order,
 * if that is more).
 */
export function approvalFor(making: bigint, open: bigint, balance: bigint): bigint {
  const wanted = making + open
  const cap = balance > making ? balance : making
  return wanted < cap ? wanted : cap
}

export const expiryAt = (days: number, now = Date.now()) => Math.floor(now / 1000) + days * 86400

export type KyberStatus = 'open' | 'partially_filled' | 'cancelling' | 'filled' | 'cancelled' | 'expired'

export interface KyberOrder {
  id: number
  makerAsset: Address
  takerAsset: Address
  makingAmount: bigint
  takingAmount: bigint
  filledMakingAmount: bigint
  filledTakingAmount: bigint
  status: KyberStatus
  createdAt: number
  expiredAt: number
  /** The maker's nonce the order was signed with. Once the contract's is higher, the order can never fill. */
  nonce: bigint
  /** While a filler holds KyberSwap's signature, a cancel takes effect only after this time. 0 when none was issued. */
  operatorSignatureExpiredAt: number
  makerSymbol: string
  takerSymbol: string
  makerDecimals: number
  takerDecimals: number
  txHashes: Hex[]
}

const STATUSES: KyberStatus[] = ['open', 'partially_filled', 'cancelling', 'filled', 'cancelled', 'expired']
const int = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)

/** One order from KyberSwap's list, or null when it is not one of this contract's or cannot be read. */
export function parseOrder(raw: unknown): KyberOrder | null {
  const o = (raw ?? {}) as Record<string, unknown>
  if (!sameAddress(o.contractAddress, KYBER_LIMIT_ORDER)) return null
  const making = uint(o.makingAmount)
  const taking = uint(o.takingAmount)
  const status = STATUSES.find((s) => s === o.status)
  const address = (v: unknown): Address | null => (typeof v === 'string' && isAddress(v, { strict: false }) ? v : null)
  const makerAsset = address(o.makerAsset)
  const takerAsset = address(o.takerAsset)
  if (typeof o.id !== 'number' || !Number.isSafeInteger(o.id) || !making || !taking || !status || !makerAsset || !takerAsset) return null
  const txs = Array.isArray(o.transactions) ? (o.transactions as { txHash?: unknown }[]) : []
  return {
    id: o.id,
    makerAsset,
    takerAsset,
    makingAmount: making,
    takingAmount: taking,
    filledMakingAmount: uint(o.filledMakingAmount) ?? 0n,
    filledTakingAmount: uint(o.filledTakingAmount) ?? 0n,
    status,
    createdAt: int(o.createdAt),
    expiredAt: int(o.expiredAt),
    nonce: BigInt(int(o.nonce)),
    operatorSignatureExpiredAt: int(o.operatorSignatureExpiredAt),
    makerSymbol: typeof o.makerAssetSymbol === 'string' ? o.makerAssetSymbol.slice(0, 16) : '',
    takerSymbol: typeof o.takerAssetSymbol === 'string' ? o.takerAssetSymbol.slice(0, 16) : '',
    makerDecimals: int(o.makerAssetDecimals),
    takerDecimals: int(o.takerAssetDecimals),
    txHashes: txs.map((t) => t.txHash).filter((h): h is Hex => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h)),
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

async function call(fetchFn: Fetch, path: string, body?: unknown): Promise<unknown> {
  let res: Response
  try {
    res = await fetchFn(`${KYBER_LIMIT_API}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new KyberLimitError('KyberSwap did not answer. Try again.', true)
  }
  if (res.status === 429) throw new KyberLimitError('KyberSwap is busy. Wait a few seconds and try again.', true)
  const json = (await res.json().catch(() => null)) as { code?: unknown; message?: unknown; data?: unknown } | null
  if (!res.ok || !json || json.code !== 0) throw new KyberLimitError(json && typeof json.message === 'string' ? `KyberSwap: ${safeText(json.message, 160)}` : 'KyberSwap could not do this right now.', res.status >= 500)
  return json.data
}

/** KyberSwap's limit order API, as much of it as the app uses. */
export function kyberLimitApi(fetchFn: Fetch = (url, init) => fetch(url, init)) {
  const chainId = String(KYBER_CHAIN_ID)
  const orderBody = (i: LimitIntent) => ({ chainId, makerAsset: i.makerAsset, takerAsset: i.takerAsset, maker: i.maker, makingAmount: i.makingAmount.toString(), takingAmount: i.takingAmount.toString(), expiredAt: i.expiredAt })
  return {
    signMessage: (i: LimitIntent) => call(fetchFn, '/write/api/v1/orders/sign-message', orderBody(i)),
    async createOrder(i: LimitIntent, salt: bigint, signature: Hex): Promise<number> {
      // The API reference names the number `id`, KyberSwap's how-to names it `orderId`.
      const data = (await call(fetchFn, '/write/api/v1/orders', { ...orderBody(i), salt: salt.toString(), signature })) as { id?: unknown; orderId?: unknown } | null
      const id = data?.id ?? data?.orderId
      if (typeof id !== 'number') throw new KyberLimitError('KyberSwap did not confirm the order. Check your orders before trying again.')
      return id
    },
    /** `active` (open and partly filled), `cancelling`, or `closed` (filled, cancelled, expired). */
    async orders(maker: Address, status: 'active' | 'cancelling' | 'closed'): Promise<KyberOrder[]> {
      const q = new URLSearchParams({ chainId, maker, status, pageSize: '100' })
      const data = (await call(fetchFn, `/read-ks/api/v1/orders?${q}`)) as { orders?: unknown } | null
      const list = Array.isArray(data?.orders) ? data.orders : []
      return list.map(parseOrder).filter((o): o is KyberOrder => o !== null)
    },
    /** How much of `makerAsset` the open orders still have to sell. */
    async activeMakingAmount(maker: Address, makerAsset: Address): Promise<bigint> {
      const q = new URLSearchParams({ chainId, maker, makerAsset })
      const data = (await call(fetchFn, `/read-ks/api/v1/orders/active-making-amount?${q}`)) as { activeMakingAmount?: unknown } | null
      const amount = uint(data?.activeMakingAmount)
      if (amount === null) throw new KyberLimitError('KyberSwap did not say what your open orders need. Try again.', true)
      return amount
    },
    cancelSign: (maker: Address, orderId: number) => call(fetchFn, '/write/api/v1/orders/cancel-sign', { chainId, maker, orderIds: [orderId] }),
    /** Returns until when a fill already signed for could still go through (0: cancelled at once). */
    async cancel(maker: Address, orderId: number, signature: Hex): Promise<number> {
      const data = (await call(fetchFn, '/write/api/v1/orders/cancel', { chainId, maker, orderIds: [orderId], signature })) as { orders?: { id?: unknown; operatorSignatureExpiredAt?: unknown }[] } | null
      return int(data?.orders?.find((o) => o.id === orderId)?.operatorSignatureExpiredAt)
    },
  }
}

export type KyberLimitApi = ReturnType<typeof kyberLimitApi>

/**
 * Has KyberSwap build the order, checks it, has the wallet sign it and posts it. Returns KyberSwap's order number.
 * `approve` runs only once KyberSwap has an order to sign, so a refusal costs no approval; false stops there (returns null).
 */
export async function submitLimitOrder(
  intent: LimitIntent,
  { api, nonce, approve, sign }: { api: KyberLimitApi; nonce: bigint; approve?: () => Promise<boolean>; sign: (order: LimitOrderMessage) => Promise<Hex> },
): Promise<number | null> {
  const order = checkOrderMessage(await api.signMessage(intent), intent, nonce)
  if (approve && !(await approve())) return null
  const signature = await sign(order)
  return api.createOrder(intent, order.salt, signature)
}

/** Signed cancel: free, and final once any fill KyberSwap already signed for has run out. */
export async function cancelLimitOrder(maker: Address, orderId: number, { api, sign }: { api: KyberLimitApi; sign: (message: { chainId: string; maker: Address; orderIds: bigint[] }) => Promise<Hex> }): Promise<number> {
  const message = checkCancelMessage(await api.cancelSign(maker, orderId), maker, orderId)
  return api.cancel(maker, orderId, await sign(message))
}
