import { useEffect } from 'react'
import { useAccount } from 'wagmi'
import { CIRCLE_CONNECTOR_ID } from './circleConnector'

/**
 * Tells the backend, for the admin panel, which kind of wallet connected and whether the passkey steps worked. Only fixed words, the public
 * address and a time leave the browser: no error text, no credential, no name. A failed report is ignored, so this can never get in the
 * way of connecting.
 */
export type WalletKind = 'passkey' | 'injected' | 'walletconnect' | 'coinbase' | 'other'

export interface WalletReport {
  connector: WalletKind
  action: 'connected' | 'register' | 'login'
  ok?: boolean
  wallet?: string
  ms?: number
  error?: string
}

export function reportWallet(r: WalletReport): void {
  try {
    void fetch('/api/wallet/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r), keepalive: true }).catch(() => undefined)
  } catch {
    /* the report is optional */
  }
}

/** A wagmi connector id to the kind the admin panel counts. */
export function walletKindOf(connectorId: string | undefined, connectorType?: string): WalletKind {
  if (connectorId === CIRCLE_CONNECTOR_ID) return 'passkey'
  const id = (connectorId ?? '').toLowerCase()
  if (id.includes('walletconnect')) return 'walletconnect'
  if (id.includes('coinbase')) return 'coinbase'
  if (connectorType === 'injected' || id === 'injected' || id.includes('metamask') || id.includes('rabby') || /^[a-z]+(\.[a-z]+)+$/.test(id)) return 'injected'
  return 'other'
}

/** Once per browser tab and wallet: reports "connected" when a wallet connects (a page reload does not count again). */
export function useReportWalletConnected(): void {
  const { address, isConnected, connector } = useAccount()
  useEffect(() => {
    if (!isConnected || !address || !connector) return
    const key = `tactora-wallet-reported:${address.toLowerCase()}`
    try {
      if (sessionStorage.getItem(key)) return
      sessionStorage.setItem(key, '1')
    } catch {
      /* storage blocked: report once per page load instead */
    }
    reportWallet({ connector: walletKindOf(connector.id, connector.type), action: 'connected', wallet: address })
  }, [isConnected, address, connector])
}
