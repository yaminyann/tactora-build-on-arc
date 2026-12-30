import { useCallback, useId, useRef, useState, type ReactNode } from 'react'
import { clsx } from 'clsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { erc20Abi, type Address } from 'viem'
import { CheckCircle2, Circle, Loader2, Zap } from 'lucide-react'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import type { OracleState } from '@/trading/hooks'
import { useAllowance } from '@/trading/hooks'
import { RelayError, useGasless } from '@/trading/gasless'
import { useTx } from '@/trading/tx'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { Button, Modal, Notice, Row } from './ui'
import { TokenBase } from './TokenIcon'

export type OkOracle = Extract<OracleState, { status: 'ok' }>

export interface TradeCtx {
  network: NetworkConfig
  base: TokenInfo
  side: number
  oracle: OkOracle | undefined
  address: Address | undefined
  slippageBps: number
  expiryDays: number
  /** The market's USD price of the base token, for the "≈ $" figures. Null when unknown. */
  priceUsd?: number | null
  /** The base token as a button that changes it. */
  picker?: ReactNode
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
  approveLabel,
}: {
  open: boolean
  onClose: () => void
  title: string
  rows: [string, ReactNode][]
  warnings?: string[]
  needsApproval: boolean
  tokenSymbol: string
  /** When the approval is for more than this order's amount. */
  approveLabel?: string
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
    ...(needsApproval && !gasless ? [{ id: 'approve', label: approveLabel ?? `Approve ${tokenSymbol} (exact amount)` }] : []),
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
              {done ? <CheckCircle2 className="h-4 w-4 text-up" aria-hidden="true" /> : active ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Circle className="h-4 w-4 text-mute" aria-hidden="true" />}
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

/** A token shown, not chosen: the quote side of the order form. */
export function TokenChip({ token }: { token: Pick<TokenInfo, 'symbol'> & { logoURI?: string } }) {
  return (
    <span className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full bg-raised py-1 pl-1.5 pr-3 text-sm font-semibold">
      <TokenBase token={token} size={20} />
      {token.symbol}
    </span>
  )
}

/** The order form's amount box: a big figure, the token on the right, its dollar value and the balance below. */
export function AmountBox({
  label,
  value,
  onChange,
  readOnly,
  token,
  usd,
  balance,
  error,
}: {
  label: string
  value: string
  onChange?: (v: string) => void
  readOnly?: boolean
  token: ReactNode
  usd?: ReactNode
  balance?: ReactNode
  error?: string | null
}) {
  const id = useId()
  return (
    <div>
      <div className={clsx('rounded-2xl bg-panel px-3.5 pb-2 pt-2 shadow-card focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[rgb(var(--ring))]', error && 'ring-1 ring-down')}>
        <label htmlFor={id} className="text-[11px] text-mute">
          {label}
        </label>
        <div className="flex items-center gap-2">
          <input
            id={id}
            value={value}
            readOnly={readOnly}
            onChange={(e) => onChange?.(e.target.value)}
            placeholder="0"
            inputMode="decimal"
            autoComplete="off"
            className={clsx('num min-h-[40px] w-full min-w-0 bg-transparent text-[26px] font-medium leading-none outline-none placeholder:text-mute/50', readOnly ? 'text-mute' : 'text-ink')}
          />
          {token}
        </div>
        <div className="flex min-h-[18px] items-center justify-between gap-2 text-[11px] text-mute">
          <span className="num truncate">{usd}</span>
          <span className="num shrink-0">{balance}</span>
        </div>
      </div>
      {error && <p className="mt-1 px-1 text-xs font-medium text-down">{error}</p>}
    </div>
  )
}

const SHARES = [10, 25, 50, 75, 100]

/**
 * A share of the balance, for the buttons below. Gas on Arc is paid from the same USDC, so USDC keeps a little back
 * (0.05, several times what an approval and a swap cost): with all of it spent, the transaction could not pay for itself.
 */
export function quickAmount(balance: bigint, percent: number, token: { decimals: number }, paysGas: boolean): bigint {
  const part = (balance * BigInt(percent)) / 100n
  if (!paysGas) return part
  const kept = 10n ** BigInt(token.decimals) / 20n
  const room = balance > kept ? balance - kept : 0n
  return part < room ? part : room
}

/** Parts of the balance, one tap each. */
export function PercentRow({ disabled, onPick }: { disabled: boolean; onPick: (percent: number) => void }) {
  return (
    <div className="flex gap-1" role="group" aria-label="Part of your balance">
      {SHARES.map((p) => (
        <button key={p} type="button" disabled={disabled} onClick={() => onPick(p)} className="num min-h-[28px] flex-1 rounded-full bg-panel/70 text-[11px] font-semibold text-mute hover:bg-panel hover:text-ink disabled:opacity-40">
          {p === 100 ? 'Max' : `${p}%`}
        </button>
      ))}
    </div>
  )
}

/** The form's main button: connect first, when there is no wallet. */
export function ConnectFirst() {
  return <ConnectWalletButton className="min-h-[46px] w-full justify-center text-sm" label="Connect wallet" />
}

/** A balance with its symbol, for the amount box. */
export function balanceText(balance: bigint | undefined, decimals: number): string {
  if (balance === undefined) return '-'
  const n = Number(balance) / 10 ** decimals
  return n > 1e6 ? '>1M' : n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 4 : 8 })
}
