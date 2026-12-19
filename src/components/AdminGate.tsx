import { useEffect, useState } from 'react'
import { useAccount, useSignMessage } from 'wagmi'
import { useQuery } from '@tanstack/react-query'
import { networkByChainId, type NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { adminCall, useAdminCredential, usePlatformAdmin } from '@/trading/platform'
import { shortAddr } from '@/trading/format'
import { AdminDashboard } from './admin/Shell'
import { Button, Panel, Skeleton } from './ui'

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

/** Shown while the wallet reconnects or the server answers. It reveals nothing about the admin area. */
function Waiting() {
  return (
    <div className="mx-auto min-h-dvh max-w-3xl px-3 pt-10">
      <Skeleton className="h-64" />
    </div>
  )
}

/** One wallet signature (no transaction, no gas) turns an admin wallet into an 8 hour session. */
function SignInCard() {
  const { address, chainId } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const [, setCredential] = useAdminCredential()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const signIn = async () => {
    if (!address) return
    setBusy(true)
    setError(null)
    try {
      // The message names the site and the chain (EIP-4361). The chain is the wallet's own when it is one of Arc's, else the server's default.
      const chain = networkByChainId(chainId) ? `&chainId=${chainId}` : ''
      const c = await adminCall<{ message: string; nonce: string }>('', `/admin/auth/challenge?address=${address}${chain}`)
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
    <div className="mx-auto min-h-dvh max-w-md px-3 pt-16">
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

/**
 * The only way into the admin. A visitor who is not a connected platform admin is sent to the home page before any
 * admin screen is drawn (the server decides who is an admin; nothing here grants access). An admin who has not signed
 * in yet sees the sign-in card, and only a valid wallet session opens the panel.
 */
export function AdminGate({ network }: { network: NetworkConfig }) {
  const { address, isConnected, status } = useAccount()
  const { setPage } = useSettings()
  const [token, setCredential] = useAdminCredential()
  // wagmi stays "reconnecting" until it has tried every connector (WalletConnect included, which can take a long while to start),
  // even though the wallet that was used last is already back. Wait only while there is still no account to check.
  const waiting = (status === 'connecting' || status === 'reconnecting') && !address
  const [gaveUp, setGaveUp] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setGaveUp(true), 1500)
    return () => clearTimeout(t)
  }, [waiting])
  const reconnecting = waiting && !gaveUp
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
    <AdminDashboard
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
