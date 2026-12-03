/**
 * The two networks the backend serves at the same time, and every setting that belongs to one of them.
 *
 * Testnet and mainnet never share a keeper key, a worker, a lock, a heartbeat or a claim, so changing or breaking one
 * cannot touch the other. A new mainnet contract is a change to the mainnet values only.
 *
 *   VITE_ORDERS_ADDRESS_ARC_TESTNET / _ARC_MAINNET       the order contract on each network (mainnet also reads _ARC)
 *   VITE_ORDERS_DEPLOY_TX_ARC_TESTNET / _ARC_MAINNET     its deployment transaction (where the indexer starts)
 *   KEEPER_PRIVATE_KEY_ARC_TESTNET / KEEPER_PRIVATE_KEY_ARC   one keeper wallet per network (KEEPER_PRIVATE_KEY is the
 *                                                        fallback for a single-network setup)
 *   KEEPER_WS_URL_ARC_TESTNET / KEEPER_WS_URL_ARC        WebSocket RPC per network (KEEPER_WS_URL is the fallback)
 */
import type { Address, Hex } from 'viem'

export type NetKey = 'arc-testnet' | 'arc'

export const NET_KEYS: readonly NetKey[] = ['arc-testnet', 'arc']

export interface NetInfo {
  key: NetKey
  chainId: number
  label: string
  /** Suffix of the per-network environment variables. */
  suffix: 'ARC_TESTNET' | 'ARC'
  /** The name the shared RPC helpers use. */
  compass: 'Arc_Testnet' | 'Arc'
}

export const NETS: Record<NetKey, NetInfo> = {
  'arc-testnet': { key: 'arc-testnet', chainId: 5042002, label: 'Arc Testnet', suffix: 'ARC_TESTNET', compass: 'Arc_Testnet' },
  arc: { key: 'arc', chainId: 5042, label: 'Arc Mainnet', suffix: 'ARC', compass: 'Arc' },
}

export function parseNetKey(raw: string | undefined | null, fallback: NetKey = 'arc-testnet'): NetKey {
  return raw === 'arc' || raw === 'arc-testnet' ? raw : fallback
}

export function netByChainId(chainId: number): NetInfo | null {
  return NET_KEYS.map((k) => NETS[k]).find((n) => n.chainId === chainId) ?? null
}

type Env = Record<string, string | undefined>

const hex = (v: string | undefined) => (v && /^0x[0-9a-fA-F]+$/.test(v.trim()) ? v.trim() : undefined)

/**
 * The environment names a per-network setting may use. Mainnet is documented, passed by docker-compose and read by the web app as
 * `..._ARC_MAINNET`; the shorter `..._ARC` is what the keeper variables use. Both are accepted (the documented one wins), so a
 * mainnet contract set the documented way is never silently ignored by the keeper and the indexer.
 */
export function envNamesFor(base: string, net: NetKey): string[] {
  return net === 'arc' ? [`${base}_ARC_MAINNET`, `${base}_ARC`] : [`${base}_ARC_TESTNET`]
}

function firstSet(env: Env, names: string[]): string | undefined {
  for (const n of names) if (env[n]) return env[n]
  return undefined
}

export function ordersAddressFor(net: NetKey, env: Env = process.env): Address | undefined {
  const v = hex(firstSet(env, envNamesFor('VITE_ORDERS_ADDRESS', net)))
  return v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as Address) : undefined
}

export function deployTxFor(net: NetKey, env: Env = process.env): Hex | undefined {
  const v = hex(firstSet(env, envNamesFor('VITE_ORDERS_DEPLOY_TX', net)))
  return v && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as Hex) : undefined
}

/** The keeper key for one network: its own variable first, the shared one only as a fallback. */
export function keeperKeyEnvFor(net: NetKey, env: Env = process.env): { name: string; value: string | undefined } {
  const own = `KEEPER_PRIVATE_KEY_${NETS[net].suffix}`
  if (env[own]) return { name: own, value: env[own] }
  return { name: 'KEEPER_PRIVATE_KEY', value: env.KEEPER_PRIVATE_KEY }
}

/**
 * The WebSocket a keeper listens on for new events. The shared KEEPER_WS_URL is only a fallback and is ignored when its
 * name says it belongs to the other network (a mainnet address under the testnet keeper would wake it for the wrong chain).
 */
export function wsUrlFor(net: NetKey, env: Env = process.env): string | undefined {
  const own = env[`KEEPER_WS_URL_${NETS[net].suffix}`]
  if (own) return own
  const shared = env.KEEPER_WS_URL
  if (!shared) return undefined
  const otherMarker = net === 'arc' ? 'testnet' : 'mainnet'
  return shared.toLowerCase().includes(otherMarker) ? undefined : shared
}

/** The scoped name a worker uses for its Redis lock, heartbeat, commands and pause flag. */
export const scoped = (kind: 'keeper' | 'indexer', net: NetKey) => `${kind}@${net}` as const
export type ScopedComponent = ReturnType<typeof scoped>
