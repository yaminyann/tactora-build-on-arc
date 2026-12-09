/**
 * The trader's choice to let the optional chat model see a small snapshot of the account (held token symbols with rounded amounts,
 * the number of open orders and DCA plans, the last command) so it can read "sell what I have" or "sell all my sol" correctly.
 * On by default, one switch in the Agent options. The address and prices are never part of it, and nothing is sent unless the
 * operator has a model switched on and the rules could not read the message.
 */
import { useCallback, useState } from 'react'
import type { AccountSnapshot } from './llm'

const KEY = 'tactora-agent-share-account'

export function readShareAccount(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'false'
  } catch {
    return true
  }
}

export function useShareAccount(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(readShareAccount)
  const set = useCallback((value: boolean) => {
    setOn(value)
    try {
      localStorage.setItem(KEY, value ? 'true' : 'false')
    } catch {
      /* storage blocked: the choice lasts for this page */
    }
  }, [])
  return [on, set]
}

const round = (n: number) => Number(n.toPrecision(5))

interface Facts {
  holdings: { symbol: string; amount: number }[]
  freeQuote: number
  activeDca: number
}

/** Builds the snapshot from what the page already holds. Returns undefined when there is nothing to say or sharing is off. */
export function buildAccountSnapshot(share: boolean, connected: boolean, facts: Facts, openOrders: number, lastCommand: string | null): AccountSnapshot | undefined {
  if (!share || !connected) return undefined
  return {
    holdings: facts.holdings
      .filter((h) => Number.isFinite(h.amount) && h.amount > 0)
      .slice(0, 12)
      .map((h) => ({ symbol: h.symbol, amount: round(h.amount) })),
    freeQuote: Number.isFinite(facts.freeQuote) && facts.freeQuote >= 0 ? round(facts.freeQuote) : undefined,
    openOrders,
    activeDca: facts.activeDca,
    lastCommand: lastCommand ?? undefined,
  }
}
