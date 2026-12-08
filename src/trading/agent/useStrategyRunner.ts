/**
 * Runs the life cycle of saved strategies against the Agent: activation, pause, resume and cancel.
 *
 * Every one of them ends in the same place as a typed command: plans built from live data, one confirmation card with the exact terms, the
 * permission gate, and the wallet's own signature. This hook never sends anything itself and never auto-runs: a strategy's card always waits for
 * the confirm button, whatever the permission mode says. A second tap on any action while one is in flight does nothing (an id guard), and
 * repeated life-cycle steps are no-ops (see strategyStore.transition).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { gateCommand, loadSpentToday, type AgentPermission } from '../agent-permission'
import type { NetworkConfig } from '../networks'
import type { useAgentEngine, Plan } from './engine'
import type { ChatApi } from './chatStore'
import type { Intent } from './parser'
import { parseCommand } from './parser'
import type { Lang } from './lang'
import { compileStrategy, validateStrategy, type Strategy } from './strategy'
import { baselineOf, combinePlans, pauseKind, resumeCommands, stopCommands } from './strategyExec'
import { blocksOf, checkStrategy, warningsOf } from './strategyChecks'
import { canActivate, canCancel, canPause, canResume, findCreated, progressOf, reconcile, type StrategyStore } from './strategyStore'
import { tokenSymbolOf, type StrategyEnv } from './useStrategyEnv'

type Op = 'activate' | 'pause' | 'cancel' | 'resume'

export interface RunnerDeps {
  network: NetworkConfig
  engine: ReturnType<typeof useAgentEngine>
  chat: ChatApi
  store: StrategyStore
  owner: string | undefined
  env: StrategyEnv
  agent: AgentPermission
  items: Strategy[]
  lang: () => Lang
  say: (text: string, extra?: { tone?: 'error' }) => string
  addProposal: (intent: Intent, command: string, plan: Plan, auto: boolean, lang: Lang, note?: string) => string
  setThinking: (v: boolean) => void
}

export function useStrategyRunner(d: RunnerDeps) {
  const { network, chat, store, owner, env, items } = d
  const qc = useQueryClient()
  const guard = useRef(new Set<string>())
  const pending = useRef(new Map<string, { sid: string; op: Op }>())
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  // The latest dependencies, so handlers keep a stable identity while always reading current data.
  const live = useRef(d)
  useEffect(() => {
    live.current = d
  })

  const markBusy = (id: string, on: boolean) => {
    if (on) guard.current.add(id)
    else guard.current.delete(id)
    setBusy(new Set(guard.current))
  }

  /** Builds one card for a list of commands. Returns the first failure as text, so nothing half-built is ever shown. */
  const buildCombined = useCallback(
    async (title: string, commands: string[]): Promise<{ ok: true; plan: Plan; intents: Intent[] } | { ok: false; error: string }> => {
      const intents: Intent[] = []
      for (const c of commands) {
        const p = parseCommand(c)
        if (!p.ok) return { ok: false, error: `I could not turn "${c}" into an action: ${p.error}` }
        intents.push(p.intent)
      }
      const plans: Plan[] = []
      for (const i of intents) {
        const r = await live.current.engine.buildPlan(i)
        if (!r.ok) return { ok: false, error: r.error }
        plans.push(r.plan)
      }
      try {
        return { ok: true, plan: combinePlans(title, plans), intents }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'These steps cannot be combined.' }
      }
    },
    [],
  )

  const offer = useCallback(
    (sid: string, op: Op, title: string, built: { plan: Plan; intents: Intent[] }, commands: string[], note: string) => {
      // A new proposal replaces any readback still waiting, so a stray "yes" can only confirm the latest one.
      for (const m of chat.snapshot()) {
        if (m.role === 'agent' && m.kind === 'confirm' && m.state === 'waiting') {
          chat.finish(m.id, { state: 'cancelled', note: 'Replaced by a newer command' })
          pending.current.delete(m.id)
        }
      }
      void title
      const id = live.current.addProposal(built.intents[0], commands[0], built.plan, false, live.current.lang(), note)
      pending.current.set(id, { sid, op })
      return id
    },
    [chat],
  )

  /** The wallet's orders and DCA plans as they are now, not as they were at the last poll: a pause was just confirmed, a cancel must not re-send it. */
  const freshChain = useCallback(async () => {
    await Promise.all([qc.refetchQueries({ queryKey: ['orders'] }), qc.refetchQueries({ queryKey: ['dcas'] })]).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 80)) // lets the page take the new lists in before they are read
    return live.current.env.chain
  }, [qc])

  const fail = useCallback(
    (sid: string, message: string) => {
      live.current.store.patch(sid, { lastError: message.slice(0, 280) })
      live.current.say(message, { tone: 'error' })
    },
    [],
  )

  const activate = useCallback(
    async (sid: string) => {
      if (guard.current.has(sid)) return
      markBusy(sid, true)
      const L = live.current
      try {
        const s = L.store.get(sid)
        if (!s) return void L.say('That strategy no longer exists.', { tone: 'error' })
        if (!canActivate(s)) return void L.say(`"${s.name}" is ${s.status}, so it cannot be activated now.`, { tone: 'error' })
        const v = validateStrategy(s, { quote: L.network.quote.symbol, tokens: L.env.symbols })
        if (!v.ok) return fail(sid, `This strategy has a problem: ${v.errors.slice(0, 3).map((e) => e.message).join(' ')}`)
        const strat = v.strategy
        // The oracle price is read at this moment, so the levels on the card are the ones that will be placed.
        const sym = tokenSymbolOf(strat)
        const price = await L.engine.oraclePrice(sym)
        const prices = { ...L.env.prices, [sym]: price ?? undefined }
        if (strat.action === 'rebalance') prices[strat.pair.tokenOut] = (await L.engine.oraclePrice(strat.pair.tokenOut)) ?? undefined
        const checks = checkStrategy(strat, { ...L.env.checkEnv(L.items), prices, now: Date.now(), spentToday: loadSpentToday(), grant: L.agent })
        const blocks = blocksOf(checks)
        if (blocks.length > 0) return fail(sid, `Not activated. ${blocks.map((b) => b.message).join(' ')}`)
        const comp = compileStrategy(strat, { prices })
        if (!comp.ok) return fail(sid, comp.error)
        L.setThinking(true)
        const built = await buildCombined(`Strategy: ${strat.name}`, comp.commands.map((c) => c.command))
        L.setThinking(false)
        if (!built.ok) return fail(sid, built.error)
        const gate = gateCommand(L.agent, built.plan.scope, built.plan.valueUsdc, loadSpentToday(), Date.now(), built.plan.protective)
        if (!gate.allowed) return fail(sid, `${gate.reason} Change the limits in the permission panel if you want to allow it.`)
        const warn = warningsOf(checks).map((w) => w.message)
        const t = L.store.apply(sid, 'request_activation', { owner: L.owner?.toLowerCase() ?? null, baseline: baselineOf(L.env.orders, L.env.dcas), lastError: null })
        if (!t.ok) return void L.say(t.error, { tone: 'error' })
        offer(sid, 'activate', strat.name, built, comp.commands.map((c) => c.command), ['Strategy activation. Review the exact orders below and confirm; nothing is sent before that.', ...warn].join(' '))
      } finally {
        live.current.setThinking(false)
        markBusy(sid, false)
      }
    },
    [buildCombined, offer, fail],
  )

  const stop = useCallback(
    async (sid: string, mode: 'pause' | 'cancel') => {
      if (guard.current.has(sid)) return
      markBusy(sid, true)
      const L = live.current
      try {
        const s = L.store.get(sid)
        if (!s) return
        if (mode === 'pause' ? !canPause(s) : !canCancel(s)) return void L.say(`"${s.name}" is ${s.status}, so it cannot be ${mode === 'pause' ? 'paused' : 'cancelled'} now.`, { tone: 'error' })
        // A draft, or a confirmation not yet signed, has nothing on chain: ending it needs no signature.
        if (mode === 'cancel' && (s.status === 'draft' || s.status === 'pending')) {
          for (const [cid, p] of pending.current) if (p.sid === sid) {
            chat.finish(cid, { state: 'cancelled', note: 'The strategy was cancelled.' })
            pending.current.delete(cid)
          }
          L.store.apply(sid, 'cancel')
          return void L.say(`"${s.name}" was cancelled. Nothing had been sent.`)
        }
        const chain = await freshChain()
        const cmds = stopCommands(s, chain, mode)
        if (cmds.empty) {
          // Nothing live on chain (an immediate swap, or its orders are already gone): only the saved rules change.
          const r = mode === 'cancel' ? L.store.apply(sid, 'cancel') : L.store.apply(sid, 'pause', { pausedAs: 'orders' })
          if (r.ok && !r.noop) L.say(mode === 'cancel' ? `"${s.name}" was cancelled. It had nothing open on chain.` : `"${s.name}" is paused. It had nothing open on chain.`)
          return
        }
        L.setThinking(true)
        const built = await buildCombined(cmds.title, cmds.commands)
        L.setThinking(false)
        if (!built.ok) return fail(sid, built.error)
        const gate = gateCommand(L.agent, built.plan.scope, built.plan.valueUsdc, loadSpentToday(), Date.now(), built.plan.protective)
        if (!gate.allowed) return fail(sid, gate.reason)
        const kind = pauseKind(s, chain)
        const note = mode === 'cancel' ? 'This cancels what the strategy has open and sends the escrowed funds back to your wallet.' : kind === 'dca' ? 'This pauses the DCA plan on chain. Your budget stays escrowed and you can resume it.' : 'Orders cannot be paused on chain: this cancels them and returns the escrowed funds. The saved rules stay, so you can place them again later.'
        const id = offer(sid, mode, cmds.title, built, cmds.commands, note)
        // remember how a pause was done, for the step after the signature
        pending.current.set(id, { sid, op: mode })
        if (mode === 'pause') L.store.patch(sid, { pausedAs: kind })
      } finally {
        live.current.setThinking(false)
        markBusy(sid, false)
      }
    },
    [buildCombined, offer, chat, fail, freshChain],
  )

  const resume = useCallback(
    async (sid: string) => {
      if (guard.current.has(sid)) return
      const L = live.current
      const s = L.store.get(sid)
      if (!s || !canResume(s)) return
      // Orders were cancelled to pause it: resuming means placing them again, with a fresh preview and signatures.
      if (s.pausedAs !== 'dca') return void (await activate(sid))
      markBusy(sid, true)
      try {
        const cmds = resumeCommands(s, await freshChain())
        if (cmds.empty) {
          L.store.apply(sid, 'resume')
          return
        }
        L.setThinking(true)
        const built = await buildCombined(cmds.title, cmds.commands)
        L.setThinking(false)
        if (!built.ok) return fail(sid, built.error)
        const gate = gateCommand(L.agent, built.plan.scope, built.plan.valueUsdc, loadSpentToday(), Date.now(), built.plan.protective)
        if (!gate.allowed) return fail(sid, gate.reason)
        offer(sid, 'resume', cmds.title, built, cmds.commands, 'This resumes the paused DCA plan on chain.')
      } finally {
        live.current.setThinking(false)
        markBusy(sid, false)
      }
    },
    [activate, buildCombined, offer, fail, freshChain],
  )

  // What happened to the confirmation cards decides what happens to the strategies behind them.
  useEffect(() => {
    for (const [cid, p] of [...pending.current]) {
      const m = chat.messages.find((x) => x.id === cid)
      if (!m || m.role !== 'agent' || m.kind !== 'confirm') continue
      if (m.state === 'waiting' || m.state === 'running') continue
      pending.current.delete(cid)
      void qc.invalidateQueries({ queryKey: ['orders'] })
      void qc.invalidateQueries({ queryKey: ['dcas'] })
      void qc.invalidateQueries({ queryKey: ['balances'] })
      const s = store.get(p.sid)
      if (!s) continue
      if (m.state === 'done') {
        const hashes = [...s.txHashes, ...(m.result?.hashes ?? [])].slice(-40)
        if (p.op === 'activate') {
          const mode = s.executionMode
          // An immediate swap has nothing left to wait for. Everything else is followed on chain.
          const r = store.apply(p.sid, 'confirm', { txHashes: hashes })
          if (r.ok && mode === 'immediate') store.apply(p.sid, 'complete')
          if (r.ok && !r.noop) chat.push({ role: 'agent', kind: 'strategy', strategy: { ...r.strategy, status: mode === 'immediate' ? 'completed' : 'active' }, lang: live.current.lang(), phase: 'created', quote: network.quote.symbol })
        } else if (p.op === 'cancel') store.apply(p.sid, 'cancel', { txHashes: hashes })
        else if (p.op === 'pause') store.apply(p.sid, 'pause', { txHashes: hashes })
        else if (p.op === 'resume') store.apply(p.sid, 'resume', { txHashes: hashes })
      } else if (p.op === 'activate') {
        store.apply(p.sid, 'fail', { lastError: m.state === 'failed' ? (m.error ?? 'It failed. Nothing was activated.') : 'It was not confirmed, so nothing was activated.' })
      } else if (p.op === 'pause') store.patch(p.sid, { pausedAs: null, lastError: m.state === 'failed' ? (m.error ?? null) : null })
      else store.patch(p.sid, { lastError: m.state === 'failed' ? (m.error ?? 'It failed.') : null })
    }
  }, [chat, chat.messages, store, network.quote.symbol, qc])

  // Follow the chain: find what an activation created, then let fills, cancels and pauses made elsewhere update the saved list.
  useEffect(() => {
    if (!owner || !env.accountLoaded) return
    for (const s of items) {
      if (s.status !== 'active' && s.status !== 'paused') continue
      if (s.linked.orders.length === 0 && s.linked.dcas.length === 0 && s.baseline && s.status === 'active' && s.executionMode !== 'immediate') {
        const token = env.tokens.find((t) => t.symbol.toLowerCase() === tokenSymbolOf(s).toLowerCase())
        if (!token) continue
        const found = findCreated(s, env.chain, token.address)
        if (found.orders.length > 0 || found.dcas.length > 0) store.patch(s.id, { linked: found })
        continue
      }
      // Every fill or buy the chain shows is written to the strategy's log once (the key is the count, so a re-render or a second tab adds nothing).
      const progress = progressOf(s, env.chain)
      if (progress && progress.done > 0) store.log(s.id, 'execution', `${progress.label}.`, { done: progress.done, total: progress.total }, `x${progress.done}`)
      const next = reconcile(s, env.chain)
      if (next !== s) store.upsert(next)
    }
  }, [items, env.chain, env.accountLoaded, env.tokens, owner, store])

  /** The strategy behind a confirmation card, if there is one. */
  const strategyOf = useCallback((confirmId: string) => pending.current.get(confirmId)?.sid, [])

  /** A strategy's card that is older than a minute is rebuilt from the saved rules, never re-sent as it was. */
  const refresh = useCallback(
    async (confirmId: string) => {
      const p = pending.current.get(confirmId)
      if (!p) return
      pending.current.delete(confirmId)
      live.current.chat.finish(confirmId, { state: 'cancelled', note: 'Expired' })
      if (p.op === 'activate') {
        live.current.store.apply(p.sid, 'fail', { lastError: null })
        await activate(p.sid)
      } else if (p.op === 'resume') await resume(p.sid)
      else await stop(p.sid, p.op)
    },
    [activate, resume, stop],
  )

  return { activate, stop, resume, busy, strategyOf, refresh }
}
