/**
 * A suggested order waiting to be put in the Trade page's market form, handed over by the assistant. It only fills the form:
 * the trader checks it and confirms in the wallet like any order. It is dropped after a minute if no form takes it.
 */
import { useSyncExternalStore } from 'react'

export interface TradePrefill {
  /** Token address on Arc. */
  token: string
  side: 'buy' | 'sell'
  /** What goes into "Pay with": USDC for a buy, the coin for a sell. */
  amount?: string
  nonce: number
}

let current: TradePrefill | null = null
let count = 0
let expiry: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const emit = () => {
  for (const l of listeners) l()
}

export function setTradePrefill(p: Omit<TradePrefill, 'nonce'>): void {
  const nonce = ++count
  current = { ...p, nonce }
  clearTimeout(expiry)
  expiry = setTimeout(() => clearTradePrefill(nonce), 60_000)
  emit()
}

export function clearTradePrefill(nonce: number): void {
  if (current?.nonce !== nonce) return
  current = null
  clearTimeout(expiry)
  emit()
}

export const tradePrefill = (): TradePrefill | null => current

const subscribe = (changed: () => void) => {
  listeners.add(changed)
  return () => void listeners.delete(changed)
}

/** Calls `on` for each new suggestion, so a page can bring its order form into view. Returns the way to stop. */
export function onTradePrefill(on: () => void): () => void {
  let seen = current?.nonce
  return subscribe(() => {
    if (!current || current.nonce === seen) return
    seen = current.nonce
    on()
  })
}

/** The waiting suggestion for this token, if there is one. */
export function useTradePrefill(token: string | undefined): TradePrefill | null {
  const p = useSyncExternalStore(subscribe, tradePrefill, () => null)
  return p && token && p.token.toLowerCase() === token.toLowerCase() ? p : null
}
