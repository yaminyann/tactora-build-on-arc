import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { erc20Abi, type Address } from 'viem'
import { CheckCircle2, Circle, Loader2, Zap } from 'lucide-react'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import type { OracleState } from '@/trading/hooks'
import { useAllowance } from '@/trading/hooks'
import { RelayError, useGasless } from '@/trading/gasless'
import { useTx } from '@/trading/tx'
import { Button, Modal, Notice, Row } from './ui'

export type OkOracle = Extract<OracleState, { status: 'ok' }>

export interface TradeCtx {
  network: NetworkConfig
  base: TokenInfo
  side: number
  oracle: OkOracle | undefined
  address: Address | undefined
  slippageBps: number
  expiryDays: number
}

/**
 * Approve (exact amount, only when needed) then run the action. When the gasless route is available and covers the escrow (the
 * allowance is already enough, or the token takes a permit), `gaslessCall` is signed instead and the relayer sends it: no approval
 * transaction and no network fee for the trader. If the relayer is unavailable the normal route below runs as before.
 */
export function useEscrowFlow(network: NetworkConfig, token: TokenInfo, owner: Address | undefined, spender: Address | undefined, amount: bigint | null) {
  const tx = useTx(network)
  const qc = useQueryClient()
  const gasless = useGasless(network)
  const allowance = useAllowance(network, token.address, owner, spender)
  const needsApproval = Boolean(spender) && amount !== null && (allowance.data ?? 0n) < amount
  const [step, setStep] = useState<'idle' | 'approve' | 'action'>('idle')
  const [gPhase, setGPhase] = useState<'idle' | 'wallet' | 'confirming'>('idle')
  const permitOk = useQuery({ queryKey: ['permit-ok', network.key, token.address, owner], enabled: gasless.ready && needsApproval && Boolean(owner), staleTime: 300_000, retry: false, queryFn: () => gasless.supportsPermit(token.address) })
  const viaGasless = gasless.ready && amount !== null && Boolean(spender) && (!needsApproval || permitOk.data === true)

  // A second tap while the first is still running is ignored, so one click can never become two orders.
  const inFlight = useRef(false)

  const runOnce = useCallback(
    async (label: string, action: () => Promise<unknown>, gaslessCall?: { functionName: string; args: readonly unknown[] }) => {
      if (amount === null) return false
      if (viaGasless && gaslessCall) {
        try {
          setStep('action')
          await gasless.run(label, gaslessCall, { token: token.address, amount, allowance: allowance.data ?? 0n }, setGPhase)
          void qc.invalidateQueries()
          return true
        } catch (e) {
          // The relayer being unavailable is not the trader's problem: carry on with the normal route below.
          if (!(e instanceof RelayError && e.fallback)) {
            setStep('idle')
            setGPhase('idle')
            return false
          }
        }
      }
      try {
        if (needsApproval && spender) {
          setStep('approve')
          await tx.write(`Approve ${token.symbol}`, { address: token.address, abi: erc20Abi, functionName: 'approve', args: [spender, amount] })
        }
        setStep('action')
        await action()
        void qc.invalidateQueries()
        return true
      } catch {
        return false
      } finally {
        setStep('idle')
        setGPhase('idle')
        void label
      }
    },
    [spender, amount, needsApproval, tx, token, qc, viaGasless, gasless, allowance.data],
  )

  const run = useCallback(
    async (label: string, action: () => Promise<unknown>, gaslessCall?: { functionName: string; args: readonly unknown[] }) => {
      if (inFlight.current) return false
      inFlight.current = true
      try {
        return await runOnce(label, action, gaslessCall)
      } finally {
        inFlight.current = false
      }
    },
    [runOnce],
  )

  return { run, needsApproval, gasless: viaGasless, step, phase: step === 'action' && gPhase !== 'idle' ? gPhase : tx.phase, busy: step !== 'idle', tx }
}

export function ConfirmModal({
  open,
  onClose,
  title,
  rows,
  warnings,
  needsApproval,
  tokenSymbol,
  step,
  phase,
  confirmLabel,
  onConfirm,
  gasless,
  blocked,
}: {
  open: boolean
  onClose: () => void
  title: string
  rows: [string, ReactNode][]
  warnings?: string[]
  needsApproval: boolean
  tokenSymbol: string
  step: 'idle' | 'approve' | 'action'
  phase: 'idle' | 'wallet' | 'confirming'
  confirmLabel: string
  onConfirm: () => void
  /** The relayer sends this one: signatures instead of transactions, and no network fee for the trader. */
  gasless?: boolean
  /** Why it cannot be confirmed right now. Shown, and the button is off, so it can never be pressed to no effect. */
  blocked?: string
}) {
  const busy = step !== 'idle'
  const steps = [
    ...(needsApproval && !gasless ? [{ id: 'approve', label: `Approve ${tokenSymbol} (exact amount)` }] : []),
    { id: 'action', label: confirmLabel },
  ]
  const activeIdx = steps.findIndex((s) => s.id === step)
  return (
    <Modal open={open} onClose={() => !busy && onClose()} title={title}>
      {gasless && (
        <div className="mb-3 flex items-start gap-2.5 rounded-xl border border-line bg-raised/60 px-3.5 py-3 text-xs">
          <Zap className="mt-0.5 h-4 w-4 shrink-0 text-up" aria-hidden="true" />
          <div>
            <div className="text-sm font-semibold">Gasless</div>
            <p className="mt-0.5 text-mute">You sign{needsApproval ? ' twice (the approval, then the order)' : ''}. Tactora sends the transaction and pays the network fee. Your funds move only as signed here.</p>
          </div>
        </div>
      )}
      <div className="divide-y divide-line rounded-lg border border-line px-3">
        {rows.map(([k, v]) => (
          <Row key={k} label={k} value={v} />
        ))}
      </div>
      {warnings && warnings.length > 0 && (
        <div className="mt-3 space-y-2">
          {warnings.map((w) => (
            <Notice key={w} tone="warn">
              {w}
            </Notice>
          ))}
        </div>
      )}
      {blocked && !busy && (
        <div className="mt-3">
          <Notice tone="warn">{blocked}</Notice>
        </div>
      )}
      <ol className="mt-4 space-y-1.5">
        {steps.map((s, i) => {
          const done = busy && i < activeIdx
          const active = busy && i === activeIdx
          return (
            <li key={s.id} className="flex items-center gap-2 text-xs">
              {done ? <CheckCircle2 className="h-4 w-4 text-up" /> : active ? <Loader2 className="h-4 w-4 animate-spin" /> : <Circle className="h-4 w-4 text-mute" />}
              <span className={active ? 'text-ink' : 'text-mute'}>
                {s.label}
                {active && (phase === 'wallet' ? (gasless ? ' - sign in your wallet' : ' - confirm in wallet') : phase === 'confirming' ? ' - waiting for confirmation' : '')}
              </span>
            </li>
          )
        })}
      </ol>
      <div className="mt-5 flex gap-2">
        <Button variant="ghost" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" className="flex-1" onClick={onConfirm} loading={busy} disabled={Boolean(blocked)}>
          {busy ? 'Working...' : gasless ? 'Sign (gasless)' : 'Confirm'}
        </Button>
      </div>
    </Modal>
  )
}

export function BalanceHint({ balance, decimals, symbol, onMax }: { balance: bigint | undefined; decimals: number; symbol: string; onMax: () => void }) {
  return (
    <button type="button" onClick={onMax} className="num inline-flex min-h-[44px] items-center hover:text-ink md:min-h-0">
      {balance === undefined ? '-' : `Max ${Number(balance) / 10 ** decimals > 1e6 ? '>1M' : (Number(balance) / 10 ** decimals).toLocaleString(undefined, { maximumFractionDigits: 6 })}`} {symbol}
    </button>
  )
}
