import { useEffect, useMemo, useState } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { Check, Circle, ExternalLink, Loader2, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { ARC_CCTP, envOf, quoteFor, routeById, routesFor, type CctpRoute, type SavedTransfer, type Speed } from '@/trading/cctp'
import { removeTransfer, useBridgeRunner, useFastFee, useRelayMint, useSelfMint, useSourceWallet, useTransferWatcher, useTransfers } from '@/trading/bridge'
import { shortAddr } from '@/trading/format'
import { formatToken, parseTokenAmount, toInputString } from '@/trading/math'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { Button, Field, Notice, Panel, Row, Segmented, Skeleton } from './ui'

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
  const attested = t.state === 'ready' || t.state === 'minting' || t.state === 'done'
  const minted = t.state === 'done'
  const elapsed = clock(seconds(t.startedAt))
  return (
    <li className="rounded-xl border border-line p-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0 text-sm font-semibold">
          {formatToken(BigInt(t.receive), 6, 2)} USDC <span className="font-normal text-mute">from {route.label}</span>
        </div>
        {minted ? (
          <button onClick={() => removeTransfer(t.id)} aria-label="Remove from this list" className="press grid h-8 w-8 place-items-center rounded-lg text-mute hover:bg-raised hover:text-ink">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : (
          <span className="num text-xs text-mute">{elapsed}</span>
        )}
      </div>
      <ol className="space-y-2">
        <Step
          state="done"
          label="Burn confirmed"
          detail={
            <a href={explorerTx(route, t.burnTx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
              {shortAddr(t.burnTx)} on {route.label} <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          }
        />
        <Step state={attested ? 'done' : 'active'} label="Circle attestation" detail={attested ? 'Signed by Circle' : t.speed === 'fast' ? 'Usually 8 to 20 seconds' : `Standard transfer: ${route.standardTime}`} />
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

/**
 * Deposit USDC to Arc from another chain with Circle CCTP. It is one panel used by the Bridge page and by the quick-deposit drawer in the
 * trading terminal. The amount that arrives is shown exactly before anything is signed.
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
  // A chain without Fast Transfer only has Standard, whatever was chosen before.
  const speed: Speed = route.fast ? speedChoice : 'standard'

  const sourceClient = usePublicClient({ chainId: route.chain.id })
  const wallet = useSourceWallet(route, address)
  const fees = useFastFee(env, route)
  const mintStatus = useRelayMint(network)
  const runner = useBridgeRunner(network)
  const selfMint = useSelfMint(network)
  useTransferWatcher(network)
  const all = useTransfers()
  const mine = all.filter((t) => t.env === env && (!address || t.recipient.toLowerCase() === address.toLowerCase()))

  const units = parseTokenAmount(amount, 6)
  const quote = units !== null ? quoteFor(route, speed, units, fees.data) : null
  const balance = wallet.data?.usdc
  const native = wallet.data?.native
  const symbol = route.chain.nativeCurrency.symbol
  const bps = fees.data?.find((r) => r.finalityThreshold === 1000)?.minimumFee

  let problem: string | null = null
  if (amount && units === null) problem = 'Enter a valid amount.'
  else if (units !== null && balance !== undefined && units > balance) problem = `You only have ${formatToken(balance, 6, 2)} USDC on ${route.label}.`
  else if (units !== null && speed === 'fast' && route.fast && !fees.isLoading && !quote) problem = fees.isError ? "Circle's fee could not be read, so there is no Fast quote. Use Standard, or try again." : 'This amount is too small for a Fast transfer.'
  const noGas = native !== undefined && native === 0n
  const ready = Boolean(isConnected && quote && !problem && !noGas && sourceClient)

  const go = async () => {
    if (!quote || !sourceClient) return
    const t = await runner.start(route, quote, sourceClient)
    if (t) setAmount('')
  }

  const label =
    runner.step === 'switch' ? `Switch to ${route.label} in your wallet` : runner.step === 'approve' ? 'Approve USDC in your wallet' : runner.step === 'burn' ? 'Confirm the deposit in your wallet' : runner.step === 'confirm' ? 'Waiting for the burn to confirm' : quote ? `Deposit ${formatToken(quote.amount, 6, 2)} USDC` : 'Enter an amount'

  return (
    <div className="space-y-4">
      {!network.isTestnet && (
        <Notice tone="warn" title="Real USDC">
          Check the chain and the amount. A burn cannot be undone, and the USDC arrives only at your own address on Arc.
        </Notice>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs text-mute">From</span>
          <select
            value={sourceId}
            onChange={(e) => {
              setSourceId(e.target.value)
              try {
                localStorage.setItem(SOURCE_KEY, e.target.value)
              } catch {
                /* the choice is only a convenience */
              }
            }}
            className="min-h-[48px] w-full rounded-xl border border-line bg-panel px-3 text-sm font-medium"
          >
            {routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <div>
          <span className="mb-1 block text-xs text-mute">To</span>
          <div className="flex min-h-[48px] items-center justify-between gap-2 rounded-xl border border-line bg-raised/50 px-3 text-sm font-medium">
            <span>{network.label}</span>
            <span className="num text-xs text-mute">{address ? shortAddr(address) : 'your wallet'}</span>
          </div>
        </div>
      </div>

      <Field
        label="Amount"
        placeholder="0.00"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        error={problem}
        right="USDC"
        hint={
          balance === undefined ? (isConnected ? '...' : undefined) : (
            <button type="button" onClick={() => setAmount(toInputString(balance, 6))} className="num hover:text-ink">
              Max {formatToken(balance, 6, 2)}
            </button>
          )
        }
      />

      <div>
        <div className="mb-1 text-xs text-mute">Speed</div>
        <Segmented
          className="w-full"
          value={speed}
          onChange={setSpeed}
          options={[
            { id: 'fast', label: 'Fast', disabled: !route.fast },
            { id: 'standard', label: 'Standard (free)' },
          ]}
        />
        {!route.fast && <p className="mt-1.5 text-xs text-mute">{route.label} has no Fast Transfer: its standard transfer is the quick one ({route.standardTime}).</p>}
      </div>

      <div className="rounded-xl border border-line px-3.5 py-2">
        {fees.isLoading && route.fast && speed === 'fast' ? (
          <Skeleton className="my-2 h-20" />
        ) : (
          <>
            <Row label="You send" value={quote ? `${formatToken(quote.amount, 6, 6)} USDC` : '-'} />
            <Row label={speed === 'fast' ? `Circle Fast fee${bps !== undefined ? ` (${(bps / 100).toFixed(3)}%)` : ''}` : 'Circle fee'} value={quote ? (quote.fee === 0n ? 'None' : `${formatToken(quote.fee, 6, 6)} USDC`) : '-'} />
            <Row label="You receive on Arc" value={quote ? <span className="text-ink">{formatToken(quote.receive, 6, 6)} USDC</span> : '-'} />
            <Row label="Arrives in" value={quote ? quote.eta : speed === 'standard' ? route.standardTime : 'about 8 to 20 seconds'} tone="mute" />
            <Row label={`Network fee on ${route.label}`} value={`paid by you, in ${symbol}`} tone="mute" />
            <Row label="Network fee on Arc" value={mintStatus.data?.enabled && gasless ? 'paid by Tactora' : 'paid by you, in USDC'} tone="mute" />
          </>
        )}
      </div>
      <p className="text-xs text-mute">
        Native USDC is burned on {route.label} and minted on Arc by Circle&apos;s CCTP. There is no pool, no wrapped token and no price: you receive exactly the amount above. Fast Transfer costs a small fee set by Circle; Standard costs nothing.
      </p>

      {noGas && (
        <Notice tone="warn" title={`No ${symbol} for the network fee`}>
          Your wallet holds no {symbol} on {route.label}. You need a little to send the approval and the deposit.
          {network.isTestnet && (
            <>
              {' '}
              Test funds: <a href="https://faucet.circle.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">faucet.circle.com</a>.
            </>
          )}
        </Notice>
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
        <Button variant="primary" className="w-full" disabled={!ready || runner.busy} loading={runner.busy} onClick={() => void go()}>
          {label}
        </Button>
      ) : (
        <ConnectWalletButton className="min-h-[48px] w-full text-sm" />
      )}

      {mine.length > 0 && (
        <div className={clsx(!compact && 'pt-2')}>
          <h3 className="mb-2 text-sm font-semibold">Your transfers</h3>
          <ul className="space-y-2.5">
            {mine.slice(0, compact ? 3 : 8).map((t) => (
              <TransferCard key={t.id} t={t} network={network} selfMint={selfMint} />
            ))}
          </ul>
          <p className="mt-2 text-xs text-mute">Transfers are saved in this browser, so closing the page does not lose track of one.</p>
        </div>
      )}
      <p className="sr-only">
        CCTP contracts on Arc: token messenger {ARC_CCTP[env].tokenMessenger}, message transmitter {ARC_CCTP[env].messageTransmitter}.
      </p>
    </div>
  )
}

/** The Bridge page: the panel in a quiet column, with the three facts a trader needs next to it. */
export function BridgePage({ network }: { network: NetworkConfig }) {
  const { setPage } = useSettings()
  return (
    <div className="mx-auto grid w-full max-w-5xl gap-5 pt-4 lg:grid-cols-[minmax(0,520px)_minmax(0,1fr)] lg:pt-8">
      <Panel className="p-5 sm:p-6">
        <h1 className="mb-1 text-2xl font-semibold">Deposit USDC to Arc</h1>
        <p className="mb-5 text-sm text-mute">Bring USDC from another chain with Circle CCTP. It arrives as native USDC on Arc, ready to trade.</p>
        <BridgePanel network={network} />
      </Panel>
      <aside className="space-y-4 text-sm">
        <section className="rounded-2xl border border-line bg-panel/70 p-5">
          <h2 className="mb-3 text-sm font-semibold">How it works</h2>
          <ol className="space-y-3 text-mute">
            <li>
              <span className="font-medium text-ink">1. Burn.</span> Your USDC is burned on the source chain. You pay that chain&apos;s network fee.
            </li>
            <li>
              <span className="font-medium text-ink">2. Attest.</span> Circle signs the burn: about 8 to 20 seconds on Fast, 15 to 20 minutes on Standard.
            </li>
            <li>
              <span className="font-medium text-ink">3. Mint.</span> The same amount is minted to your address on Arc. Tactora sends this step for you when it can, so you do not need USDC on Arc first.
            </li>
          </ol>
        </section>
        <section className="rounded-2xl border border-line bg-panel/70 p-5">
          <h2 className="mb-2 text-sm font-semibold">What it does not do</h2>
          <p className="text-mute">Wallets on Solana and other non-EVM chains, and tokens other than USDC, are not supported here yet.</p>
        </section>
        <button onClick={() => setPage('trade')} className="press min-h-[44px] rounded-xl border border-line bg-panel px-4 text-sm font-medium hover:bg-raised">
          Back to trading
        </button>
      </aside>
    </div>
  )
}
