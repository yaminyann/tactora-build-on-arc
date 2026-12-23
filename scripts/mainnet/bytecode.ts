/**
 * Compares compiled and deployed runtime code. Pure: no network, no keys.
 */
import { keccak256, type Hex } from 'viem'

export type ImmutableRefs = Record<string, { start: number; length: number }[]>

/**
 * Runtime code with its immutable values blanked and the compiler's trailing metadata removed. The metadata changes with comments and even
 * line endings, and immutables differ per deployment; neither changes what the contract does.
 */
export function comparableCode(code: Hex, immutables: ImmutableRefs = {}): Hex {
  const bytes = Buffer.from(code.slice(2), 'hex')
  for (const refs of Object.values(immutables)) for (const { start, length } of refs) bytes.fill(0, start, start + length)
  // The last two bytes are the metadata's length, not counting themselves.
  const tail = bytes.length >= 2 ? bytes.readUInt16BE(bytes.length - 2) + 2 : 0
  return `0x${bytes.subarray(0, tail <= bytes.length ? bytes.length - tail : bytes.length).toString('hex')}`
}

export const codeFingerprint = (code: Hex, immutables?: ImmutableRefs): Hex => keccak256(comparableCode(code, immutables))
