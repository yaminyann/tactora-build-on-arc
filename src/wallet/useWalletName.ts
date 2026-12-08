import { useAccount } from 'wagmi'
import { currentPasskeyName } from './circle'
import { CIRCLE_CONNECTOR_ID } from './circleConnector'

/** What to call the connected wallet: the name its owner gave a passkey wallet, or null (then the address is shown). */
export function useWalletName(): string | null {
  const { connector, address } = useAccount()
  if (!address || connector?.id !== CIRCLE_CONNECTOR_ID) return null
  return currentPasskeyName()
}
