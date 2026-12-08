/**
 * The follow-up buttons shown above the input, two or three at a time, in the trader's language. They are fixed by what was
 * just answered, never invented: each is a label plus one command of the strict grammar, and pressing it goes through the same
 * parser and the same checks as typing it.
 */
import { tr, type Lang } from './lang'
import type { Chip } from './messages'
import type { Intent } from './parser'

export type After = 'idle' | 'pnl' | 'volume' | 'allocation' | 'balance' | 'orders' | 'history' | 'fees' | 'price' | 'help' | 'done' | 'error' | 'proposal' | 'order_info' | 'why' | 'tokens' | 'status' | 'holding' | 'dcas' | 'estimate' | 'markets' | 'market' | 'compare'

/** Which follow-up buttons belong after an answer to this read-only command. */
export function afterFor(intent: Intent): After {
  switch (intent.kind) {
    case 'help':
    case 'history':
    case 'fees':
    case 'balance':
    case 'orders':
    case 'price':
    case 'pnl':
    case 'volume':
    case 'allocation':
    case 'order_info':
    case 'why':
    case 'tokens':
    case 'status':
    case 'holding':
    case 'dcas':
    case 'estimate':
    case 'markets':
    case 'market':
    case 'compare':
      return intent.kind
    default:
      return 'idle'
  }
}

export function chipsAfter(after: After, lang: Lang, o: { symbol?: string; page?: number; pages?: number } = {}): Chip[] {
  const balance: Chip = { label: tr(lang, 'chipBalance'), command: 'balance' }
  const orders: Chip = { label: tr(lang, 'chipOrders'), command: 'orders' }
  const history: Chip = { label: tr(lang, 'chipHistory'), command: 'history' }
  const fees: Chip = { label: tr(lang, 'chipFees'), command: 'fees' }
  const price: Chip[] = o.symbol ? [{ label: tr(lang, 'chipPrice', { symbol: o.symbol }), command: `price ${o.symbol}` }] : []
  const more = (kind: 'history' | 'fees'): Chip[] => (o.page !== undefined && o.pages !== undefined && o.page < o.pages ? [{ label: tr(lang, 'chipNextPage'), command: `${kind} page ${o.page + 1}` }] : [])
  switch (after) {
    case 'balance':
      return [orders, history, ...price].slice(0, 3)
    case 'pnl':
      return [{ label: tr(lang, 'chipVolume'), command: 'volume' }, fees, history]
    case 'volume':
      return [{ label: tr(lang, 'chipPnl'), command: 'pnl' }, fees, history]
    case 'allocation':
      return [{ label: tr(lang, 'chipPnl'), command: 'pnl' }, balance, orders]
    case 'orders':
      return [balance, history, fees]
    case 'history':
      return [...more('history'), fees, balance].slice(0, 3)
    case 'fees':
      return [...more('fees'), { label: tr(lang, 'chipPnl'), command: 'pnl' }, history, balance].slice(0, 3)
    case 'price':
      return [balance, orders]
    case 'order_info':
      return [{ label: tr(lang, 'chipWhy'), command: 'why' }, orders, balance]
    case 'why':
      return [orders, { label: tr(lang, 'chipDcas'), command: 'dcas' }, balance]
    case 'dcas':
      return [orders, balance, history]
    case 'tokens':
      return [...price, balance, orders].slice(0, 3)
    case 'status':
      return [orders, balance, { label: tr(lang, 'chipTokens'), command: 'tokens' }]
    case 'holding':
      return [balance, orders, ...price].slice(0, 3)
    case 'estimate':
      return [balance, orders, { label: tr(lang, 'chipTokens'), command: 'tokens' }]
    case 'markets':
      return [{ label: 'Top gainers', command: 'top gainers' }, { label: 'Top losers', command: 'top losers' }, { label: 'Most traded', command: 'markets volume' }]
    case 'market':
      return [{ label: 'All markets', command: 'markets' }, { label: 'Top gainers', command: 'top gainers' }, ...price].slice(0, 3)
    case 'compare':
      return [{ label: 'All markets', command: 'markets' }, { label: 'Top gainers', command: 'top gainers' }, balance]
    case 'done':
      return [orders, balance, history]
    case 'proposal':
      return []
    case 'error':
      return [{ label: tr(lang, 'chipHelp'), command: 'help' }, balance, orders]
    case 'help':
    case 'idle':
    default:
      return [balance, orders, ...price, history].slice(0, 3)
  }
}
