import { passkeyErrorMessage } from './passkeyErrors'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAccount, useConfig, useConnect, useDisconnect, useSwitchChain, type Connector } from 'wagmi'
import { Check, ChevronRight, Copy, ExternalLink, Fingerprint, Loader2, Wallet } from 'lucide-react'
import { clsx } from 'clsx'
import { Modal, Notice } from '@/components/ui'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { shortAddr } from '@/trading/format'
import { useBalances } from '@/trading/hooks'
import { formatToken } from '@/trading/math'
import { NETWORKS } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { circleEnabled, requestPasskey, setSessionCredential, sponsorGas } from './circle'
import { CIRCLE_CONNECTOR_ID } from './circleConnector'

interface Dialog {
  open: () => void
}

const Ctx = createContext<Dialog>({ open: () => undefined })

/** Opens the wallet dialog from anywhere: the connect choices when disconnected, the account when connected. */
export function useConnectDialog(): Dialog {
  return useContext(Ctx)
}

const row = 'press flex min-h-[52px] w-full items-center gap-3 rounded-xl border border-line bg-panel px-3.5 text-left hover:bg-raised disabled:opacity-60'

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
  return (
    <button className={row} disabled={disabled} onClick={onPick}>
      {connector.icon ? <img src={connector.icon} alt="" className="h-7 w-7 shrink-0 rounded-md" /> : <Wallet className="h-7 w-7 shrink-0 rounded-md bg-raised p-1.5 text-mute" aria-hidden="true" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{generic ? 'Browser wallet' : connector.name}</span>
        <span className="block text-xs text-mute">{busy ? 'Check your wallet to approve' : generic ? 'The wallet in this browser' : 'Detected in this browser'}</span>
      </span>
      {!busy && <ChevronRight className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />}
    </button>
  )
}

function PasskeySection({ onDone }: { onDone: () => void }) {
  const { connectAsync, connectors } = useConnect()
  const { networkKey } = useSettings()
  const network = NETWORKS[networkKey]
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<'register' | 'login' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const supported = typeof window !== 'undefined' && 'PublicKeyCredential' in window

  const passkey = async (mode: 'register' | 'login') => {
    setError(null)
    if (mode === 'register' && name.trim().length < 2) {
      setError('Give the new wallet a name of at least two letters, for example your first name.')
      return
    }
    setBusy(mode)
    try {
      const credential = await requestPasskey(mode, name)
      setSessionCredential(credential)
      const connector = connectors.find((c) => c.id === CIRCLE_CONNECTOR_ID)
      if (!connector) throw new Error('The passkey wallet is not available.')
      await connectAsync({ connector, chainId: network.chainId })
      onDone()
    } catch (e) {
      setSessionCredential(null)
      // The full error (with Circle's code and reason) is in the console for the operator.
      console.error('[passkey wallet]', e)
      setError(passkeyErrorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  if (!circleEnabled) return null
  return (
    <div className="space-y-2">
      <button className={row} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Fingerprint className="h-7 w-7 shrink-0 rounded-md bg-raised p-1.5 text-mute" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Passkey</span>
          <span className="block text-xs text-mute">Fingerprint, Face ID or a security key. No extension, no seed phrase.</span>
        </span>
        <ChevronRight className={clsx('h-4 w-4 shrink-0 text-mute transition-transform', open && 'rotate-90')} aria-hidden="true" />
      </button>
      {open && (
        <div className="space-y-3 rounded-xl border border-line p-3.5">
          {network.isTestnet ? (
            sponsorGas(network.chainId) && <p className="text-xs text-mute">Network fees on testnet are paid for you.</p>
          ) : (
            <Notice tone="warn" title="Mainnet uses real funds">
              {sponsorGas(network.chainId) ? 'Network fees are sponsored by this site.' : 'This wallet pays network fees from its own USDC balance, so send a little USDC to its address first.'}
            </Notice>
          )}
          {!supported ? (
            <Notice tone="warn" title="Passkeys are not available here">
              This browser does not support passkeys. Use a current Chrome, Safari, Edge or Firefox over https.
            </Notice>
          ) : (
            <>
              <label className="block text-xs font-medium">
                Name for a new wallet
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={40}
                  autoComplete="username webauthn"
                  placeholder="for example: amina"
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-control bg-panel px-3 text-sm font-normal placeholder:text-mute"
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
          {error && (
            <Notice tone="error" title="Could not continue">
              {error}
            </Notice>
          )}
        </div>
      )}
    </div>
  )
}

/** Not connected: the wallets this browser has, the passkey option, and which network this is. */
function ConnectChoices({ onClose }: { onClose: () => void }) {
  const { connectAsync, connectors } = useConnect()
  const { networkKey } = useSettings()
  const network = NETWORKS[networkKey]
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Wallets that announced themselves (EIP-6963) carry a name and icon. The plain "injected" entry is only the fallback for a
  // browser with a wallet that did not announce itself, and it is hidden when a named wallet is present so nothing shows twice.
  const named = connectors.filter((c) => c.id !== CIRCLE_CONNECTOR_ID && c.id !== 'injected')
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

  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">Tactora is non-custodial. Your wallet signs every transaction and the app never holds your keys.</p>
      <div className="space-y-2">
        <h3 className="text-xs font-medium text-mute">Wallets</h3>
        {wallets.length > 0 ? (
          wallets.map((c) => <WalletRow key={c.uid} connector={c} busy={pending === c.uid} disabled={pending !== null} onPick={() => void pick(c)} />)
        ) : (
          <p className="rounded-xl border border-dashed border-control px-3.5 py-3 text-sm text-mute">No browser wallet found. Install MetaMask, Rabby or Coinbase Wallet{circleEnabled ? ', or use a passkey below' : ''}.</p>
        )}
        {error && (
          <p role="alert" className="text-xs font-medium text-down">
            {error}
          </p>
        )}
      </div>
      {circleEnabled && (
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-mute">No extension</h3>
          <PasskeySection onDone={onClose} />
        </div>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-line pt-3 text-xs text-mute">
        <NetworkBadge testnet={network.isTestnet} label={network.label} />
        <span>{network.isTestnet ? 'Test funds, no value' : 'Real funds'}</span>
      </div>
    </div>
  )
}

/** Connected: who, on which network, how much USDC, and how to leave. */
function AccountView({ onClose }: { onClose: () => void }) {
  const { address, connector, chainId } = useAccount()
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
    if (connector?.id === CIRCLE_CONNECTOR_ID) setSessionCredential(null)
    disconnect()
  }
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        {connector?.icon ? <img src={connector.icon} alt="" className="h-9 w-9 rounded-lg" /> : connector?.id === CIRCLE_CONNECTOR_ID ? <Fingerprint className="h-9 w-9 rounded-lg bg-raised p-2 text-mute" aria-hidden="true" /> : <Wallet className="h-9 w-9 rounded-lg bg-raised p-2 text-mute" aria-hidden="true" />}
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{connector?.id === 'injected' ? 'Browser wallet' : (connector?.name ?? 'Wallet')}</div>
          <div className="flex items-center gap-1.5 text-xs text-mute">
            <span className="h-1.5 w-1.5 rounded-full bg-up" aria-hidden="true" />
            Connected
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

function WalletDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { isConnected } = useAccount()
  return (
    <Modal open={open} onClose={onClose} title={isConnected ? 'Wallet' : 'Connect a wallet'} plain>
      {isConnected ? <AccountView onClose={onClose} /> : <ConnectChoices onClose={onClose} />}
    </Modal>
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
  return (
    <button
      onClick={dialog.open}
      aria-haspopup="dialog"
      className={clsx('press inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold', isConnected ? 'bg-panel text-ink shadow-card hover:bg-raised' : 'bg-accent text-accent-ink hover:opacity-90', className)}
    >
      {isConnected && <Wallet className="h-4 w-4 text-mute" aria-hidden="true" />}
      {isConnected && address ? shortAddr(address) : label}
    </button>
  )
}
