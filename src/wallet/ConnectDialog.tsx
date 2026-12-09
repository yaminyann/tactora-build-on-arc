import { passkeyErrorCode, passkeyErrorMessage } from './passkeyErrors'
import { reportWallet } from './report'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAccount, useConfig, useConnect, useDisconnect, useSwitchChain, type Connector } from 'wagmi'
import { Check, ChevronRight, Copy, ExternalLink, Fingerprint, Loader2, Wallet, X } from 'lucide-react'
import { clsx } from 'clsx'
import { Notice, Segmented } from '@/components/ui'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { shortAddr } from '@/trading/format'
import { useBalances } from '@/trading/hooks'
import { formatToken } from '@/trading/math'
import { NETWORKS } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { checkPasskeyDomain, circleEnabled, circleKeyMatchesChain, passkeyDomainMessage, type PasskeyDomainCheck, rememberPasskeyName, requestPasskey, setSessionCredential, sponsorGas } from './circle'
import { CIRCLE_CONNECTOR_ID } from './circleConnector'
import { useWalletName } from './useWalletName'
import { clearChatSession } from '@/trading/agent/chatStore'

interface Dialog {
  open: () => void
}

const Ctx = createContext<Dialog>({ open: () => undefined })

/** Opens the wallet dialog from anywhere: the connect choices when disconnected, the account when connected. */
export function useConnectDialog(): Dialog {
  return useContext(Ctx)
}

const row = 'press group flex min-h-[60px] w-full items-center gap-3.5 rounded-2xl border border-line bg-panel px-4 text-left transition-colors hover:border-control hover:bg-raised disabled:opacity-60'

/** The dialog's own buttons: small radius and a hairline, like the rows, instead of the app's pills. */
function Btn({ primary, loading, className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={clsx('press inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50', primary ? 'bg-accent text-accent-ink hover:opacity-90' : 'border border-line bg-panel hover:bg-raised', className)}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  )
}

function NetworkBadge({ testnet, label }: { testnet: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs font-medium">
      <span className={clsx('h-1.5 w-1.5 rounded-full', testnet ? 'bg-warn' : 'bg-up')} aria-hidden="true" />
      {label}
    </span>
  )
}

/** One browser wallet the page can see. A wallet that announced itself brings its own name and icon. */
function WalletRow({ connector, busy, disabled, onPick }: { connector: Connector; busy: boolean; disabled: boolean; onPick: () => void }) {
  const generic = connector.id === 'injected'
  const wcRow = connector.id === 'walletConnect'
  return (
    <button className={row} disabled={disabled} onClick={onPick}>
      {connector.icon ? <img src={connector.icon} alt="" className="h-9 w-9 shrink-0 rounded-xl" /> : <Wallet className="h-9 w-9 shrink-0 rounded-xl bg-raised p-2 text-mute" aria-hidden="true" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{generic ? 'Browser wallet' : wcRow ? 'WalletConnect' : connector.name}</span>
        <span className="block text-xs text-mute">{busy ? 'Check your wallet to approve' : generic ? 'The wallet in this browser' : wcRow ? 'Scan a QR code with a phone wallet' : 'Detected in this browser'}</span>
      </span>
      {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-mute" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0 text-mute transition-transform group-hover:translate-x-0.5" aria-hidden="true" />}
    </button>
  )
}

/** Create or sign in with a passkey. A panel of its own, always open: nobody has to find it behind a fold. */
function PasskeyPanel({ onDone }: { onDone: () => void }) {
  const { connectAsync, connectors } = useConnect()
  const { networkKey } = useSettings()
  const network = NETWORKS[networkKey]
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<'register' | 'login' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const supported = typeof window !== 'undefined' && 'PublicKeyCredential' in window
  const keyFits = circleKeyMatchesChain(network.chainId)
  // Asked once when the panel opens (read only): is this address allowed for the Client Key, and are its passkeys for this address?
  const [domain, setDomain] = useState<PasskeyDomainCheck | null>(null)
  useEffect(() => {
    let live = true
    void checkPasskeyDomain().then((r) => live && setDomain(r))
    return () => {
      live = false
    }
  }, [])
  const domainProblem = domain ? passkeyDomainMessage(domain) : null

  const passkey = async (mode: 'register' | 'login') => {
    setError(null)
    if (mode === 'register' && name.trim().length < 2) {
      setError('Give the new wallet a name of at least two letters, for example your first name.')
      return
    }
    setBusy(mode)
    const started = Date.now()
    try {
      const credential = await requestPasskey(mode, name)
      reportWallet({ connector: 'passkey', action: mode, ok: true, ms: Date.now() - started })
      // The name given at creation is what the app shows for this wallet from now on (this device remembers it).
      if (mode === 'register') rememberPasskeyName(credential.id, name.trim())
      setSessionCredential(credential)
      const connector = connectors.find((c) => c.id === CIRCLE_CONNECTOR_ID)
      if (!connector) throw new Error('The passkey wallet is not available.')
      await connectAsync({ connector, chainId: network.chainId })
      onDone()
    } catch (e) {
      setSessionCredential(null)
      // The full error (with Circle's code and reason) is in the console for the operator.
      console.error('[passkey wallet]', e)
      reportWallet({ connector: 'passkey', action: mode, ok: false, ms: Date.now() - started, error: passkeyErrorCode(e) })
      setError(passkeyErrorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-accent text-accent-ink">
          <Fingerprint className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold leading-tight">Passkey wallet</h3>
          <p className="text-xs text-mute">Fingerprint, Face ID or a security key. No extension, no seed phrase.</p>
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {!keyFits ? (
          <Notice tone="warn" title={network.isTestnet ? 'Passkeys need a test key on Testnet' : 'Passkeys are not set up for Mainnet yet'}>
            {network.isTestnet ? 'This site uses a live Circle key, which Circle accepts on Mainnet only.' : 'This site uses a Circle test key, which works on Testnet only. The operator must add a live Client Key for Mainnet. Switch to Testnet to use the passkey wallet now.'}
          </Notice>
        ) : domainProblem ? (
          <Notice tone="warn" title={domainProblem.title}>
            {domainProblem.body}
          </Notice>
        ) : !supported ? (
          <Notice tone="warn" title="Passkeys are not available here">
            This browser does not support passkeys. Use a current Chrome, Safari, Edge or Firefox over https.
          </Notice>
        ) : (
          <>
            <label className="block text-xs font-medium text-mute">
              Name for a new wallet
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                autoComplete="username webauthn"
                placeholder="for example: amina"
                className="mt-1.5 min-h-[48px] w-full rounded-2xl border border-control bg-panel px-4 text-sm font-normal text-ink placeholder:text-mute/70"
              />
            </label>
            <div className="grid gap-2 sm:grid-cols-2">
              <Btn primary disabled={busy !== null} loading={busy === 'register'} onClick={() => void passkey('register')}>
                Create wallet
              </Btn>
              <Btn disabled={busy !== null} loading={busy === 'login'} onClick={() => void passkey('login')}>
                Sign in
              </Btn>
            </div>
          </>
        )}
        {keyFits && (network.isTestnet ? (
          sponsorGas(network.chainId) && <p className="text-xs text-mute">Network fees on testnet are paid for you.</p>
        ) : (
          <p className="text-xs text-mute">{sponsorGas(network.chainId) ? 'Mainnet uses real funds. Network fees are sponsored by this site.' : 'Mainnet uses real funds. This wallet pays network fees from its own USDC balance, so send a little USDC to its address first.'}</p>
        ))}
        {error && (
          <Notice tone="error" title="Could not continue">
            {error}
          </Notice>
        )}
      </div>
    </div>
  )
}

/** Not connected: the wallets this browser has on the left, the passkey on the right (two tabs on a phone), and which network this is. */
function ConnectChoices({ onClose }: { onClose: () => void }) {
  const { connectAsync, connectors } = useConnect()
  const { networkKey } = useSettings()
  const network = NETWORKS[networkKey]
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'wallets' | 'passkey'>('wallets')

  // Wallets that announced themselves (EIP-6963) carry a name and icon. The plain "injected" entry is only the fallback for a
  // browser with a wallet that did not announce itself, and it is hidden when a named wallet is present so nothing shows twice.
  const named = connectors.filter((c) => c.id !== CIRCLE_CONNECTOR_ID && c.id !== 'injected' && c.id !== 'walletConnect')
  const wc = connectors.find((c) => c.id === 'walletConnect')
  const hasProvider = typeof window !== 'undefined' && Boolean((window as { ethereum?: unknown }).ethereum)
  const wallets = named.length > 0 ? named : connectors.filter((c) => c.id === 'injected' && hasProvider)

  const pick = async (c: Connector) => {
    setError(null)
    setPending(c.uid)
    try {
      try {
        await connectAsync({ connector: c, chainId: network.chainId })
      } catch (e) {
        // Some wallets cannot switch to the network while connecting. Connect anyway: the app asks to switch before a transaction.
        if (/reject|denied|cancel/i.test(String((e as Error)?.message ?? e))) throw e
        await connectAsync({ connector: c })
      }
      onClose()
    } catch (e) {
      const m = String((e as Error)?.message ?? e)
      setError(/reject|denied|cancel/i.test(m) ? 'The request was cancelled in your wallet.' : 'Could not connect. Unlock your wallet and try again.')
    } finally {
      setPending(null)
    }
  }

  const walletsPane = (
    <div className="flex h-full flex-col">
      <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-mute">Wallets</h3>
      <div className="space-y-2">
        {wallets.length > 0 ? (
          wallets.map((c) => <WalletRow key={c.uid} connector={c} busy={pending === c.uid} disabled={pending !== null} onPick={() => void pick(c)} />)
        ) : (
          <p className="rounded-2xl border border-dashed border-control px-4 py-3.5 text-sm text-mute">No browser wallet found. Install MetaMask, Rabby or Coinbase Wallet{wc ? ', scan a QR code with WalletConnect' : ''}{circleEnabled ? ', or use a passkey' : ''}.</p>
        )}
        {wc && <WalletRow connector={wc} busy={pending === wc.uid} disabled={pending !== null} onPick={() => void pick(wc)} />}
        {error && (
          <p role="alert" className="px-1 text-xs font-medium text-down">
            {error}
          </p>
        )}
      </div>
    </div>
  )

  return (
    <div>
      {circleEnabled && (
        <div className="px-5 pt-1 sm:hidden">
          <Segmented
            className="w-full"
            value={tab}
            onChange={setTab}
            options={[
              { id: 'wallets', label: 'Wallets' },
              { id: 'passkey', label: 'Passkey' },
            ]}
          />
        </div>
      )}
      <div className={clsx('grid gap-4 px-5 py-4 sm:px-6 sm:py-5', circleEnabled && 'sm:grid-cols-2 sm:gap-6')}>
        <div className={clsx(circleEnabled && tab === 'passkey' && 'hidden sm:block')}>{walletsPane}</div>
        {circleEnabled && (
          <div className={clsx('rounded-3xl bg-raised/60 p-4 sm:p-5', tab === 'wallets' && 'hidden sm:block')}>
            <PasskeyPanel onDone={onClose} />
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3 text-xs text-mute sm:px-6">
        <span>Non-custodial: your wallet signs every transaction.</span>
        <span className="flex shrink-0 items-center gap-2">
          <NetworkBadge testnet={network.isTestnet} label={network.label} />
          <span className="hidden sm:inline">{network.isTestnet ? 'Test funds, no value' : 'Real funds'}</span>
        </span>
      </div>
    </div>
  )
}

/** Connected: who, on which network, how much USDC, and how to leave. */
function AccountView({ onClose }: { onClose: () => void }) {
  const { address, connector, chainId } = useAccount()
  const walletName = useWalletName()
  const { disconnect } = useDisconnect()
  const { switchChain, isPending } = useSwitchChain()
  const config = useConfig()
  const { networkKey } = useSettings()
  const network = NETWORKS[networkKey]
  const balances = useBalances(network, address)
  const usdc = balances.data?.[network.quote.address.toLowerCase()]
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  if (!address) return null
  const wrong = chainId !== network.chainId
  const walletChain = config.chains.find((c) => c.id === chainId)?.name ?? (chainId ? `chain ${chainId}` : 'unknown')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      /* the address is on screen and can be selected by hand */
    }
  }
  const leave = () => {
    // Disconnecting also forgets the Agent sign-in of this wallet, so the next person on this browser has to prove it is theirs.
    clearChatSession(address)
    if (connector?.id === CIRCLE_CONNECTOR_ID) setSessionCredential(null)
    disconnect()
  }
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        {connector?.icon ? <img src={connector.icon} alt="" className="h-9 w-9 rounded-lg" /> : connector?.id === CIRCLE_CONNECTOR_ID ? <Fingerprint className="h-9 w-9 rounded-lg bg-raised p-2 text-mute" aria-hidden="true" /> : <Wallet className="h-9 w-9 rounded-lg bg-raised p-2 text-mute" aria-hidden="true" />}
        <div className="min-w-0">
          <div className="truncate text-sm font-medium" data-testid="wallet-name">{walletName ?? (connector?.id === 'injected' ? 'Browser wallet' : (connector?.name ?? 'Wallet'))}</div>
          <div className="flex items-center gap-1.5 text-xs text-mute">
            <span className="h-1.5 w-1.5 rounded-full bg-up" aria-hidden="true" />
            {walletName ? 'Passkey wallet · connected' : 'Connected'}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-line">
        <div className="flex items-center justify-between gap-2 px-3.5 py-3">
          <span className="num min-w-0 truncate text-sm font-medium" title={address}>
            {shortAddr(address)}
          </span>
          <div className="flex shrink-0 gap-1">
            <button onClick={() => void copy()} aria-label={copied ? 'Address copied' : 'Copy address'} className="press inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-mute hover:bg-raised hover:text-ink">
              {copied ? <Check className="h-3.5 w-3.5 text-up" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" aria-label="View on the explorer" className="press inline-flex min-h-[36px] items-center rounded-lg px-2 text-mute hover:bg-raised hover:text-ink">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-line px-3.5 py-3 text-sm">
          <span className="text-mute">USDC balance</span>
          <span className="num sensitive font-medium">{balances.isLoading ? '...' : `${formatToken(usdc ?? 0n, network.quote.decimals, 2)} USDC`}</span>
        </div>
        <div className="flex items-center justify-between border-t border-line px-3.5 py-3 text-sm">
          <span className="text-mute">Network</span>
          <NetworkBadge testnet={network.isTestnet} label={network.label} />
        </div>
      </div>

      {wrong && (
        <div className="space-y-2 rounded-xl border border-down/40 bg-pill-down/50 p-3.5">
          <p className="text-sm">
            Your wallet is on <span className="font-medium">{walletChain}</span>. Switch to {network.label} to trade.
          </p>
          <Btn primary className="w-full" loading={isPending} onClick={() => switchChain({ chainId: network.chainId })}>
            Switch to {network.label}
          </Btn>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Btn onClick={leave}>
          Use another wallet
        </Btn>
        <Btn
          onClick={() => {
            leave()
            onClose()
          }}
        >
          Disconnect
        </Btn>
      </div>
    </div>
  )
}

/**
 * The wallet window. Not connected it is wide (wallets on one side, the passkey on the other) so everything is on screen at once and
 * nothing scrolls; connected it is a narrow account card.
 */
function WalletDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { isConnected } = useAccount()
  const shell = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    shell.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      before?.focus?.()
    }
  }, [open, onClose])
  if (!open) return null
  const title = isConnected ? 'Wallet' : 'Connect a wallet'
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={onClose}>
      <div
        ref={shell}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        className={clsx('max-h-[94dvh] w-full overflow-y-auto rounded-t-[28px] border border-line bg-panel shadow-[0_24px_80px_rgb(0_0_0/0.28)] outline-none sm:rounded-[28px]', isConnected ? 'sm:max-w-[440px]' : circleEnabled ? 'sm:max-w-[840px]' : 'sm:max-w-[480px]')}
      >
        <div className="flex items-start justify-between gap-3 px-5 pb-1 pt-5 sm:px-6">
          <div>
            <h2 className="text-xl font-semibold leading-tight">{title}</h2>
            <p className="mt-0.5 text-[13px] text-mute">{isConnected ? 'Your account on Tactora' : 'Pick a wallet, or create a passkey wallet in one tap.'}</p>
          </div>
          <button aria-label="Close" onClick={onClose} className="press grid h-10 w-10 shrink-0 place-items-center rounded-full bg-raised text-mute hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>
        {isConnected ? (
          <div className="px-5 pb-5 pt-3 sm:px-6">
            <AccountView onClose={onClose} />
          </div>
        ) : (
          <ConnectChoices onClose={onClose} />
        )}
      </div>
    </div>
  )
}

export function ConnectDialogProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const openDialog = useCallback(() => setOpen(true), [])
  const value = useMemo(() => ({ open: openDialog }), [openDialog])
  return (
    <Ctx.Provider value={value}>
      {children}
      <WalletDialog open={open} onClose={() => setOpen(false)} />
    </Ctx.Provider>
  )
}

/** The one wallet button. Disconnected it offers the connect choices; connected it shows the address and opens the account. */
export function ConnectWalletButton({ className, label = 'Connect wallet' }: { className?: string; label?: string }) {
  const dialog = useConnectDialog()
  const { address, isConnected } = useAccount()
  const walletName = useWalletName()
  return (
    <button
      onClick={dialog.open}
      aria-haspopup="dialog"
      className={clsx('press inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold', isConnected ? 'bg-panel text-ink shadow-card hover:bg-raised' : 'bg-accent text-accent-ink hover:opacity-90', className)}
    >
      {isConnected && (walletName ? <Fingerprint className="h-4 w-4 text-mute" aria-hidden="true" /> : <Wallet className="h-4 w-4 text-mute" aria-hidden="true" />)}
      {isConnected && address ? (walletName ? <span className="max-w-[9rem] truncate" title={address} data-testid="wallet-button-name">{walletName}</span> : shortAddr(address)) : label}
    </button>
  )
}
