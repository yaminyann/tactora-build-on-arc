/**
 * The trader's choice to let the AI see a summary of the portfolio (holdings with rounded values, open orders, recent trades,
 * profit and loss), so it can answer about their own money. On by default, one switch in the Agent options. The address and
 * keys are never part of it, and nothing is sent unless the operator has a model switched on and the question goes to it.
 * The summary itself is built in context.ts.
 */
import { useCallback, useState } from 'react'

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
