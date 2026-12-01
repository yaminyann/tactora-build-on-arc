import { useEffect, useState } from 'react'
import { useAccount, useSignMessage } from 'wagmi'
import { useQuery } from '@tanstack/react-query'
import { LogOut } from 'lucide-react'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { adminCall, useAdminCredential, usePlatformAdmin } from '@/trading/platform'
import { shortAddr } from '@/trading/format'
import { Admin } from './Admin'
import { SystemSection } from './AdminSystem'
import { PlatformDashboard } from './Platform'
import { Button, Panel, Segmented, Skeleton } from './ui'

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

/** Shown while the wallet reconnects or the server answers. It reveals nothing about the admin area. */
function Waiting() {
  return <Skeleton className="mx-auto mt-6 h-64 max-w-3xl" />
}

/** One wallet signature (no transaction, no gas) turns an admin wallet into an 8 hour session. */
function SignInCard() {
  const { address } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const [, setCredential] = useAdminCredential()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const signIn = async () => {
    if (!address) return
    setBusy(true)
    setError(null)
    try {
      const c = await adminCall<{ message: string; nonce: string }>('', `/admin/auth/challenge?address=${address}`)
      const signature = await signMessageAsync({ message: c.message })
      const r = await adminCall<{ token: string }>('', '/admin/auth/login', { method: 'POST', body: JSON.stringify({ address, nonce: c.nonce, signature }) })
      setCredential(r.token)
    } catch (e) {
      const m = errText(e)
      setError(/reject|denied|cancel/i.test(m) ? 'You cancelled the signature request.' : m)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <Panel glass className="space-y-4 p-6">
        <h1 className="text-2xl font-semibold">Admin sign-in</h1>
        <p className="text-sm text-mute">
          Connected as <span className="num font-semibold text-ink">{shortAddr(address ?? '')}</span>. Sign one message to open the admin. It is not a transaction and costs nothing. The session lasts 8 hours.
        </p>
        <Button variant="primary" className="w-full" onClick={() => void signIn()} loading={busy}>
          Sign in with wallet
        </Button>
        {error && (
          <p className="text-xs font-semibold text-down" role="alert">
            {error}
          </p>
        )}
      </Panel>
    </div>
  )
}

type Tab = 'system' | 'contract' | 'platform'

function Shell({ network, token, address, onSignOut }: { network: NetworkConfig; token: string; address: string; onSignOut: () => void }) {
  const [tab, setTab] = useState<Tab>('system')
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Admin</h1>
          <p className="mt-1 text-xs text-mute">Signed in as {shortAddr(address)}. Every change to the contract is a transaction your wallet signs.</p>
        </div>
        <Button variant="ghost" onClick={onSignOut}>
          <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
        </Button>
      </div>
      <Segmented
        className="w-full sm:w-auto"
        value={tab}
        onChange={setTab}
        options={[
          { id: 'system', label: 'System' },
          { id: 'contract', label: 'Contract' },
          { id: 'platform', label: 'Platform' },
        ]}
      />
      {tab === 'system' && <SystemSection network={network} token={token} />}
      {tab === 'contract' && <Admin network={network} />}
      {tab === 'platform' && <PlatformDashboard token={token} onSignOut={onSignOut} network={network.key} />}
    </div>
  )
}

/**
 * The only way into the admin. A visitor who is not a connected platform admin is sent to the home page before any
 * admin screen is drawn (the server decides who is an admin; nothing here grants access). An admin who has not signed
 * in yet sees the sign-in card, and only a valid wallet session opens the panel.
 */
export function AdminGate({ network }: { network: NetworkConfig }) {
  const { address, isConnected, status } = useAccount()
  const { setPage } = useSettings()
  const [token, setCredential] = useAdminCredential()
  const reconnecting = status === 'connecting' || status === 'reconnecting'
  const admin = usePlatformAdmin(isConnected ? address : undefined)
  const isAdmin = admin.data?.admin === true

  const denied = !reconnecting && (!isConnected || admin.isError || (admin.isFetched && !isAdmin))
  useEffect(() => {
    if (denied) setPage('home', { replace: true })
  }, [denied, setPage])

  const session = useQuery({
    queryKey: ['admin-session', token],
    enabled: Boolean(token) && isAdmin,
    retry: false,
    staleTime: 30_000,
    queryFn: () => adminCall<{ kind: 'wallet' | 'token'; address: string | null }>(token, '/admin/session'),
  })

  // A credential the server no longer accepts, or one from another wallet, is dropped so the sign-in card shows.
  const wrongWallet = Boolean(session.data && session.data.kind === 'wallet' && address && session.data.address?.toLowerCase() !== address.toLowerCase())
  useEffect(() => {
    if ((session.isError || wrongWallet) && token) setCredential('')
  }, [session.isError, wrongWallet, token, setCredential])

  if (denied || reconnecting || admin.isLoading || !isAdmin) return <Waiting />
  if (!token) return <SignInCard />
  if (session.isLoading || !session.data || wrongWallet) return <Waiting />
  return (
    <Shell
      network={network}
      token={token}
      address={address ?? ''}
      onSignOut={() => {
        void adminCall(token, '/admin/auth/logout', { method: 'POST' }).catch(() => undefined)
        setCredential('')
      }}
    />
  )
}
