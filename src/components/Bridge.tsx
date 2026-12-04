import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { AlertTriangle, ArrowRight, BadgeCheck, Check, Circle, ExternalLink, Flame, ListChecks, Loader2, Sparkles, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { ARC_CCTP, envOf, quoteFor, routeById, routesFor, type CctpRoute, type SavedTransfer, type Speed } from '@/trading/cctp'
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

const shortName = (r: CctpRoute) => r.label.replace(/ (Sepolia|Mainnet)$/, '')

/** The source chain, one tap each: a row of chains with their logos. Left and right arrows move the choice, like any radio group. */
function ChainChips({ routes, value, onChange }: { routes: CctpRoute[]; value: CctpRoute; onChange: (id: string) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const move = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % routes.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i - 1 + routes.length) % routes.length : -1
    if (next < 0) return
    e.preventDefault()
    onChange(routes[next].id)
    refs.current[next]?.focus()
  }
  return (
    <div role="radiogroup" aria-label="From chain" className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${routes.length}, minmax(0, 1fr))` }}>
      {routes.map((r, i) => {
        const on = r.id === value.id
        return (
          <button
            key={r.id}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`From ${r.label}`}
            title={r.label}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(r.id)}
            onKeyDown={(e) => move(e, i)}
            className={clsx('press flex min-h-[50px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl px-1 text-[12px] font-semibold', on ? 'bg-panel shadow-card ring-2 ring-ink' : 'bg-raised hover:bg-raised/70')}
          >
            <ChainIcon chain={r.id} size={22} />
            <span className="max-w-full truncate">{shortName(r)}</span>
          </button>
        )
      })}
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

export interface BridgeSelection {
  route: CctpRoute
  speed: Speed
}

/**
 * Deposit USDC to Arc from another chain with Circle CCTP. It is one panel used by the Bridge page and by the quick-deposit drawer in the
 * trading terminal. Every fee, and the amount that arrives, is shown exactly before anything is signed, and once more in a confirmation
 * before the wallet is asked. Results and errors arrive as toasts; the list of transfers opens in a window.
 */
export function BridgePanel({ network, preset, compact, onSelect }: { network: NetworkConfig; preset?: { amount?: string; source?: string }; compact?: boolean; onSelect?: (s: BridgeSelection) => void }) {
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
  const [confirming, setConfirming] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  // A chain without Fast Transfer only has Standard, whatever was chosen before.
  const speed: Speed = route.fast ? speedChoice : 'standard'
  useEffect(() => {
    onSelect?.({ route, speed })
  }, [onSelect, route, speed])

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
  const inFlight = mine.filter((t) => t.state !== 'done' && t.state !== 'failed').length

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
    setConfirming(false)
    const t = await runner.start(route, quote, sourceClient, receiver.data?.address)
    if (t) setAmount('')
  }

  const label =
    runner.step === 'switch' ? `Switch to ${route.label} in your wallet` : runner.step === 'approve' ? 'Approve USDC in your wallet' : runner.step === 'burn' ? 'Confirm the deposit in your wallet' : runner.step === 'confirm' ? 'Waiting for the burn to confirm' : quote ? `Deposit ${formatToken(quote.amount, 6, 2)} USDC` : 'Enter an amount'

  return (
    <div className={clsx('flex flex-col gap-2', !compact && 'h-full')}>
      {!compact && (
        <div className="flex items-start justify-end gap-3 lg:justify-between">
          <div className="hidden lg:block">
            <h1 className="text-xl font-semibold leading-tight">Bridge</h1>
            <p className="text-[13px] text-mute">USDC from another chain to Arc</p>
          </div>
          <button onClick={() => setListOpen(true)} className="press inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full bg-raised px-3.5 text-[13px] font-semibold hover:bg-raised/70">
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
            Transfers
            {inFlight > 0 && <span className="num grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1 text-[11px] text-accent-ink">{inFlight}</span>}
          </button>
        </div>
      )}

      <div>
        <span className="mb-1 block px-1 text-xs text-mute">From</span>
        <ChainChips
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
      <div>
        <span className="mb-1 flex items-baseline justify-between gap-2 px-1 text-xs text-mute">
          <span>To</span>
          <span className="num truncate">{address ? shortAddr(address) : 'your wallet'}</span>
        </span>
        <div aria-label={`To: ${network.label}`} className="flex min-h-[44px] items-center gap-2.5 rounded-2xl bg-raised/50 px-3 text-sm font-semibold">
          <ChainIcon chain="arc" />
          <span className="min-w-0 truncate">{network.label}</span>
          <ArrowRight className="ml-auto h-3.5 w-3.5 shrink-0 text-mute" aria-hidden="true" />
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

      {noGas && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-raised/60 px-3 py-2 text-xs leading-snug">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <span>
            <span className="font-semibold">No {symbol} for the network fee</span> on {route.label}.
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

      <Modal open={confirming && Boolean(quote)} onClose={() => setConfirming(false)} title="Confirm deposit">
        {quote && (
          <>
            <div className="flex items-center justify-center gap-3 rounded-2xl bg-raised/60 px-3 py-3 text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <ChainIcon chain={route.id} size={24} />
                {route.label}
              </span>
              <ArrowRight className="h-4 w-4 text-mute" aria-hidden="true" />
              <span className="inline-flex items-center gap-2">
                <ChainIcon chain="arc" size={24} />
                {network.label}
              </span>
            </div>
            <div className="mt-3 divide-y divide-line text-sm">
              <ConfirmRow label="You send" value={`${formatToken(quote.amount, 6, 6)} USDC`} />
              <ConfirmRow label={`Circle ${quote.speed === 'fast' ? 'Fast ' : ''}fee`} value={quote.fee === 0n ? 'None' : `${formatToken(quote.fee, 6, 6)} USDC`} />
              <ConfirmRow label={`Tactora fee${quote.platformBps ? ` (${(quote.platformBps / 100).toFixed(2)}%)` : ''}`} value={quote.platformFee === 0n ? 'None' : `${formatToken(quote.platformFee, 6, 6)} USDC`} />
              <ConfirmRow strong label="You receive on Arc" value={`${formatToken(quote.receive, 6, 6)} USDC`} />
              <ConfirmRow label="Arrives in" value={quote.eta} />
              <ConfirmRow label="To" value={address ? shortAddr(address) : '-'} />
            </div>
            {!network.isTestnet && <p className="mt-3 rounded-xl bg-raised/60 px-3 py-2 text-xs leading-snug">This is real USDC. A burn cannot be undone, and the USDC arrives only at your own address on Arc.</p>}
            <p className="mt-3 text-xs text-mute">Your wallet will ask you to approve exactly this amount (only if needed) and then confirm the deposit. {mintStatus.data?.enabled && gasless ? 'Tactora pays the network fee on Arc.' : 'The network fee on Arc is paid in USDC.'}</p>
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
          <p className="py-6 text-center text-sm text-mute">No transfers yet. A deposit shows up here the moment you send it, and is saved in this browser.</p>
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

/** The three stages in plain words, with the live transfer (if any) lighting up its stage. */
function Guide({ network, sel, active }: { network: NetworkConfig; sel: BridgeSelection | null; active: SavedTransfer | undefined }) {
  const { gasless } = useSettings()
  const mintStatus = useRelayMint(network)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active || active.state === 'done' || active.state === 'failed') return
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [active])
  const route = (active ? routeById(active.sourceId) : undefined) ?? sel?.route
  const speed = active?.speed ?? sel?.speed ?? 'fast'
  if (!route) return null
  const stage = !active ? -1 : active.state === 'burning' ? 0 : active.state === 'attesting' ? 1 : active.state === 'done' ? 3 : 2
  const arcPays = mintStatus.data?.enabled && gasless ? 'Tactora pays the network fee on Arc.' : 'The network fee on Arc is paid in USDC.'
  const steps = [
    { title: 'Burn', icon: Flame, text: `Your USDC is burned on ${route.label}. You pay that chain's network fee, in ${route.chain.nativeCurrency.symbol}.` },
    { title: 'Attest', icon: BadgeCheck, text: speed === 'fast' && route.fast ? 'Circle signs the burn in about 8 to 20 seconds.' : `Circle signs the burn. A standard transfer takes ${route.standardTime}.` },
    { title: 'Mint', icon: Sparkles, text: `The same USDC is minted to your address on ${network.label}. ${arcPays}` },
  ]
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold leading-tight">How it works</h2>
          <p className="text-[13px] text-mute">{route.label} to {network.label} with Circle CCTP</p>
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
          ['Your address only', 'The USDC can only arrive at your own wallet on Arc.'],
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
 * The Bridge page: two cards side by side, the bridge on the left and the guide on the right, one screen with no page scroll and no
 * footer. On a phone they become two tabs of one screen. The guide follows the chosen chain and speed, and lights up the stage of the
 * transfer that is under way.
 */
export function BridgePage({ network }: { network: NetworkConfig }) {
  const { address } = useAccount()
  const env = envOf(network.isTestnet)
  const all = useTransfers()
  const now = useNowSeconds(10_000)
  const [tab, setTab] = useState<'bridge' | 'guide'>('bridge')
  const [sel, setSel] = useState<BridgeSelection | null>(null)
  const mine = all.filter((t) => t.env === env && (!address || t.recipient.toLowerCase() === address.toLowerCase()))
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
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,460px)_minmax(0,1fr)]">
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
