import { useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAccount, usePublicClient, useSignTypedData, useSwitchChain } from 'wagmi'
import { toast } from 'sonner'
import { erc20Abi, type Address } from 'viem'
import {
  approvalFor,
  CANCEL_DOMAIN,
  CANCEL_TYPES,
  cancelLimitOrder,
  expiryAt,
  KYBER_CHAIN_ID,
  KYBER_LIMIT_ORDER,
  KyberLimitError,
  kyberLimitApi,
  limitOrderAbi,
  ORDER_DOMAIN,
  ORDER_TYPES,
  submitLimitOrder,
  type KyberOrder,
} from './kyberLimit'
import type { NetworkConfig, TokenInfo } from './networks'
import { parseOnchainError, useTx } from './tx'

const api = kyberLimitApi()
const KEY = 'kyber-limit'

/** The wallet's KyberSwap limit orders: the open ones (with those being cancelled), or the finished ones. */
export function useKyberOrders(network: NetworkConfig, maker: Address | undefined, which: 'open' | 'closed') {
  return useQuery({
    queryKey: [KEY, which, maker],
    enabled: network.chainId === KYBER_CHAIN_ID && Boolean(maker),
    refetchInterval: which === 'open' ? 30_000 : 120_000,
    staleTime: 15_000,
    queryFn: async (): Promise<KyberOrder[]> => {
      if (!maker) return []
      if (which === 'closed') return api.orders(maker, 'closed')
      const [active, cancelling] = await Promise.all([api.orders(maker, 'active'), api.orders(maker, 'cancelling')])
      const byId = new Map([...active, ...cancelling].map((o) => [o.id, o]))
      return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt)
    },
  })
}

/** What the open orders that sell `token` still have to sell. */
export function useOpenMaking(network: NetworkConfig, maker: Address | undefined, token: Address) {
  const open = useKyberOrders(network, maker, 'open')
  return useMemo(
    () => (open.data ?? []).filter((o) => o.makerAsset.toLowerCase() === token.toLowerCase()).reduce((sum, o) => sum + (o.makingAmount - o.filledMakingAmount), 0n),
    [open.data, token],
  )
}

/** Wallet on Arc before anything is signed or sent. */
function useOnArc() {
  const { chainId } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  return async () => {
    if (chainId !== KYBER_CHAIN_ID) await switchChainAsync({ chainId: KYBER_CHAIN_ID })
  }
}

/** Errors in words: our own checks as they are, wallet and chain errors in plain language. A refused signature says nothing. */
function report(label: string, e: unknown) {
  const msg = e instanceof KyberLimitError ? e.message : parseOnchainError(e)
  if (msg !== 'Transaction cancelled.') toast.error(`${label} failed`, { description: msg })
}

export interface PlaceOrder {
  pay: TokenInfo
  get: TokenInfo
  makingAmount: bigint
  takingAmount: bigint
  expiryDays: number
  balance: bigint
}

/** Approves (only as far as needed), has the order built, checks it, signs it and posts it. */
export function usePlaceKyberOrder(network: NetworkConfig, maker: Address | undefined) {
  const client = usePublicClient({ chainId: KYBER_CHAIN_ID })
  const tx = useTx(network)
  const onArc = useOnArc()
  const qc = useQueryClient()
  const { signTypedDataAsync } = useSignTypedData()
  const [step, setStep] = useState<'idle' | 'approve' | 'action'>('idle')
  const [phase, setPhase] = useState<'idle' | 'wallet' | 'confirming'>('idle')
  const running = useRef(false)

  const place = async (p: PlaceOrder): Promise<boolean> => {
    // A second tap while the first is running is ignored, so one click never makes two orders.
    if (running.current || !maker || !client || network.chainId !== KYBER_CHAIN_ID) return false
    running.current = true
    try {
      await onArc()
      const [open, allowance, nonce] = await Promise.all([
        api.activeMakingAmount(maker, p.pay.address),
        client.readContract({ address: p.pay.address, abi: erc20Abi, functionName: 'allowance', args: [maker, KYBER_LIMIT_ORDER] }),
        client.readContract({ address: KYBER_LIMIT_ORDER, abi: limitOrderAbi, functionName: 'nonce', args: [maker] }),
      ])
      const needed = approvalFor(p.makingAmount, open, p.balance)
      const approving = allowance < needed
      setStep(approving ? 'approve' : 'action')
      const intent = { maker, makerAsset: p.pay.address, takerAsset: p.get.address, makingAmount: p.makingAmount, takingAmount: p.takingAmount, expiredAt: expiryAt(p.expiryDays) }
      const id = await submitLimitOrder(intent, {
        api,
        nonce,
        approve: async () => {
          if (approving) {
            try {
              await tx.write(`Approve ${p.pay.symbol}`, { address: p.pay.address, abi: erc20Abi, functionName: 'approve', args: [KYBER_LIMIT_ORDER, needed] })
            } catch {
              return false // Already reported by the transaction itself.
            }
          }
          setStep('action')
          setPhase('wallet')
          return true
        },
        sign: async (message) => {
          const signature = await signTypedDataAsync({ account: maker, domain: ORDER_DOMAIN, types: ORDER_TYPES, primaryType: 'Order', message })
          setPhase('confirming')
          return signature
        },
      })
      if (id === null) return false
      toast.success('Limit order placed on KyberSwap')
      void qc.invalidateQueries({ queryKey: [KEY] })
      void qc.invalidateQueries({ queryKey: ['allowance'] })
      return true
    } catch (e) {
      report('Limit order', e)
      return false
    } finally {
      running.current = false
      setStep('idle')
      setPhase('idle')
    }
  }

  return { place, step, phase: step === 'approve' ? tx.phase : phase }
}

/** Cancel one order with a free signature, or all of them with one transaction. */
export function useCancelKyberOrders(network: NetworkConfig, maker: Address | undefined) {
  const tx = useTx(network)
  const onArc = useOnArc()
  const qc = useQueryClient()
  const { signTypedDataAsync } = useSignTypedData()
  const [busy, setBusy] = useState<number | 'all' | null>(null)

  const cancel = async (orderId: number) => {
    if (!maker || busy !== null) return
    setBusy(orderId)
    try {
      await onArc()
      const until = await cancelLimitOrder(maker, orderId, { api, sign: (message) => signTypedDataAsync({ account: maker, domain: CANCEL_DOMAIN, types: CANCEL_TYPES, primaryType: 'CancelOrder', message }) })
      const wait = Math.ceil((until - Date.now() / 1000) / 60)
      toast.success(wait > 0 ? `Cancelling: final within ${wait} min` : 'Order cancelled')
      void qc.invalidateQueries({ queryKey: [KEY] })
    } catch (e) {
      report('Cancel order', e)
    } finally {
      setBusy(null)
    }
  }

  /** Raises the wallet's nonce on the contract, so every order signed before stops at once. */
  const cancelAll = async () => {
    if (!maker || busy !== null) return
    setBusy('all')
    try {
      await tx.write('Cancel all KyberSwap orders', { address: KYBER_LIMIT_ORDER, abi: limitOrderAbi, functionName: 'increaseNonce', args: [] })
      void qc.invalidateQueries({ queryKey: [KEY] })
    } catch {
      /* the transaction reports its own error */
    } finally {
      setBusy(null)
    }
  }

  return { cancel, cancelAll, busy }
}
