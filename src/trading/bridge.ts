/**
 * The bridge's moving parts in the browser: Circle's fee for a route, the trader's USDC on the source chain, the saved transfers, the
 * attestation poll, the mint, and the runner that goes from "switch network" to "burned". The rules and byte layouts live in cctp.ts.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAccount, usePublicClient, useSwitchChain, useWalletClient } from 'wagmi'
import { erc20Abi, type Address, type Hex } from 'viem'
import { arc, arcTestnet } from 'viem/chains'
import { toast } from 'sonner'
import { formatToken } from './math'
import { parseOnchainError } from './tx'
import { bridgeReceiverAbi } from './bridgeReceiverAbi'
import { ARC_CCTP, FINALITY, ZERO_BYTES32, encodeHook, loadTransfers, messageTransmitterAbi, parseIris, routeById, saveTransfers, toBytes32, tokenMessengerAbi, type Attestation, type CctpEnv, type CctpRoute, type FeeRow, type Quote, type SavedTransfer, type TransferState } from './cctp'
import type { NetworkConfig } from './networks'

// ---------------------------------------------------------------- saved transfers (shared by the page and the drawer)

let transfers: SavedTransfer[] | null = null
const listeners = new Set<() => void>()
const read = (): SavedTransfer[] => (transfers ??= loadTransfers())
const write = (next: SavedTransfer[]) => {
  transfers = next
  saveTransfers(next)
  for (const l of listeners) l()
}

export function useTransfers(): SavedTransfer[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    read,
    read,
  )
}

export const addTransfer = (t: SavedTransfer) => write([t, ...read().filter((x) => x.id !== t.id)])
export const patchTransfer = (id: string, patch: Partial<SavedTransfer>) => write(read().map((t) => (t.id === id ? { ...t, ...patch } : t)))
export const removeTransfer = (id: string) => write(read().filter((t) => t.id !== id))

// ---------------------------------------------------------------- reads

export function useFastFee(env: CctpEnv, route: CctpRoute | undefined) {
  return useQuery({
    queryKey: ['cctp-fees', env, route?.domain],
    enabled: Boolean(route?.fast),
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: async (): Promise<FeeRow[]> => {
      const res = await fetch(`/api/cctp/fees?env=${env}&domain=${route!.domain}`, { signal: AbortSignal.timeout(12_000) })
      if (!res.ok) throw new Error("Circle's fee service did not answer.")
      const b = (await res.json()) as { rows?: FeeRow[] }
      return Array.isArray(b.rows) ? b.rows : []
    },
  })
}

/** USDC and native gas money on the source chain, read straight from that chain. */
export function useSourceWallet(route: CctpRoute | undefined, owner: Address | undefined) {
  const client = usePublicClient({ chainId: route?.chain.id })
  return useQuery({
    queryKey: ['cctp-source', route?.id, owner],
    enabled: Boolean(client && route && owner),
    refetchInterval: 15_000,
    retry: 1,
    queryFn: async () => {
      if (!client || !route || !owner) return { usdc: 0n, native: 0n, allowance: 0n }
      const [usdc, native, allowance] = await Promise.all([
        client.readContract({ address: route.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }),
        client.getBalance({ address: owner }),
        client.readContract({ address: route.usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, route.tokenMessenger] }),
      ])
      return { usdc, native, allowance }
    },
  })
}

export interface MintStatus {
  enabled: boolean
  reason: string | null
}

/** Whether Tactora's relayer can mint on Arc for the trader (so no USDC for gas is needed there). */
export function useRelayMint(network: NetworkConfig) {
  return useQuery({
    queryKey: ['relay-mint', network.key],
    staleTime: 20_000,
    refetchInterval: 45_000,
    retry: false,
    queryFn: async (): Promise<MintStatus> => {
      const res = await fetch(`/api/relay/status?network=${network.key}`, { signal: AbortSignal.timeout(8_000) })
      if (!res.ok) return { enabled: false, reason: 'The gasless service is not reachable.' }
      const b = (await res.json()) as { mint?: MintStatus }
      return b.mint ?? { enabled: false, reason: null }
    },
  })
}

export interface ReceiverInfo {
  address: Address
  /** The platform fee now, in basis points, read from the contract. */
  feeBps: number
}

/**
 * The bridge receiver of this network and its platform fee, read live from the contract (so a change by the owner shows at once, with no
 * redeploy and no new build). Null when no receiver is set up: deposits then go straight to the trader with no platform fee.
 */
export function useBridgeReceiver(network: NetworkConfig) {
  const client = usePublicClient({ chainId: network.chainId })
  return useQuery({
    queryKey: ['bridge-receiver', network.key],
    enabled: Boolean(client),
    staleTime: 20_000,
    refetchInterval: 60_000,
    retry: 1,
    queryFn: async (): Promise<ReceiverInfo | null> => {
      const res = await fetch(`/api/relay/status?network=${network.key}`, { signal: AbortSignal.timeout(8_000) })
      if (!res.ok) return null
      const b = (await res.json()) as { bridgeReceiver?: string | null }
      if (!b.bridgeReceiver || !/^0x[0-9a-fA-F]{40}$/.test(b.bridgeReceiver) || !client) return null
      const address = b.bridgeReceiver as Address
      const bps = await client.readContract({ address, abi: bridgeReceiverAbi, functionName: 'feeBps' })
      return { address, feeBps: Number(bps) }
    },
  })
}

export async function fetchAttestation(env: CctpEnv, domain: number, tx: Hex): Promise<Attestation> {
  const res = await fetch(`/api/cctp/attestation?env=${env}&domain=${domain}&tx=${tx}`, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error('attestation service unavailable')
  return parseIris(await res.json())
}

export async function relayMint(network: NetworkConfig, message: Hex, attestation: Hex): Promise<{ hash: Hex } | { error: string; already: boolean }> {
  try {
    const res = await fetch(`/api/relay/mint?network=${network.key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, attestation }), signal: AbortSignal.timeout(70_000) })
    const b = (await res.json().catch(() => ({}))) as { hash?: Hex; error?: { message?: string; code?: string } }
    if (res.ok && b.hash) return { hash: b.hash }
    return { error: b.error?.message ?? 'The mint was not accepted.', already: b.error?.code === 'ALREADY_MINTED' }
  } catch {
    return { error: 'The gasless service did not answer.', already: false }
  }
}

// ---------------------------------------------------------------- the runner

export type RunStep = 'idle' | 'switch' | 'approve' | 'burn' | 'confirm'

export function useBridgeRunner(network: NetworkConfig) {
  const { address, chainId } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const { data: wallet } = useWalletClient()
  const qc = useQueryClient()
  const [step, setStep] = useState<RunStep>('idle')
  const [error, setError] = useState<string | null>(null)
  const env: CctpEnv = network.isTestnet ? 'testnet' : 'mainnet'

  /** Switch, approve if short, burn. Resolves with the saved transfer once the burn is confirmed on the source chain. */
  const start = useCallback(
    async (route: CctpRoute, quote: Quote, publicClient: NonNullable<ReturnType<typeof usePublicClient>>, via?: Address): Promise<SavedTransfer | null> => {
      if (!address || !wallet) {
        setError('Connect a wallet first.')
        return null
      }
      setError(null)
      try {
        if (chainId !== route.chain.id) {
          setStep('switch')
          await switchChainAsync({ chainId: route.chain.id })
        }
        const allowance = await publicClient.readContract({ address: route.usdc, abi: erc20Abi, functionName: 'allowance', args: [address, route.tokenMessenger] })
        if (allowance < quote.amount) {
          setStep('approve')
          // Exactly the amount, never an unlimited approval.
          const hash = await wallet.writeContract({ address: route.usdc, abi: erc20Abi, functionName: 'approve', args: [route.tokenMessenger, quote.amount], chain: route.chain, account: address })
          const r = await publicClient.waitForTransactionReceipt({ hash })
          if (r.status !== 'success') throw new Error('The approval reverted.')
        }
        setStep('burn')
        const finality = quote.speed === 'fast' ? FINALITY.fast : FINALITY.standard
        // Direct: destinationCaller is empty on purpose, so anyone (Tactora's relayer included) may submit the mint and a trader with no
        // USDC for gas on Arc is not stuck; the USDC can only go to mintRecipient, the trader's own address.
        // Through the receiver: the receiver is the mint recipient and the only caller, the trader and the fee they were shown are in the
        // hook data, and the receiver pays the trader the rest in the same transaction.
        const burn = via
          ? await wallet.writeContract({
              address: route.tokenMessenger,
              abi: tokenMessengerAbi,
              functionName: 'depositForBurnWithHook',
              args: [quote.amount, ARC_CCTP[env].domain, toBytes32(via), route.usdc, toBytes32(via), quote.maxFee, finality, encodeHook(address, quote.platformBps)],
              chain: route.chain,
              account: address,
            })
          : await wallet.writeContract({
              address: route.tokenMessenger,
              abi: tokenMessengerAbi,
              functionName: 'depositForBurn',
              args: [quote.amount, ARC_CCTP[env].domain, toBytes32(address), route.usdc, ZERO_BYTES32, quote.maxFee, finality],
              chain: route.chain,
              account: address,
            })
        // Saved the moment the wallet hands back a hash, before the burn confirms: closing the tab now must not lose track of USDC that
        // is on its way to being burned.
        const t: SavedTransfer = { id: burn, env, sourceId: route.id, speed: quote.speed, amount: quote.amount.toString(), receive: quote.receive.toString(), recipient: address, ...(via ? { via } : {}), burnTx: burn, startedAt: Date.now(), state: 'burning' }
        addTransfer(t)
        setStep('confirm')
        const receipt = await publicClient.waitForTransactionReceipt({ hash: burn })
        if (receipt.status !== 'success') {
          patchTransfer(burn, { state: 'failed', note: 'The burn reverted on the source chain. Nothing was taken.' })
          throw new Error('The burn reverted.')
        }
        patchTransfer(burn, { state: 'attesting' })
        toast.success('Burn confirmed', { description: 'Circle is signing it. Follow it under Transfers.' })
        void qc.invalidateQueries({ queryKey: ['cctp-source'] })
        return { ...t, state: 'attesting' }
      } catch (e) {
        const m = parseOnchainError(e)
        const msg = m === 'Transaction cancelled.' ? 'You cancelled the request in your wallet.' : /insufficient funds/i.test(String((e as Error)?.message)) ? `Not enough ${route.chain.nativeCurrency.symbol} on ${route.label} for the network fee.` : m
        setError(msg)
        toast.error('The deposit did not go through', { description: msg })
        return null
      } finally {
        setStep('idle')
      }
    },
    [address, wallet, chainId, switchChainAsync, env, qc],
  )

  return { start, step, error, clearError: () => setError(null), busy: step !== 'idle' }
}

// ---------------------------------------------------------------- following a transfer to the end

/**
 * Watches every transfer that is waiting: asks Circle until the attestation is ready, then has Tactora's relayer mint it on Arc (or marks
 * it ready for the trader to mint). Runs for as long as the page is open, and picks up again after a reload from the saved list.
 */
export function useTransferWatcher(network: NetworkConfig) {
  const list = useTransfers()
  const mintStatus = useRelayMint(network)
  const qc = useQueryClient()
  const busy = useRef(new Set<string>())
  const relayOn = mintStatus.data?.enabled === true
  const env: CctpEnv = network.isTestnet ? 'testnet' : 'mainnet'

  useEffect(() => {
    const waiting = list.filter((t) => t.env === env && (t.state === 'burning' || t.state === 'attesting' || t.state === 'ready' || t.state === 'minting'))
    if (waiting.length === 0) return
    const stop = new AbortController()
    const tick = async () => {
      for (const t of waiting) {
        if (stop.signal.aborted || busy.current.has(t.id)) continue
        const route = routeById(t.sourceId)
        if (!route) continue
        busy.current.add(t.id)
        try {
          const att = await fetchAttestation(t.env, route.domain, t.burnTx)
          if (att.destinationMintTxHash) {
            patchTransfer(t.id, { state: 'done', mintTx: att.destinationMintTxHash })
            toast.success(`${formatToken(BigInt(t.receive), 6, 2)} USDC arrived on Arc`)
            void qc.invalidateQueries({ queryKey: ['balances'] })
            continue
          }
          if (att.status !== 'complete' || !att.message || !att.attestation) continue
          if (t.state === 'attesting' || t.state === 'burning') patchTransfer(t.id, { state: 'ready' })
          if (relayOn && t.state !== 'minting') {
            patchTransfer(t.id, { state: 'minting' })
            const out = await relayMint(network, att.message, att.attestation)
            if ('hash' in out) {
              patchTransfer(t.id, { state: 'done', mintTx: out.hash })
              toast.success(`${formatToken(BigInt(t.receive), 6, 2)} USDC arrived on Arc`)
              void qc.invalidateQueries({ queryKey: ['balances'] })
            } else if (out.already) {
              patchTransfer(t.id, { state: 'done', note: 'Already minted.' })
            } else {
              // Not a failure of the transfer: the USDC is burned and attested. The trader can mint it from their own wallet.
              patchTransfer(t.id, { state: 'ready', note: out.error })
              toast.message('Your USDC is burned and signed', { description: 'Tactora could not mint it for you just now. Open Transfers and mint it from your wallet.' })
            }
          }
        } catch {
          /* Circle or the network hiccuped: the next tick asks again */
        } finally {
          busy.current.delete(t.id)
        }
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 4_000)
    return () => {
      stop.abort()
      window.clearInterval(timer)
    }
  }, [list, env, relayOn, network, qc])
}

/** The trader mints a ready transfer from their own wallet (needs USDC for gas on Arc). */
export function useSelfMint(network: NetworkConfig) {
  const { chainId } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const { data: wallet } = useWalletClient()
  const { address } = useAccount()
  const arcClient = usePublicClient({ chainId: network.chainId })
  const qc = useQueryClient()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const mint = useCallback(
    async (t: SavedTransfer) => {
      const route = routeById(t.sourceId)
      if (!route || !wallet || !address || !arcClient) return
      setError(null)
      setBusyId(t.id)
      try {
        const att = await fetchAttestation(t.env, route.domain, t.burnTx)
        if (att.status !== 'complete' || !att.message || !att.attestation) {
          setError("Circle's attestation is not ready yet.")
          toast.message("Circle's attestation is not ready yet", { description: 'Try again in a moment.' })
          return
        }
        if (chainId !== network.chainId) await switchChainAsync({ chainId: network.chainId })
        patchTransfer(t.id, { state: 'minting' })
        const arcChain = network.isTestnet ? arcTestnet : arc
        const hash = t.via
          ? await wallet.writeContract({ address: t.via, abi: bridgeReceiverAbi, functionName: 'finish', args: [att.message, att.attestation], chain: arcChain, account: address })
          : await wallet.writeContract({ address: ARC_CCTP[t.env].messageTransmitter, abi: messageTransmitterAbi, functionName: 'receiveMessage', args: [att.message, att.attestation], chain: arcChain, account: address })
        const r = await arcClient.waitForTransactionReceipt({ hash })
        if (r.status !== 'success') throw new Error('reverted')
        patchTransfer(t.id, { state: 'done', mintTx: hash })
        toast.success(`${formatToken(BigInt(t.receive), 6, 2)} USDC arrived on Arc`)
        void qc.invalidateQueries({ queryKey: ['balances'] })
      } catch (e) {
        patchTransfer(t.id, { state: 'ready' })
        const m = parseOnchainError(e)
        const msg = m === 'Transaction cancelled.' ? 'You cancelled the request in your wallet.' : /insufficient funds/i.test(String((e as Error)?.message)) ? "Arc needs a little USDC in this wallet to pay for the mint, and Tactora's gasless mint is not available right now." : m
        setError(msg)
        toast.error('Could not mint', { description: msg })
      } finally {
        setBusyId(null)
      }
    },
    [wallet, address, arcClient, chainId, network, switchChainAsync, qc],
  )
  return { mint, busyId, error }
}

export const stateLabel: Record<TransferState, string> = {
  burning: 'Burning on the source chain',
  attesting: 'Waiting for Circle',
  ready: 'Ready to mint on Arc',
  minting: 'Minting on Arc',
  done: 'Arrived on Arc',
  failed: 'Failed',
}
