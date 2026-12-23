/**
 * Market swaps never touch the order contract, so nothing onchain labels them as this app's swaps.
 * The browser reports a transaction hash after it confirms; this module re-derives everything from the
 * chain itself, so a forged or wrong report can only fail verification, never write false data:
 *   - the transaction must have succeeded and been sent to a known swap contract;
 *   - the sold and bought amounts come from the sender's ERC-20 Transfer logs.
 *
 * A passkey wallet is a smart account (ERC-4337), so its swap is a user operation: a bundler sends `handleOps` to the EntryPoint and
 * the swap contract is only named inside the operation. The same rules then apply per operation, with the smart account as the
 * sender and only the logs of that operation's execution counted.
 */
import { decodeEventLog, decodeFunctionData, erc20Abi, parseAbi, type Address, type Hex } from 'viem'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import type { Db } from './db'

export interface ReceiptLike {
  status: 'success' | 'reverted'
  blockNumber: bigint
  from: Address
  to: Address | null
  logs: readonly { address: Address; topics: readonly Hex[]; data: Hex }[]
}

export interface TxReader {
  getTransactionReceipt(hash: Hex): Promise<ReceiptLike | null>
  getBlockTime(blockNumber: bigint): Promise<number>
  /** The calldata of a mined transaction. Only read for a transaction sent to the EntryPoint. */
  getTransactionInput(hash: Hex): Promise<Hex | null>
}

/**
 * Arc emits an ERC-20 style Transfer for the native gas fee from this pseudo-address (18-decimal value).
 * Observed on Arc Testnet; it is not a token the user swapped, so it is ignored.
 */
export const NATIVE_GAS_PSEUDO_TOKEN = '0xfffffffffffffffffffffffffffffffffffffffe'

export interface RecordedSwap {
  owner: string
  target: string
  sellToken: string
  sellAmount: bigint
  buyToken: string
  buyAmount: bigint
  blockNumber: bigint
}

export type SwapVerdict =
  | { ok: true; swap: RecordedSwap }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_A_SWAP_TARGET' | 'REVERTED' | 'UNRECOGNIZED_SWAP'; message: string }

type SwapFailure = Extract<SwapVerdict, { ok: false }>
type SwapLegs = Pick<RecordedSwap, 'sellToken' | 'sellAmount' | 'buyToken' | 'buyAmount'>

const NOT_A_TARGET: SwapFailure = { ok: false, code: 'NOT_A_SWAP_TARGET', message: 'The transaction was not sent to a known swap contract.' }
const UNRECOGNIZED: SwapFailure = { ok: false, code: 'UNRECOGNIZED_SWAP', message: 'Could not identify exactly one token sold and one token bought.' }

/** What `sender` sold and bought according to these Transfer logs, or null unless exactly one token left and a different one arrived. */
function swapLegs(logs: ReceiptLike['logs'], sender: string): SwapLegs | null {
  const out = new Map<string, bigint>()
  const inn = new Map<string, bigint>()
  for (const log of logs) {
    let decoded
    try {
      decoded = decodeEventLog({ abi: erc20Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
    } catch {
      continue
    }
    if (decoded.eventName !== 'Transfer') continue
    const { from, to, value } = decoded.args
    const token = log.address.toLowerCase()
    if (token === NATIVE_GAS_PSEUDO_TOKEN) continue
    if (from.toLowerCase() === sender) out.set(token, (out.get(token) ?? 0n) + value)
    if (to.toLowerCase() === sender) inn.set(token, (inn.get(token) ?? 0n) + value)
  }
  // A swap that returns part of the input shows the sold token on both sides: net them out.
  for (const [token, got] of [...inn]) {
    const gave = out.get(token)
    if (gave === undefined) continue
    if (gave > got) {
      out.set(token, gave - got)
      inn.delete(token)
    } else if (gave === got) {
      out.delete(token)
      inn.delete(token)
    } else {
      inn.set(token, got - gave)
      out.delete(token)
    }
  }
  if (out.size !== 1 || inn.size !== 1) return null
  const [sellToken, sellAmount] = [...out][0]!
  const [buyToken, buyAmount] = [...inn][0]!
  return { sellToken, sellAmount, buyToken, buyAmount }
}

/** Pure: derives the swap from a receipt. Exactly one token leaves the sender and one different token arrives. */
export function deriveSwap(receipt: ReceiptLike, allowedTargets: readonly string[]): SwapVerdict {
  if (!receipt.to || !allowedTargets.map((a) => a.toLowerCase()).includes(receipt.to.toLowerCase())) return NOT_A_TARGET
  if (receipt.status !== 'success') return { ok: false, code: 'REVERTED', message: 'The transaction reverted.' }
  const sender = receipt.from.toLowerCase()
  const legs = swapLegs(receipt.logs, sender)
  if (!legs) return UNRECOGNIZED
  return { ok: true, swap: { owner: sender, target: receipt.to.toLowerCase(), ...legs, blockNumber: receipt.blockNumber } }
}

export const isEntryPoint = (address: string | null | undefined): boolean => address?.toLowerCase() === entryPoint07Address.toLowerCase()

/** The calls a smart account makes for its owner: one, or a batch (ERC-6900 accounts such as Circle's). */
const accountAbi = parseAbi([
  'function execute(address target, uint256 value, bytes data)',
  'function executeBatch((address target, uint256 value, bytes data)[] calls)',
])

/**
 * The swap contract a user operation calls, or null when the operation is anything else. Every call in it must go to a swap
 * contract or be a token approval for one, so a batch cannot smuggle an unrelated transfer into the amounts.
 */
function userOpSwapTarget(callData: Hex, allowed: ReadonlySet<string>): string | null {
  let calls: readonly { target: Address; value: bigint; data: Hex }[]
  try {
    const d = decodeFunctionData({ abi: accountAbi, data: callData })
    calls = d.functionName === 'execute' ? [{ target: d.args[0], value: d.args[1], data: d.args[2] }] : d.args[0]
  } catch {
    return null
  }
  let target: string | null = null
  for (const c of calls) {
    if (allowed.has(c.target.toLowerCase())) {
      target = c.target.toLowerCase()
      continue
    }
    try {
      const a = decodeFunctionData({ abi: erc20Abi, data: c.data })
      if (a.functionName === 'approve' && c.value === 0n && allowed.has(a.args[0].toLowerCase())) continue
    } catch {
      /* not an ERC-20 call */
    }
    return null
  }
  return target
}

export type BundleVerdict = { ok: true; swaps: RecordedSwap[] } | SwapFailure

/**
 * Pure: the swaps inside one EntryPoint (v0.7) bundle. A bundle can carry operations of several wallets, so each one is judged on
 * the logs between the previous operation's end and its own UserOperationEvent. Validation-phase logs (before BeforeExecution,
 * such as an account paying for its own gas) are not part of any operation's execution.
 */
export function deriveUserOpSwaps(receipt: ReceiptLike, input: Hex, allowedTargets: readonly string[]): BundleVerdict {
  if (!isEntryPoint(receipt.to)) return NOT_A_TARGET
  if (receipt.status !== 'success') return { ok: false, code: 'REVERTED', message: 'The transaction reverted.' }
  let ops: readonly { sender: Address; nonce: bigint; callData: Hex }[]
  try {
    const d = decodeFunctionData({ abi: entryPoint07Abi, data: input })
    if (d.functionName !== 'handleOps') return NOT_A_TARGET
    ops = d.args[0]
  } catch {
    return NOT_A_TARGET
  }
  const allowed = new Set(allowedTargets.map((a) => a.toLowerCase()))
  const swaps: RecordedSwap[] = []
  let logs: ReceiptLike['logs'][number][] = []
  let executing = false
  let calledSwap = false
  let failedSwap = false
  for (const log of receipt.logs) {
    if (!isEntryPoint(log.address)) {
      logs.push(log)
      continue
    }
    let e
    try {
      e = decodeEventLog({ abi: entryPoint07Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
    } catch {
      continue
    }
    if (e.eventName === 'BeforeExecution') {
      executing = true
      logs = []
      continue
    }
    if (e.eventName !== 'UserOperationEvent') continue
    const { sender, nonce, success } = e.args
    const own = logs
    logs = []
    if (!executing) continue
    const op = ops.find((o) => o.sender.toLowerCase() === sender.toLowerCase() && o.nonce === nonce)
    const target = op ? userOpSwapTarget(op.callData, allowed) : null
    if (!target) continue
    if (!success) {
      failedSwap = true
      continue
    }
    calledSwap = true
    const owner = sender.toLowerCase()
    const legs = swapLegs(own, owner)
    if (!legs) continue
    // Two operations of one wallet in one bundle share a database row: the same pair adds up, a different pair keeps the first.
    const prev = swaps.find((s) => s.owner === owner)
    if (!prev) swaps.push({ owner, target, ...legs, blockNumber: receipt.blockNumber })
    else if (prev.sellToken === legs.sellToken && prev.buyToken === legs.buyToken) {
      prev.sellAmount += legs.sellAmount
      prev.buyAmount += legs.buyAmount
    }
  }
  if (swaps.length > 0) return { ok: true, swaps }
  if (calledSwap) return UNRECOGNIZED
  if (failedSwap) return { ok: false, code: 'REVERTED', message: 'The user operation reverted.' }
  return NOT_A_TARGET
}

/** Verifies a reported transaction and stores what it holds: one swap for a plain transaction, one per wallet for a bundle. */
export async function recordSwap(db: Db, reader: TxReader, args: { chainId: number; hash: Hex; allowedTargets: readonly string[] }): Promise<BundleVerdict> {
  const notFound: SwapFailure = { ok: false, code: 'NOT_FOUND', message: 'Transaction not found yet. Retry after it confirms.' }
  const receipt = await reader.getTransactionReceipt(args.hash)
  if (!receipt) return notFound
  let verdict: BundleVerdict
  if (isEntryPoint(receipt.to)) {
    const input = await reader.getTransactionInput(args.hash)
    if (!input) return notFound
    verdict = deriveUserOpSwaps(receipt, input, args.allowedTargets)
  } else {
    const v = deriveSwap(receipt, args.allowedTargets)
    verdict = v.ok ? { ok: true, swaps: [v.swap] } : v
  }
  if (!verdict.ok) return verdict
  const time = await reader.getBlockTime(receipt.blockNumber)
  for (const s of verdict.swaps) {
    await db`insert into swaps (chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time)
      values (${args.chainId}, ${args.hash.toLowerCase()}, ${s.owner}, ${s.target}, ${s.sellToken}, ${s.sellAmount.toString()}, ${s.buyToken}, ${s.buyAmount.toString()}, ${Number(s.blockNumber)}, ${time})
      on conflict (chain_id, tx_hash, owner) do nothing`
  }
  return verdict
}
