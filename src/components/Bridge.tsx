import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { AlertTriangle, ArrowRight, Check, ChevronDown, Circle, ExternalLink, Loader2, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { ARC_CCTP, envOf, quoteFor, routeById, routesFor, type CctpRoute, type SavedTransfer, type Speed } from '@/trading/cctp'
import { removeTransfer, useBridgeReceiver, useBridgeRunner, useFastFee, useRelayMint, useSelfMint, useSourceWallet, useTransferWatcher, useTransfers } from '@/trading/bridge'
import { shortAddr } from '@/trading/format'
import { formatToken, parseTokenAmount, toInputString } from '@/trading/math'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { ChainIcon } from './ChainIcon'
import { TokenBase } from './TokenIcon'
import { Button, Notice, Segmented, Skeleton } from './ui'

const SOURCE_KEY = 'tactora-bridge-source'

const explorerTx = (route: CctpRoute, hash: string) => `${route.chain.blockExplorers?.default.url ?? ''}/tx/${hash}`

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

/** One transfer from burn to mint, with the three stages named the way a trader thinks of them. */
function TransferCard({ t, network, selfMint }: { t: SavedTransfer; network: NetworkConfig; selfMint: ReturnType<typeof useSelfMint> }) {
  const route = routeById(t.sourceId)
  const [, tick] = useState(0)
  useEffect(() => {
    if (t.state === 'done' || t.state === 'failed') return
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [t.state])
  if (!route) return null
  const burning = t.state === 'burning'
  const attested = t.state === 'ready' || t.state === 'minting' || t.state === 'done'
  const minted = t.state === 'done'
  const failed = t.state === 'failed'
  const elapsed = clock(seconds(t.startedAt))
  return (
    <li className="rounded-2xl bg-raised/60 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <ChainIcon chain={route.id} size={18} />
          <span className="truncate">
            {formatToken(BigInt(t.receive), 6, 2)} USDC <span className="font-normal text-mute">from {route.label}</span>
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
              <a href={explorerTx(route, t.burnTx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
                {shortAddr(t.burnTx)} on {route.label} <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            }
          />
          <Step state={attested ? 'done' : burning ? 'todo' : 'active'} label="Circle attestation" detail={attested ? 'Signed by Circle' : t.speed === 'fast' ? 'Usually 8 to 20 seconds' : `Standard transfer: ${route.standardTime}`} />
          <Step
            state={minted ? 'done' : t.state === 'minting' ? 'active' : 'todo'}
            label="Minted on Arc"
            detail={
              minted && t.mintTx ? (
                <a href={buildTxExplorerUrl(network.chainId, t.mintTx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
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
          <Button variant="primary" className="w-full" loading={selfMint.busyId === t.id} onClick={() => void selfMint.mint(t)}>
            Mint on Arc from my wallet
          </Button>
          <p className="text-xs text-mute">This needs a little USDC in your wallet on Arc for the network fee. Your funds are safe: Circle has signed the burn, and only your address can receive it.</p>
        </div>
      )}
    </li>
  )
}

/** The source chain as a button that opens a short list with each chain's logo. Keyboard: Enter or Space opens, arrows move, Escape closes. */
function ChainPicker({ routes, value, onChange }: { routes: CctpRoute[]; value: CctpRoute; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  const move = (e: React.KeyboardEvent, i: number) => {
    const list = root.current?.querySelectorAll<HTMLElement>('[role=option]')
    if (!list) return
    if (e.key === 'ArrowDown') list[(i + 1) % list.length]?.focus()
    else if (e.key === 'ArrowUp') list[(i - 1 + list.length) % list.length]?.focus()
    else return
    e.preventDefault()
  }
  return (
    <div ref={root} className="relative min-w-0">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`From: ${value.label}. Choose a chain`}
        onClick={() => setOpen((o) => !o)}
        className="press flex min-h-[48px] w-full items-center gap-2 rounded-2xl bg-raised px-2.5 text-left text-sm font-semibold hover:bg-raised/70"
      >
        <ChainIcon chain={value.id} />
        <span className="min-w-0 flex-1 truncate">{value.label}</span>
        <ChevronDown className={clsx('h-4 w-4 shrink-0 text-mute transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && (
        <ul role="listbox" aria-label="From chain" className="absolute left-0 top-full z-30 mt-1.5 w-[min(260px,calc(100vw-2rem))] rounded-2xl bg-panel p-1 shadow-hard">
          {routes.map((r, i) => (
            <li key={r.id} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={r.id === value.id}
                autoFocus={r.id === value.id}
                onKeyDown={(e) => move(e, i)}
                onClick={() => {
                  onChange(r.id)
                  setOpen(false)
                }}
                className={clsx('flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm font-medium hover:bg-raised', r.id === value.id && 'bg-raised')}
              >
                <ChainIcon chain={r.id} />
                <span className="flex-1 truncate">{r.label}</span>
                {r.id === value.id && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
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

/**
 * Deposit USDC to Arc from another chain with Circle CCTP. It is one panel used by the Bridge page and by the quick-deposit drawer in the
 * trading terminal. Every fee, and the amount that arrives, is shown exactly before anything is signed.
 */
export function BridgePanel({ network, preset, compact }: { network: NetworkConfig; preset?: { amount?: string; source?: string }; compact?: boolean }) {
  const { address, isConnected } = useAccount()
  const { gasless } = useSettings()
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
  // A different network (testnet or mainnet) has different source chains: until one is picked again, the first of its list is used.
  const route = routes.find((r) => r.id === sourceId) ?? routes[0]
  const [amount, setAmount] = useState(preset?.amount ?? '')
  const [speedChoice, setSpeed] = useState<Speed>('fast')
  const [showAll, setShowAll] = useState(false)
  // A chain without Fast Transfer only has Standard, whatever was chosen before.
  const speed: Speed = route.fast ? speedChoice : 'standard'

  const sourceClient = usePublicClient({ chainId: route.chain.id })
  const wallet = useSourceWallet(route, address)
  const fees = useFastFee(env, route)
  const mintStatus = useRelayMint(network)
  const receiver = useBridgeReceiver(network)
  const runner = useBridgeRunner(network)
  const selfMint = useSelfMint(network)
  useTransferWatcher(network)
  const all = useTransfers()
  const mine = all.filter((t) => t.env === env && (!address || t.recipient.toLowerCase() === address.toLowerCase()))

  const platformBps = receiver.data?.feeBps ?? 0
  const units = parseTokenAmount(amount, 6)
  const quote = units !== null ? quoteFor(route, speed, units, fees.data, platformBps) : null
  const balance = wallet.data?.usdc
  const native = wallet.data?.native
  const symbol = route.chain.nativeCurrency.symbol
  const bps = fees.data?.find((r) => r.finalityThreshold === 1000)?.minimumFee

  let problem: string | null = null
  if (amount && units === null) problem = 'Enter a valid amount.'
  else if (units !== null && balance !== undefined && units > balance) problem = `You only have ${formatToken(balance, 6, 2)} USDC on ${route.label}.`
  else if (units !== null && speed === 'fast' && route.fast && !fees.isLoading && !quote) problem = fees.isError ? "Circle's fee could not be read, so there is no Fast quote. Use Standard, or try again." : 'This amount is too small for a Fast transfer.'
  else if (receiver.isError) problem = 'The bridge fee could not be read from Arc. Try again in a moment.'
  const noGas = native !== undefined && native === 0n
  const ready = Boolean(isConnected && quote && !problem && !noGas && sourceClient && !receiver.isLoading)

  const go = async () => {
    if (!quote || !sourceClient) return
    const t = await runner.start(route, quote, sourceClient, receiver.data?.address)
    if (t) setAmount('')
  }

  const label =
    runner.step === 'switch' ? `Switch to ${route.label} in your wallet` : runner.step === 'approve' ? 'Approve USDC in your wallet' : runner.step === 'burn' ? 'Confirm the deposit in your wallet' : runner.step === 'confirm' ? 'Waiting for the burn to confirm' : quote ? `Deposit ${formatToken(quote.amount, 6, 2)} USDC` : 'Enter an amount'

  const arcPays = mintStatus.data?.enabled && gasless ? 'paid by Tactora' : 'paid by you, in USDC'
  const shown = mine.slice(0, showAll ? 12 : compact ? 2 : 1)

  return (
    <div className="flex flex-col gap-2">
      {!network.isTestnet && (
        <Notice tone="warn" title="Real USDC">
          Check the chain and the amount. A burn cannot be undone, and the USDC arrives only at your own address on Arc.
        </Notice>
      )}

      <div className="grid grid-cols-[minmax(0,1.25fr)_auto_minmax(0,1fr)] items-end gap-1.5">
        <div className="min-w-0">
          <span className="mb-1 block px-1 text-xs text-mute">From</span>
          <ChainPicker
            routes={routes}
            value={route}
            onChange={(id) => {
              setSourceId(id)
              try {
                localStorage.setItem(SOURCE_KEY, id)
              } catch {
                /* the choice is only a convenience */
              }
            }}
          />
        </div>
        <span className="mb-3 grid h-7 w-7 place-items-center rounded-full bg-raised text-mute" aria-hidden="true">
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0">
          <span className="mb-1 flex items-baseline justify-between gap-2 px-1 text-xs text-mute">
            <span>To</span>
            <span className="num truncate">{address ? shortAddr(address) : 'your wallet'}</span>
          </span>
          <div aria-label={`To: ${network.label}`} className="flex min-h-[48px] items-center gap-2 rounded-2xl bg-raised/50 px-2.5 text-sm font-semibold">
            <ChainIcon chain="arc" />
            <span className="min-w-0 truncate">{network.label}</span>
          </div>
        </div>
      </div>

      <label className="block">
        <span className={clsx('block rounded-[20px] bg-raised/50 px-4 pb-2.5 pt-2.5 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[rgb(var(--ring))]', problem && 'ring-1 ring-down')}>
          <span className="flex items-center justify-between gap-2 text-xs text-mute">
            <span>Amount</span>
            {balance === undefined ? (
              isConnected ? <span className="num">...</span> : null
            ) : (
              <button type="button" onClick={() => setAmount(toInputString(balance, 6))} className="num hover:text-ink">
                Max {formatToken(balance, 6, 2)}
              </button>
            )}
          </span>
          <span className="flex items-center gap-2">
            <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" inputMode="decimal" autoComplete="off" aria-label="Amount" className="num min-h-[40px] w-full min-w-0 bg-transparent text-2xl font-medium leading-none text-ink outline-none placeholder:text-mute/50" />
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-ink">
              <TokenBase token={{ symbol: 'USDC' }} size={20} />
              USDC
            </span>
          </span>
          {problem && <span className="mt-0.5 block text-xs font-medium text-down">{problem}</span>}
        </span>
      </label>

      <div>
        <Segmented
          className="w-full"
          value={speed}
          onChange={setSpeed}
          options={[
            { id: 'fast', label: 'Fast', disabled: !route.fast },
            { id: 'standard', label: 'Standard (free)' },
          ]}
        />
        {!route.fast && <p className="mt-1.5 px-1 text-xs text-mute">{route.label} has no Fast Transfer: its standard transfer is the quick one ({route.standardTime}).</p>}
      </div>

      <div className="rounded-2xl bg-raised/50 px-3.5 py-2">
        {fees.isLoading && route.fast && speed === 'fast' ? (
          <Skeleton className="my-1 h-[104px]" />
        ) : (
          <>
            <Line label={speed === 'fast' ? `Circle Fast fee${bps !== undefined ? ` (${(bps / 100).toFixed(3)}%)` : ''}` : 'Circle fee'} value={quote ? (quote.fee === 0n ? 'None' : `${formatToken(quote.fee, 6, 6)} USDC`) : '-'} />
            <Line label={receiver.data ? `Tactora fee (${(receiver.data.feeBps / 100).toFixed(2)}%)` : 'Tactora fee'} value={quote ? (quote.platformFee === 0n ? 'None' : `${formatToken(quote.platformFee, 6, 6)} USDC`) : '-'} />
            <Line strong label="You receive on Arc" value={quote ? `${formatToken(quote.receive, 6, 6)} USDC` : '-'} />
            <Line label="Arrives in" value={quote ? quote.eta : speed === 'standard' ? route.standardTime : 'about 8 to 20 seconds'} />
          </>
        )}
      </div>
      <p className="px-1 text-xs leading-snug text-mute">
        Network fee on {route.label}: paid by you, in {symbol}. Network fee on Arc: {arcPays}.
      </p>

      {noGas && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-raised/60 px-3 py-2 text-xs leading-snug">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <span>
            <span className="font-semibold">No {symbol} for the network fee.</span> You need a little on {route.label} to send the approval and the deposit.
            {network.isTestnet && (
              <>
                {' '}
                Test funds: <a href="https://faucet.circle.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">faucet.circle.com</a>.
              </>
            )}
          </span>
        </p>
      )}
      {runner.error && (
        <Notice tone="error" title="The deposit did not go through">
          {runner.error}
        </Notice>
      )}
      {selfMint.error && (
        <Notice tone="error" title="Could not mint">
          {selfMint.error}
        </Notice>
      )}

      {isConnected ? (
        <Button variant="primary" className="min-h-[48px] w-full" disabled={!ready || runner.busy} loading={runner.busy} onClick={() => void go()}>
          {label}
        </Button>
      ) : (
        <ConnectWalletButton className="min-h-[48px] w-full text-sm" />
      )}

      {shown.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold">Your transfers</h3>
            {mine.length > shown.length || showAll ? (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="press rounded-full px-2 py-1 text-xs font-medium text-mute hover:text-ink">
                {showAll ? 'Show fewer' : `Show all (${mine.length})`}
              </button>
            ) : null}
          </div>
          <ul className="space-y-2">
            {shown.map((t) => (
              <TransferCard key={t.id} t={t} network={network} selfMint={selfMint} />
            ))}
          </ul>
        </div>
      )}
      <p className="px-1 text-xs leading-snug text-mute">
        Burned on {route.label}, minted on Arc by Circle CCTP: no pool, no wrapped token. Not supported yet: Solana and tokens other than USDC.
      </p>
      <p className="sr-only">
        CCTP contracts on Arc: token messenger {ARC_CCTP[env].tokenMessenger}, message transmitter {ARC_CCTP[env].messageTransmitter}.
      </p>
    </div>
  )
}

/** The Bridge page: one centred card that fits the window. Anything longer than the window (a list of transfers) scrolls inside the card. */
export function BridgePage({ network }: { network: NetworkConfig }) {
  return (
    <div className="mx-auto flex h-full w-full max-w-[460px] flex-col justify-center py-1">
      <section className="min-h-0 overflow-y-auto rounded-[28px] bg-panel p-4 shadow-card">
        <div className="mb-2.5 flex items-baseline justify-between gap-3">
          <h1 className="text-xl font-semibold leading-tight">Bridge</h1>
          <p className="text-[13px] text-mute">USDC from another chain to Arc</p>
        </div>
        <BridgePanel network={network} />
      </section>
    </div>
  )
}
