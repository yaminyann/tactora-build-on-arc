/**
 * What is on screen that the chat model should know about, published by the page that shows it: the Trade page's coin and
 * chart window. Read when a question is sent, so an answer is about what the trader is looking at.
 */
import { useSyncExternalStore } from 'react'

export interface ScreenCoin {
  symbol: string
  timeframe?: string
}

let current: ScreenCoin | null = null
const listeners = new Set<() => void>()

export function publishScreenCoin(coin: ScreenCoin | null): void {
  if (current?.symbol === coin?.symbol && current?.timeframe === coin?.timeframe) return
  current = coin
  for (const l of listeners) l()
}

export const screenCoin = (): ScreenCoin | null => current

const subscribe = (changed: () => void) => {
  listeners.add(changed)
  return () => void listeners.delete(changed)
}

export const useScreenCoin = (): ScreenCoin | null => useSyncExternalStore(subscribe, screenCoin, () => null)
