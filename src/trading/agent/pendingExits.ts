/**
 * Exits a bracket owes after its entry order fills. The contract cannot place a take-profit and stop-loss before the coins exist, so the
 * Agent remembers them here (in this browser only) and, once the entry order has filled, offers them as an OCO order for the trader to
 * confirm. Nothing here sends anything.
 */
import type { PendingExit } from './strategyPlans'

const KEY = 'tactora-pending-exits-v1'

const valid = (v: unknown): v is PendingExit => {
  if (typeof v !== 'object' || v === null) return false
  const e = v as Record<string, unknown>
  return typeof e.orderId === 'string' && /^\d{1,18}$/.test(e.orderId) && typeof e.token === 'string' && /^[A-Za-z0-9]{1,16}$/.test(e.token) && typeof e.tp === 'string' && /^\d+(\.\d+)?$/.test(e.tp) && typeof e.sl === 'string' && /^\d+(\.\d+)?$/.test(e.sl) && typeof e.createdAt === 'number'
}

export function loadExits(storage: Pick<Storage, 'getItem'> = localStorage): PendingExit[] {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter(valid).slice(0, 50) : []
  } catch {
    return []
  }
}

export function saveExits(list: PendingExit[], storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(KEY, JSON.stringify(list.slice(0, 50)))
  } catch {
    /* a blocked store only costs the reminder */
  }
}

export const rememberExit = (e: PendingExit): void => saveExits([e, ...loadExits().filter((x) => x.orderId !== e.orderId)])
export const forgetExit = (orderId: string): void => saveExits(loadExits().filter((x) => x.orderId !== orderId))

/** The command that places the exits for an entry that filled, with the coins it bought (`bought`, as a plain decimal). */
export const exitCommand = (e: PendingExit, bought: string): string => `oco ${bought} ${e.token} sl ${e.sl} tp ${e.tp}`
