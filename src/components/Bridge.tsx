import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { isAddress, type Address } from 'viem'
import { CIRCLE_CONNECTOR_ID } from '@/wallet/circleConnector'
import { AlertTriangle, ArrowDownUp, ArrowRight, BadgeCheck, Check, ChevronDown, Circle, ExternalLink, Flame, ListChecks, Loader2, Sparkles, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { ARC_CCTP, endsOf, envOf, isMine, quoteFor, routeById, routesFor, type CctpRoute, type Direction, type SavedTransfer, type Speed } from '@/trading/cctp'
import { removeTransfer, useBridgeReceiver, useBridgeRunner, useFastFee, useRelayMint, useSelfMint, useSourceWallet, useTransferWatcher, useTransfers } from '@/trading/bridge'
import { shortAddr } from '@/trading/format'
import { useNowSeconds } from '@/trading/hooks'
import { formatToken, parseTokenAmount, toInputString } from '@/trading/math'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { ChainIcon } from './ChainIcon'
import { TokenBase } from './TokenIcon'
import { Button, Modal, Segmented, Skeleton } from './ui'

const SOURCE_KEY = 'tactora-bridge-source'
const DIRECTION_KEY = 'tactora-bridge-direction'

const explorerTx = (route: CctpRoute, hash: string) => `${route.chain.blockExplorers?.default.url ?? ''}/tx/${hash}`
const shortName = (r: CctpRoute) => r.label.replace(/ (Sepolia|Mainnet|Testnet)$/, '')

function Step({ state, label, detail }: { state: 'done' | 'active' | 'todo'; label: string; detail?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-sm">
      {state === 'done' ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-up" aria-hidden="true" /> : state === 'active' ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-mute" aria-hidden="true" />}
      <span className="min-w-0">
        <span className={clsx('font-medium', state === 'todo' && 'text-mute')}>{label}</span>
        {detail && <span className="block text-xs text-mute">{detail}</span>}
      </span>
    </li>
  )
}

const seconds = (since: number) => Math.max(0, Math.round((Date.now() - since) / 1000))
const clock = (s: number) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`)

/** One transfer from burn to mint, with the three stages named the way a trader thinks of them. Works in both directions. */
function TransferCard({ t, network, selfMint }: { t: SavedTransfer; network: NetworkConfig; selfMint: ReturnType<typeof useSelfMint> }) {
  const other = routeById(t.sourceId)
  const { connector } = useAccount()
  const [, tick] = useState(0)
  useEffect(() => {
    if (t.state === 'done' || t.state === 'failed') return
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [t.state])
  if (!other) return null
  const out = t.dir === 'out'
  const { from, to } = endsOf(t.env, other, out ? 'out' : 'in')
  const burning = t.state === 'burning'
  const attested = t.state === 'ready' || t.state === 'minting' || t.state === 'done'
  const minted = t.state === 'done'
  const failed = t.state === 'failed'
  const elapsed = clock(seconds(t.startedAt))
  // The passkey wallet lives on Arc only, so it cannot mint on another chain.
  const cannotMintHere = out && connector?.id === CIRCLE_CONNECTOR_ID
  return (
    <li className="rounded-2xl bg-raised/60 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <ChainIcon chain={from.id} size={18} />
          <ArrowRight className="h-3 w-3 shrink-0 text-mute" aria-hidden="true" />
          <ChainIcon chain={to.id} size={18} />
          <span className="truncate">
            {formatToken(BigInt(t.receive), 6, 2)} USDC <span className="font-normal text-mute">to {shortName(to)}</span>
          </span>
        </div>
        {minted || failed ? (
          <button onClick={() => removeTransfer(t.id)} aria-label="Remove from this list" className="press grid h-8 w-8 shrink-0 place-items-center rounded-lg text-mute hover:bg-raised hover:text-ink">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : (
          <span className="num shrink-0 text-xs text-mute">{elapsed}</span>
        )}
      </div>
      {failed ? (
        <p className="text-xs text-down">{t.note ?? 'This transfer failed.'}</p>
      ) : (
        <ol className="space-y-2">
          <Step
            state={burning ? 'active' : 'done'}
            label={burning ? 'Waiting for the burn to confirm' : 'Burn confirmed'}
            detail={
              <a href={explorerTx(from, t.burnTx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
                {shortAddr(t.burnTx)} on {from.label} <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            }
          />
          <Step state={attested ? 'done' : burning ? 'todo' : 'active'} label="Circle attestation" detail={attested ? 'Signed by Circle' : t.speed === 'fast' ? 'Usually 8 to 20 seconds' : `Standard transfer: ${from.standardTime}`} />
          <Step
            state={minted ? 'done' : t.state === 'minting' ? 'active' : 'todo'}
            label={`Minted on ${to.label}`}
            detail={
              minted && t.mintTx ? (
                <a href={out ? explorerTx(to, t.mintTx) : buildTxExplorerUrl(network.chainId, t.mintTx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
                  {shortAddr(t.mintTx)} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : minted ? (
                (t.note ?? 'Minted')
              ) : t.state === 'ready' ? (
                (t.note ?? 'Waiting to be minted')
              ) : undefined
            }
          />
        </ol>
      )}
      {t.state === 'ready' && (
        <div className="mt-3 space-y-2">
          <Button variant="primary" className="w-full" disabled={cannotMintHere} loading={selfMint.busyId === t.id} onClick={() => void selfMint.mint(t)}>
            Mint on {to.label} from my wallet
          </Button>
          <p className="text-xs text-mute">
            {cannotMintHere
              ? `The passkey wallet works on Arc only. Connect an Ethereum wallet (MetaMask, Rabby, WalletConnect) to mint on ${to.label}; any wallet may submit it, the USDC can only go to ${shortAddr(t.recipient)}.`
              : out
                ? `This needs a little ${to.chain.nativeCurrency.symbol} in your wallet on ${to.label} for the network fee. Your funds are safe: Circle has signed the burn, and the USDC can only go to ${shortAddr(t.recipient)}.`
                : 'This needs a little USDC in your wallet on Arc for the network fee. Your funds are safe: Circle has signed the burn, and only your address can receive it.'}
          </p>
        </div>
      )}
    </li>
  )
}

/** A chain picked from a short menu: logo, name and a chevron. Escape and a click outside close it. */
function ChainSelect({ routes, value, onChange, label }: { routes: CctpRoute[]; value: CctpRoute; onChange: (id: string) => void; label: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label} chain: ${value.label}`}
        onClick={() => setOpen((v) => !v)}
        className="press inline-flex min-h-[44px] items-center gap-2 rounded-full bg-panel py-1 pl-2 pr-3 text-sm font-semibold shadow-card"
      >
        <ChainIcon chain={value.id} size={26} />
        <span>{shortName(value)}</span>
        <ChevronDown className={clsx('h-4 w-4 text-mute transition-transform duration-200', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && (
        <ul role="listbox" aria-label={`${label} chain`} className="absolute left-0 top-full z-30 mt-2 w-56 overflow-hidden rounded-2xl border border-line bg-panel p-1 shadow-[0_12px_40px_rgb(0_0_0/0.18)]">
          {routes.map((r) => (
            <li key={r.id} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={r.id === value.id}
                onClick={() => {
                  onChange(r.id)
                  setOpen(false)
                }}
                className={clsx('flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-sm font-medium hover:bg-raised', r.id === value.id && 'bg-raised')}
              >
                <ChainIcon chain={r.id} size={24} />
                <span className="flex-1">{r.label}</span>
                {r.id === value.id && <Check className="h-4 w-4 text-up" aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Arc is always one end of a transfer, so its side is a fixed pill instead of a menu. */
function ArcPill({ route }: { route: CctpRoute }) {
  return (
    <div className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-panel py-1 pl-2 pr-4 text-sm font-semibold shadow-card">
      <ChainIcon chain="arc" size={26} />
      <span>{route.label}</span>
    </div>
  )
}

/** The steps the wallet is asked to do, with the current one lit. Shown while a transfer is being sent. */
function RunSteps({ step, route, needsApprove }: { step: 'idle' | 'switch' | 'approve' | 'burn' | 'confirm'; route: CctpRoute; needsApprove: boolean }) {
  const all: { id: typeof step; label: string }[] = [
    { id: 'switch', label: `Switch to ${route.label}` },
    ...(needsApprove ? [{ id: 'approve' as const, label: 'Approve USDC' }] : []),
    { id: 'burn', label: 'Confirm the transfer' },
    { id: 'confirm', label: 'Burn confirms on chain' },
  ]
  const at = all.findIndex((s) => s.id === step)
  return (
    <ol aria-label="Transfer progress" className="space-y-1.5 rounded-2xl bg-raised/50 px-3.5 py-3">
      {all.map((s, i) => (
        <Step key={s.id} state={i < at ? 'done' : i === at ? 'active' : 'todo'} label={s.label} />
      ))}
    </ol>
  )
}

/** Shown in place of the Tactora fee when the bridge reports a fee of zero. */
function FreeBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-pill-up px-2.5 py-0.5 text-xs font-semibold text-up" data-testid="free-bridge-badge">
      <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
      0.00 Protocol Fee · Free Bridge
    </span>
  )
}

function Line({ label, value, strong }: { label: React.ReactNode; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5 text-[13px]">
      <span className="text-mute">{label}</span>
      <span className={clsx('num text-right', strong ? 'text-[15px] font-semibold text-ink' : 'font-medium')}>{value}</span>
    </div>
  )
}

export interface BridgeSelection {
  /** The other chain (the one that is not Arc). */
  route: CctpRoute
  speed: Speed
  dir: Direction
}

/**
 * Move USDC with Circle CCTP, both ways: from another chain to Arc, or from Arc to another chain. One panel used by the Bridge page and by
 * the quick-deposit drawer (which stays on deposits). A round button between the two chains swaps the direction. Every fee, and the amount
 * that arrives, is shown exactly before anything is signed, and once more in a confirmation before the wallet is asked.
 */
export function BridgePanel({ network, preset, compact, lockDirection, onSelect }: { network: NetworkConfig; preset?: { amount?: string; source?: string }; compact?: boolean; lockDirection?: boolean; onSelect?: (s: BridgeSelection) => void }) {
  const { address, isConnected, connector } = useAccount()
  const { gasless } = useSettings()
  const passkey = connector?.id === CIRCLE_CONNECTOR_ID
  const env = envOf(network.isTestnet)
  const routes = useMemo(() => routesFor(env), [env])
  const [sourceId, setSourceId] = useState<string>(() => {
    try {
      // A chain asked for by name (the Agent: "bridge from arbitrum") wins over the one used last time.
      const word = preset?.source?.toLowerCase()
      const named = word ? routes.find((r) => r.id === word || r.id.startsWith(`${word}`) || r.label.toLowerCase().startsWith(word)) : undefined
      if (named) return named.id
      const saved = localStorage.getItem(SOURCE_KEY)
      return routes.some((r) => r.id === saved) ? (saved as string) : routes[0].id
    } catch {
      return routes[0].id
    }
  })
  const [dirChoice, setDir] = useState<Direction>(() => {
    try {
      return preset?.source || lockDirection ? 'in' : localStorage.getItem(DIRECTION_KEY) === 'out' ? 'out' : 'in'
    } catch {
      return 'in'
    }
  })
  const dir: Direction = lockDirection ? 'in' : dirChoice
  // A different network (testnet or mainnet) has different chains: until one is picked again, the first of its list is used.
  const other = routes.find((r) => r.id === sourceId) ?? routes[0]
  const { from, to } = useMemo(() => endsOf(env, other, dir), [env, other, dir])
  const [amount, setAmount] = useState(preset?.amount ?? '')
  const [speedChoice, setSpeed] = useState<Speed>('fast')
  const [confirming, setConfirming] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  // A chain without Fast Transfer only has Standard, whatever was chosen before.
  const speed: Speed = from.fast ? speedChoice : 'standard'
  useEffect(() => {
    onSelect?.({ route: other, speed, dir })
  }, [onSelect, other, speed, dir])

  const sourceClient = usePublicClient({ chainId: from.chain.id })
  const wallet = useSourceWallet(from, address)
  const fees = useFastFee(env, from, to)
  const mintStatus = useRelayMint(network)
  const receiver = useBridgeReceiver(network)
  const runner = useBridgeRunner(network)
  const selfMint = useSelfMint(network)
  useTransferWatcher(network)
  const all = useTransfers()
  const mine = all.filter((t) => t.env === env && isMine(t, address))
  const inFlight = mine.filter((t) => t.state !== 'done' && t.state !== 'failed').length

  // A deposit to Arc goes through the receiver, whose fee is read live. A transfer out of Arc has no platform fee at all.
  const viaReceiver = dir === 'in'
  const platformBps = viaReceiver ? (receiver.data?.feeBps ?? 0) : 0
  const freeBridge = !viaReceiver || (!receiver.isLoading && !receiver.isError && platformBps === 0)
  const units = parseTokenAmount(amount, 6)
  const quote = units !== null ? quoteFor(from, speed, units, fees.data, platformBps) : null
  const balance = wallet.data?.usdc
  const native = wallet.data?.native
  const symbol = from.chain.nativeCurrency.symbol
  const bps = fees.data?.find((r) => r.finalityThreshold === 1000)?.minimumFee

  // Where the USDC lands: always the connected wallet, in both directions. There is no address to type, so a typo cannot send USDC to
  // an address nobody controls. A passkey wallet is a smart account that only exists on Arc, so it has no usable address on another chain.
  const recipient = address && isAddress(address) && !passkey ? (address as Address) : undefined

  let problem: string | null = null
  if (amount && units === null) problem = 'Enter a valid amount.'
  else if (units !== null && balance !== undefined && units > balance) problem = `You only have ${formatToken(balance, 6, 2)} USDC on ${from.label}.`
  else if (units !== null && speed === 'fast' && from.fast && !fees.isLoading && !quote) problem = fees.isError ? "Circle's fee could not be read, so there is no Fast quote. Use Standard, or try again." : 'This amount is too small for a Fast transfer.'
  else if (viaReceiver && receiver.isError) problem = 'The bridge fee could not be read from Arc. Try again in a moment.'
  // The passkey wallet cannot sign on another chain (so it cannot start a deposit), and it has no address there (so it cannot receive one).
  const blockedByPasskey = passkey
  const noGas = native !== undefined && native === 0n
  const ready = Boolean(isConnected && !blockedByPasskey && quote && !problem && recipient && !noGas && sourceClient && (!viaReceiver || !receiver.isLoading))

  const go = async () => {
    if (!quote || !sourceClient || !recipient) return
    setConfirming(false)
    const t = await runner.start({ from, to, quote, publicClient: sourceClient, via: viaReceiver ? receiver.data?.address : undefined, recipient, other })
    if (t) setAmount('')
  }

  const noun = dir === 'in' ? 'deposit' : 'transfer'
  const label =
    runner.step === 'switch'
      ? `Switch to ${from.label} in your wallet`
      : runner.step === 'approve'
        ? 'Approve USDC in your wallet'
        : runner.step === 'burn'
          ? `Confirm the ${noun} in your wallet`
          : runner.step === 'confirm'
            ? 'Waiting for the burn to confirm'
            : quote
              ? dir === 'in'
                ? `Deposit ${formatToken(quote.amount, 6, 2)} USDC`
                : `Send ${formatToken(quote.amount, 6, 2)} USDC to ${shortName(to)}`
              : 'Enter an amount'

  const flip = () => {
    const next: Direction = dir === 'in' ? 'out' : 'in'
    setDir(next)
    setAmount('')
    runner.clearError()
    try {
      localStorage.setItem(DIRECTION_KEY, next)
    } catch {
      /* only a convenience */
    }
  }
  const pickOther = (id: string) => {
    setSourceId(id)
    try {
      localStorage.setItem(SOURCE_KEY, id)
    } catch {
      /* the choice is only a convenience */
    }
  }

  const sideLabel = 'text-xs font-medium text-mute'
  const sidePanel = 'rounded-3xl bg-raised/50 px-3.5 py-3'

  return (
    <div className={clsx('flex flex-col gap-2.5', !compact && 'h-full')}>
      {!compact && (
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold leading-tight">Bridge</h1>
            <p className="text-[13px] text-mute">{lockDirection ? 'USDC from another chain to Arc' : 'USDC between Arc and other chains'}</p>
          </div>
          <button onClick={() => setListOpen(true)} className="press inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full bg-raised px-3.5 text-[13px] font-semibold hover:bg-raised/70">
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
            Transfers
            {inFlight > 0 && <span className="num grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1 text-[11px] text-accent-ink">{inFlight}</span>}
          </button>
        </div>
      )}

      <div className="relative flex flex-col gap-1.5" data-direction={dir}>
        {/* From */}
        <div className={sidePanel}>
          <div className="flex items-center justify-between gap-2">
            <span className={sideLabel}>From</span>
            {balance === undefined ? (
              isConnected ? <span className="num text-xs text-mute">...</span> : null
            ) : (
              <button type="button" onClick={() => setAmount(toInputString(balance, 6))} className="num text-xs text-mute hover:text-ink" aria-label="Use the whole balance">
                Balance {formatToken(balance, 6, 2)} · <span className="font-semibold text-ink">Max</span>
              </button>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3">
            {dir === 'in' ? <ChainSelect routes={routes} value={other} onChange={pickOther} label="From" /> : <ArcPill route={from} />}
            <label className="min-w-0 flex-1">
              <span className="sr-only">Amount</span>
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                inputMode="decimal"
                autoComplete="off"
                aria-label="Amount"
                aria-invalid={problem ? true : undefined}
                className="num min-h-[44px] w-full min-w-0 bg-transparent text-right text-[28px] font-medium leading-none text-ink outline-none placeholder:text-mute/40"
              />
            </label>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-mute">
              <TokenBase token={{ symbol: 'USDC' }} size={16} />
              USDC
            </span>
          </div>
          {problem && <p className="mt-1 text-right text-xs font-medium text-down">{problem}</p>}
        </div>

        {/* The loop button: swaps the two chains */}
        {!lockDirection && (
          <div className="pointer-events-none relative z-10 -my-[22px] flex justify-center">
            <button
              type="button"
              onClick={flip}
              disabled={runner.busy}
              aria-label={dir === 'in' ? 'Switch direction: send from Arc instead' : 'Switch direction: deposit to Arc instead'}
              title="Switch direction"
              className="press pointer-events-auto grid h-11 w-11 place-items-center rounded-full border-4 border-panel bg-accent text-accent-ink shadow-card transition-transform duration-300 hover:scale-105 disabled:opacity-50"
            >
              <ArrowDownUp className={clsx('h-4 w-4 transition-transform duration-300', dir === 'out' && 'rotate-180')} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* To */}
        <div className={sidePanel}>
          <div className="flex items-center justify-between gap-2">
            <span className={sideLabel}>To</span>
            <span className="num truncate text-xs text-mute">{address && !passkey ? `Your wallet ${shortAddr(address)}` : 'your wallet'}</span>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3">
            {dir === 'out' ? <ChainSelect routes={routes} value={other} onChange={pickOther} label="To" /> : <ArcPill route={to} />}
            <output aria-label="You receive" className={clsx('num min-w-0 flex-1 truncate text-right text-[28px] font-medium leading-none', quote ? 'text-ink' : 'text-mute/40')}>
              {quote ? formatToken(quote.receive, 6, 6) : '0.00'}
            </output>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-mute">
              <TokenBase token={{ symbol: 'USDC' }} size={16} />
              USDC
            </span>
          </div>
          {dir === 'out' && (
            <p className="mt-2 text-xs leading-snug text-mute" data-testid="bridge-recipient-note">
              {recipient ? (
                <>
                  Arrives at your connected wallet, <span className="num font-medium text-ink">{shortAddr(recipient)}</span>, on {to.label}.
                </>
              ) : (
                <>Arrives at your connected wallet on {to.label}. Connect a wallet to see its address.</>
              )}
            </p>
          )}
        </div>
      </div>

      <div>
        <Segmented
          className="w-full"
          value={speed}
          onChange={setSpeed}
          options={[
            { id: 'fast', label: 'Fast', disabled: !from.fast },
            { id: 'standard', label: 'Standard (free)' },
          ]}
        />
        {!from.fast && <p className="mt-1.5 px-1 text-xs text-mute">{from.label} has no Fast Transfer: its standard transfer is the quick one ({from.standardTime}).</p>}
      </div>

      <div className="rounded-2xl bg-raised/50 px-3.5 py-1.5">
        {fees.isLoading && from.fast && speed === 'fast' ? (
          <Skeleton className="my-1 h-[92px]" />
        ) : (
          <>
            <Line label={speed === 'fast' ? `Circle Fast fee${bps !== undefined ? ` (${(bps / 100).toFixed(3)}%)` : ''}` : 'Circle fee'} value={quote ? (quote.fee === 0n ? 'None' : `${formatToken(quote.fee, 6, 6)} USDC`) : '-'} />
            <Line label={receiver.data && viaReceiver && receiver.data.feeBps > 0 ? `Tactora fee (${(receiver.data.feeBps / 100).toFixed(2)}%)` : 'Tactora fee'} value={freeBridge ? <FreeBadge /> : quote ? (quote.platformFee === 0n ? 'None' : `${formatToken(quote.platformFee, 6, 6)} USDC`) : '-'} />
            <Line strong label={`You receive on ${shortName(to)}`} value={quote ? `${formatToken(quote.receive, 6, 6)} USDC` : '-'} />
            <Line label="Arrives in" value={quote ? quote.eta : speed === 'standard' ? from.standardTime : 'about 8 to 20 seconds'} />
          </>
        )}
      </div>

      {blockedByPasskey && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-raised/60 px-3 py-2 text-xs leading-snug">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <span>
            <span className="font-semibold">The passkey wallet works on Arc only.</span>{' '}
            {dir === 'in'
              ? `To deposit from ${from.label}, connect an Ethereum wallet (MetaMask, Rabby, WalletConnect). Your USDC then arrives at that wallet's address on Arc.`
              : `It has no address on ${to.label}, so USDC could not be received there. To send USDC out of Arc, connect an Ethereum wallet (MetaMask, Rabby, WalletConnect): it arrives at that wallet's own address on ${to.label}.`}
          </span>
        </p>
      )}
      {runner.busy && <RunSteps step={runner.step} route={from} needsApprove />}

      {noGas && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-raised/60 px-3 py-2 text-xs leading-snug">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <span>
            <span className="font-semibold">No {symbol} for the network fee</span> on {from.label}.
            {network.isTestnet && (
              <>
                {' '}
                Test funds: <a href="https://faucet.circle.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">faucet.circle.com</a>.
              </>
            )}
          </span>
        </p>
      )}

      <div className={clsx(!compact && 'mt-auto')}>
        {isConnected ? (
          <Button variant="primary" className="min-h-[48px] w-full" disabled={!ready || runner.busy} loading={runner.busy} onClick={() => setConfirming(true)}>
            {label}
          </Button>
        ) : (
          <ConnectWalletButton className="min-h-[48px] w-full text-sm" />
        )}
      </div>

      {compact && mine.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Your transfers</h3>
          <ul className="space-y-2">
            {mine.slice(0, 2).map((t) => (
              <TransferCard key={t.id} t={t} network={network} selfMint={selfMint} />
            ))}
          </ul>
        </div>
      )}
      <p className="sr-only">
        CCTP contracts on Arc: token messenger {ARC_CCTP[env].tokenMessenger}, message transmitter {ARC_CCTP[env].messageTransmitter}.
      </p>

      <Modal open={confirming && Boolean(quote)} onClose={() => setConfirming(false)} title={dir === 'in' ? 'Confirm deposit' : 'Confirm transfer'}>
        {quote && (
          <>
            <div className="flex items-center justify-center gap-3 rounded-2xl bg-raised/60 px-3 py-3 text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <ChainIcon chain={from.id} size={24} />
                {from.label}
              </span>
              <ArrowRight className="h-4 w-4 text-mute" aria-hidden="true" />
              <span className="inline-flex items-center gap-2">
                <ChainIcon chain={to.id} size={24} />
                {to.label}
              </span>
            </div>
            <div className="mt-3 divide-y divide-line text-sm">
              <ConfirmRow label="You send" value={`${formatToken(quote.amount, 6, 6)} USDC`} />
              <ConfirmRow label={`Circle ${quote.speed === 'fast' ? 'Fast ' : ''}fee`} value={quote.fee === 0n ? 'None' : `${formatToken(quote.fee, 6, 6)} USDC`} />
              <ConfirmRow label={`Tactora fee${quote.platformBps ? ` (${(quote.platformBps / 100).toFixed(2)}%)` : ''}`} value={quote.platformFee === 0n ? 'None' : `${formatToken(quote.platformFee, 6, 6)} USDC`} />
              <ConfirmRow strong label={`You receive on ${shortName(to)}`} value={`${formatToken(quote.receive, 6, 6)} USDC`} />
              <ConfirmRow label="Arrives in" value={quote.eta} />
              <ConfirmRow label="To" value={recipient ? shortAddr(recipient) : '-'} />
            </div>
            {!network.isTestnet && <p className="mt-3 rounded-xl bg-raised/60 px-3 py-2 text-xs leading-snug">{dir === 'in' ? 'This is real USDC. A burn cannot be undone, and the USDC arrives only at your own address on Arc.' : `This is real USDC. A burn cannot be undone, and the USDC arrives only at your connected wallet${recipient ? ` (${shortAddr(recipient)})` : ''} on ${to.label}.`}</p>}
            <p className="mt-3 text-xs text-mute">
              Your wallet will ask you to approve exactly this amount (only if needed) and then confirm the {noun}.{' '}
              {dir === 'in' ? (mintStatus.data?.enabled && gasless ? 'Tactora pays the network fee on Arc.' : 'The network fee on Arc is paid in USDC.') : `Finishing it on ${to.label} is a second step in your wallet, with that chain's network fee in ${to.chain.nativeCurrency.symbol}.`}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <Button className="min-h-[46px]" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button variant="primary" className="min-h-[46px]" onClick={() => void go()}>
                Confirm
              </Button>
            </div>
          </>
        )}
      </Modal>

      <Modal open={listOpen} onClose={() => setListOpen(false)} title="Your transfers" wide>
        {mine.length === 0 ? (
          <p className="py-6 text-center text-sm text-mute">No transfers yet. A transfer shows up here the moment you send it, and is saved in this browser.</p>
        ) : (
          <ul className="space-y-2.5">
            {mine.slice(0, 12).map((t) => (
              <TransferCard key={t.id} t={t} network={network} selfMint={selfMint} />
            ))}
          </ul>
        )}
      </Modal>
    </div>
  )
}

function ConfirmRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <span className="text-mute">{label}</span>
      <span className={clsx('num text-right', strong ? 'text-base font-semibold' : 'font-medium')}>{value}</span>
    </div>
  )
}

/** The three stages in plain words, with the live transfer (if any) lighting up its stage. Follows the direction. */
function Guide({ network, sel, active }: { network: NetworkConfig; sel: BridgeSelection | null; active: SavedTransfer | undefined }) {
  const { gasless } = useSettings()
  const mintStatus = useRelayMint(network)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active || active.state === 'done' || active.state === 'failed') return
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [active])
  const other = (active ? routeById(active.sourceId) : undefined) ?? sel?.route
  const speed = active?.speed ?? sel?.speed ?? 'fast'
  const dir: Direction = active ? (active.dir === 'out' ? 'out' : 'in') : (sel?.dir ?? 'in')
  if (!other) return null
  const { from, to } = endsOf(envOf(network.isTestnet), other, dir)
  const stage = !active ? -1 : active.state === 'burning' ? 0 : active.state === 'attesting' ? 1 : active.state === 'done' ? 3 : 2
  const arcPays = mintStatus.data?.enabled && gasless ? 'Tactora pays the network fee on Arc.' : 'The network fee on Arc is paid in USDC.'
  const steps = [
    { title: 'Burn', icon: Flame, text: dir === 'in' ? `Your USDC is burned on ${from.label}. You pay that chain's network fee, in ${from.chain.nativeCurrency.symbol}.` : `Your USDC is burned on ${from.label}. The network fee is paid in USDC.` },
    { title: 'Attest', icon: BadgeCheck, text: speed === 'fast' && from.fast ? 'Circle signs the burn in about 8 to 20 seconds.' : `Circle signs the burn. A standard transfer takes ${from.standardTime}.` },
    { title: 'Mint', icon: Sparkles, text: dir === 'in' ? `The same USDC is minted to your address on ${to.label}. ${arcPays}` : `The same USDC is minted on ${to.label} to your connected wallet's address. Your wallet submits it there and pays that chain's fee, in ${to.chain.nativeCurrency.symbol}.` },
  ]
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold leading-tight">How it works</h2>
          <p className="flex items-center gap-1.5 text-[13px] text-mute">
            {from.label}
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
            {to.label} with Circle CCTP
          </p>
        </div>
        {active && (
          <span className={clsx('num inline-flex min-h-[28px] shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold', active.state === 'done' ? 'bg-pill-up text-up' : active.state === 'failed' ? 'bg-pill-down text-down' : 'bg-raised')}>
            {active.state === 'done' ? 'Arrived' : active.state === 'failed' ? 'Failed' : (
              <>
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                {clock(seconds(active.startedAt))}
              </>
            )}
          </span>
        )}
      </div>

      <ol className="mt-5 space-y-0">
        {steps.map((st, i) => {
          const done = stage > i
          const now = stage === i
          const Icon = st.icon
          return (
            <li key={st.title} className="relative flex gap-3.5 pb-5 last:pb-0">
              {i < steps.length - 1 && <span aria-hidden="true" className={clsx('absolute left-[19px] top-10 h-[calc(100%-2.5rem)] w-px', done ? 'bg-ink' : 'bg-line')} />}
              <span className={clsx('relative z-10 grid h-10 w-10 shrink-0 place-items-center rounded-full', done ? 'bg-accent text-accent-ink' : now ? 'bg-panel text-ink shadow-card ring-2 ring-ink' : 'bg-raised text-mute')}>
                {done ? <Check className="h-4 w-4" aria-hidden="true" /> : now ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Icon className="h-4 w-4" aria-hidden="true" />}
              </span>
              <div className="min-w-0 pt-0.5">
                <div className="text-sm font-semibold">
                  {i + 1}. {st.title}
                </div>
                <p className="mt-0.5 text-[13px] leading-snug text-mute">{st.text}</p>
              </div>
            </li>
          )
        })}
      </ol>

      <div className="mt-auto grid gap-2 pt-5 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
        {[
          ['Native USDC', 'No pool and no wrapped token: the USDC you burn is the USDC you get.'],
          ['Every fee shown', 'Circle, Tactora and network fees are listed before you sign.'],
          ['Your wallet only', dir === 'in' ? 'The USDC can only arrive at your own wallet on Arc.' : `The USDC can only arrive at your own connected wallet on ${to.label}. There is no address to type.`],
        ].map(([t, d]) => (
          <div key={t} className="rounded-2xl bg-raised/60 px-3.5 py-3">
            <div className="text-[13px] font-semibold">{t}</div>
            <p className="mt-0.5 text-xs leading-snug text-mute">{d}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 px-1 text-xs text-mute">Not supported yet: Solana and other non-EVM chains, and tokens other than USDC.</p>
    </div>
  )
}

/**
 * The Bridge page: two cards side by side, the bridge on the left and the guide on the right, one screen with no footer. On a phone they
 * become two tabs of one screen. The guide follows the chosen chain, direction and speed, and lights up the stage of the transfer that is
 * under way.
 */
export function BridgePage({ network }: { network: NetworkConfig }) {
  const { address } = useAccount()
  const env = envOf(network.isTestnet)
  const all = useTransfers()
  const now = useNowSeconds(10_000)
  const [tab, setTab] = useState<'bridge' | 'guide'>('bridge')
  const [sel, setSel] = useState<BridgeSelection | null>(null)
  const mine = all.filter((t) => t.env === env && isMine(t, address))
  const active = mine.find((t) => t.state !== 'done' && t.state !== 'failed') ?? mine.find((t) => t.state === 'done' && now * 1000 - t.startedAt < 600_000)
  const card = 'min-h-0 flex-col overflow-y-auto rounded-[28px] bg-panel p-4 shadow-card [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:p-5'
  return (
    <div className="mx-auto flex h-full w-full max-w-[1040px] flex-col gap-3 py-1">
      <div className="lg:hidden">
        <Segmented
          className="w-full"
          value={tab}
          onChange={setTab}
          options={[
            { id: 'bridge', label: 'Bridge' },
            { id: 'guide', label: 'How it works' },
          ]}
        />
      </div>
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)]">
        <section aria-label="Bridge" className={clsx(card, tab === 'guide' ? 'hidden lg:flex' : 'flex')}>
          <BridgePanel network={network} onSelect={setSel} />
        </section>
        <section aria-label="How it works" className={clsx(card, tab === 'bridge' ? 'hidden lg:flex' : 'flex')}>
          <Guide network={network} sel={sel} active={active} />
        </section>
      </div>
    </div>
  )
}
