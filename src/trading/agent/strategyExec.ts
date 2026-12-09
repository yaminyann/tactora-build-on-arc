/**
 * The glue between a saved strategy and the existing Agent plans: several plans shown and confirmed as one card, the commands that pause,
 * resume or cancel what a strategy created, and the view of the chain the saved list follows. No function here sends anything: a plan's
 * `run` is only called after the trader presses the confirm button, and each transaction inside it is still signed in the wallet.
 */
import { DcaStatus, Status, type DcaView, type OrderView } from '../types'
import type { Plan } from './engine'
import type { ChainView } from './strategyStore'
import type { Strategy } from './strategy'

/**
 * One card for several plans that belong together (a rebalance is two swaps, a cancel is one call per order). The terms are the plans' own
 * lines, one section per step; the steps run in order and the run stops at the first failure, so nothing later happens after an error.
 * Every plan must use the same permission scope: a mix is refused instead of being gated by the wrong one.
 */
export function combinePlans(title: string, plans: Plan[]): Plan {
  if (plans.length === 0) throw new Error('Nothing to combine.')
  if (plans.length === 1) return { ...plans[0], title }
  const scope = plans[0].scope
  if (plans.some((p) => p.scope !== scope)) throw new Error('These steps need different permissions, so they cannot be one card.')
  const lines: [string, string][] = []
  plans.forEach((p, i) => {
    lines.push([`Step ${i + 1}`, p.title])
    for (const l of p.lines) lines.push(l)
  })
  const values = plans.map((p) => p.valueUsdc)
  return {
    scope,
    title,
    lines,
    warnings: [`${plans.length} steps run in order, each confirmed in your wallet. If one fails or you decline it, the later ones are not sent and the earlier ones stay done.`, ...plans.flatMap((p) => p.warnings)],
    valueUsdc: values.some((v) => v === null) ? null : values.reduce<number>((n, v) => n + (v ?? 0), 0),
    protective: plans.every((p) => p.protective) ? true : undefined,
    fees: plans[0].fees,
    builtAt: Math.min(...plans.map((p) => p.builtAt)),
    run: async (progress) => {
      const hashes: `0x${string}`[] = []
      const summaries: string[] = []
      for (let i = 0; i < plans.length; i++) {
        progress(`Step ${i + 1} of ${plans.length}: ${plans[i].title}`)
        const r = await plans[i].run(progress)
        hashes.push(...r.hashes)
        summaries.push(r.summary)
      }
      return { summary: summaries.join(' '), hashes }
    },
  }
}

const orderStatus = (s: number): 'open' | 'executed' | 'cancelled' | 'expired' | 'other' => (s === Status.OPEN ? 'open' : s === Status.EXECUTED ? 'executed' : s === Status.CANCELLED ? 'cancelled' : s === Status.EXPIRED ? 'expired' : 'other')
const dcaStatus = (s: number): 'active' | 'paused' | 'completed' | 'cancelled' => (s === DcaStatus.ACTIVE ? 'active' : s === DcaStatus.PAUSED ? 'paused' : s === DcaStatus.COMPLETED ? 'completed' : 'cancelled')

/** The saved list's view of the wallet's orders and DCA plans. */
export function chainViewOf(orders: readonly OrderView[], dcas: readonly DcaView[]): ChainView {
  return {
    orders: orders.map((o) => ({ id: o.id.toString(), base: o.base, status: orderStatus(o.status) })),
    dcas: dcas.map((d) => ({ id: d.id.toString(), base: d.base, status: dcaStatus(d.status), executions: d.executions })),
  }
}

/** The highest order and DCA id of the wallet now (0 when none), recorded before a strategy is activated. */
export function baselineOf(orders: readonly OrderView[], dcas: readonly DcaView[]): { order: string; dca: string } {
  const max = (xs: readonly { id: bigint }[]) => xs.reduce((m, x) => (x.id > m ? x.id : m), 0n).toString()
  return { order: max(orders), dca: max(dcas) }
}

export interface LifecycleCommands {
  commands: string[]
  /** What the card is called. */
  title: string
  /** For a strategy with no live items: nothing to send. */
  empty: boolean
}

/**
 * The commands that stop a strategy's live items. `cancel` ends everything and refunds what is escrowed. `pause` pauses DCA plans on chain
 * (resumable) but can only cancel orders, because an order cannot be paused: the saved rules stay so it can be placed again.
 */
export function stopCommands(s: Strategy, view: ChainView, mode: 'cancel' | 'pause'): LifecycleCommands {
  const openOrders = s.linked.orders.filter((id) => view.orders.find((o) => o.id === id)?.status === 'open')
  const dcas = s.linked.dcas.map((id) => view.dcas.find((d) => d.id === id)).filter((d) => d && (d.status === 'active' || d.status === 'paused'))
  const commands: string[] = []
  for (const id of openOrders) commands.push(`cancel order ${id}`)
  for (const d of dcas) {
    if (!d) continue
    if (mode === 'cancel') commands.push(`cancel dca ${d.id}`)
    else if (d.status === 'active') commands.push(`pause dca ${d.id}`)
  }
  return { commands, title: `${mode === 'cancel' ? 'Cancel' : 'Pause'} strategy: ${s.name}`, empty: commands.length === 0 }
}

export function resumeCommands(s: Strategy, view: ChainView): LifecycleCommands {
  const commands = s.linked.dcas.filter((id) => view.dcas.find((d) => d.id === id)?.status === 'paused').map((id) => `resume dca ${id}`)
  return { commands, title: `Resume strategy: ${s.name}`, empty: commands.length === 0 }
}

/** How a pause is done for this strategy: DCA plans pause on chain, anything with orders is cancelled. */
export function pauseKind(s: Strategy, view: ChainView): 'dca' | 'orders' {
  const hasOrders = s.linked.orders.some((id) => view.orders.find((o) => o.id === id)?.status === 'open')
  return hasOrders || s.linked.dcas.length === 0 ? 'orders' : 'dca'
}
