import { useState } from 'react'
import { useAccount } from 'wagmi'
import { ExternalLink, ShieldAlert } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isAddress, parseUnits } from 'viem'
import { usePublicClient } from 'wagmi'
import { bridgeReceiverAbi } from '@/trading/bridgeReceiverAbi'
import { useBridgeReceiver } from '@/trading/bridge'
import { buildTxExplorerUrl } from '@/onchain-facts'
import type { NetworkConfig } from '@/trading/networks'
import { ordersAbi } from '@/trading/ordersAbi'
import { useTx } from '@/trading/tx'
import { formatToken } from '@/trading/math'
import { fmtDateTime, fmtDuration, shortAddr } from '@/trading/format'
import { QUEUED_KIND_LABEL, useAdminConfig, useContractState, type ContractState } from '@/trading/admin'
import { AddressLink, Section } from './AdminParts'
import { ProtocolSection } from './AdminProtocol'
import { useNowSeconds } from '@/trading/hooks'
import { lookupToken } from './OrderTables'
import { Badge, Button, Empty, Field, Notice, Panel, Row, Skeleton } from './ui'

/** Owner page: every control the contract gives the administrator, plus the money and health picture. */
export function Admin({ network }: { network: NetworkConfig }) {
  const { address } = useAccount()
  const state = useContractState(network)
  const tx = useTx(network)
  const qc = useQueryClient()
  const client = usePublicClient({ chainId: network.chainId })
  const owner = state.data?.owner
  // A contract owner (a Safe) signs from its own app. An account with an EIP-7702 delegation (0xef0100) is still a single key.
  const ownerIsContract = useQuery({
    queryKey: ['admin-owner-code', network.key, owner],
    enabled: Boolean(client && owner),
    staleTime: 60_000,
    queryFn: async () => {
      const code = await client!.getCode({ address: owner! })
      return Boolean(code && code !== '0x' && !code.startsWith('0xef0100'))
    },
  }).data

  if (!network.ordersAddress) {
    return (
      <Panel>
        <Empty title="No order contract on this network">The admin page controls the order contract. Set its address first.</Empty>
      </Panel>
    )
  }
  if (state.isLoading || !state.data) return <Skeleton className="h-64" />

  const s = state.data
  const me = address?.toLowerCase()
  const isOwner = me === s.owner.toLowerCase()
  const isPendingOwner = Boolean(s.pendingOwner && me === s.pendingOwner.toLowerCase())

  const run = async (label: string, functionName: string, args: readonly unknown[]) => {
    try {
      await tx.write(label, { address: network.ordersAddress!, abi: ordersAbi, functionName, args })
      void qc.invalidateQueries({ queryKey: ['admin-state'] })
      void qc.invalidateQueries({ queryKey: ['admin-config'] })
    } catch {
      /* the transaction hook already showed the error */
    }
  }

  if (!isOwner && !isPendingOwner) {
    return (
      <div className="space-y-4">
        <Panel className="p-6 text-center">
          <ShieldAlert className="mx-auto h-6 w-6 text-mute" aria-hidden="true" />
          <h1 className="mt-3 text-2xl">{ownerIsContract ? 'The owner is a contract wallet' : 'Owner wallet required'}</h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-mute">
            {ownerIsContract
              ? `The contract owner (${shortAddr(s.owner)}) is a contract wallet such as a Safe. It cannot sign in here, so make changes from its own app. The current settings are below.`
              : `Connect the contract owner (${shortAddr(s.owner)}) to change settings. Everything here is enforced by the contract, so no other wallet can change anything. The current settings are below.`}
          </p>
          <p className="mt-3 text-xs text-mute">
            <Badge tone={s.paused ? 'down' : 'up'}>{s.paused ? 'Paused' : 'Live'}</Badge> Contract <AddressLink network={network} address={network.ordersAddress} /> · owner <AddressLink network={network} address={s.owner} />
          </p>
        </Panel>
        <ProtocolSection network={network} s={s} busy run={run} readOnly />
      </div>
    )
  }

  if (!isOwner) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-6">
        <Section title="Accept ownership" hint={`${shortAddr(s.owner)} offered you ownership of this contract. It only takes effect when you accept.`}>
          <Button variant="primary" disabled={tx.busy} onClick={() => void run('Accept ownership', 'acceptOwnership', [])}>
            Accept ownership
          </Button>
        </Section>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-semibold">Order contract</h2>
        <Badge tone={s.paused ? 'down' : 'up'}>{s.paused ? 'Paused' : 'Live'}</Badge>
        <span className="text-xs text-mute">
          Contract <AddressLink network={network} address={network.ordersAddress} /> · owner <AddressLink network={network} address={s.owner} />
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <StatusSection network={network} s={s} busy={tx.busy} run={run} />
        <ProtocolSection network={network} s={s} busy={tx.busy} run={run} />
      </div>
      <ConfigSection network={network} s={s} busy={tx.busy} run={run} />
      <BridgeFeeSection network={network} tx={tx} />
    </div>
  )
}

/**
 * The bridge's platform fee. It lives in the bridge receiver contract as a setting of that contract's owner (0 to 1%, a ceiling fixed in
 * the code), so changing it is one transaction and needs no redeploy and no new build: the app reads it from the chain.
 */
function BridgeFeeSection({ network, tx }: { network: NetworkConfig; tx: ReturnType<typeof useTx> }) {
  const { address } = useAccount()
  const qc = useQueryClient()
  const receiver = useBridgeReceiver(network)
  const client = usePublicClient({ chainId: network.chainId })
  const addr = receiver.data?.address
  const info = useQuery({
    queryKey: ['bridge-receiver-info', addr],
    enabled: Boolean(client && addr),
    refetchInterval: 30_000,
    queryFn: async () => {
      const [owner, treasury, max] = await Promise.all([
        client!.readContract({ address: addr!, abi: bridgeReceiverAbi, functionName: 'owner' }),
        client!.readContract({ address: addr!, abi: bridgeReceiverAbi, functionName: 'treasury' }),
        client!.readContract({ address: addr!, abi: bridgeReceiverAbi, functionName: 'MAX_FEE_BPS' }),
      ])
      return { owner, treasury, max: Number(max) }
    },
  })
  const [fee, setFee] = useState('')
  const [treasury, setTreasury] = useState('')
  if (!addr) return null
  const max = info.data?.max ?? 100
  const pct = Number(fee)
  const feeOk = fee !== '' && Number.isFinite(pct) && pct >= 0 && pct <= max / 100 && Math.abs(pct * 100 - Math.round(pct * 100)) < 1e-9
  const isOwner = Boolean(address && info.data && address.toLowerCase() === info.data.owner.toLowerCase())
  const send = async (label: string, functionName: string, args: readonly unknown[]) => {
    try {
      await tx.write(label, { address: addr, abi: bridgeReceiverAbi, functionName, args })
      void qc.invalidateQueries({ queryKey: ['bridge-receiver'] })
      void qc.invalidateQueries({ queryKey: ['bridge-receiver-info'] })
    } catch {
      /* the transaction hook already showed the error */
    }
  }
  return (
    <Section title="Bridge fee" hint="The platform fee on CCTP deposits, taken in USDC by the bridge receiver. It changes in one transaction, with no redeploy. A deposit is never charged more than the fee its sender was shown.">
      <div className="mb-3 divide-y divide-line rounded-lg border border-line px-3">
        <Row label="Receiver" value={<AddressLink network={network} address={addr} />} />
        <Row label="Fee now" value={`${(receiver.data!.feeBps / 100).toFixed(2)}%`} />
        <Row label="Ceiling (in the code)" value={`${(max / 100).toFixed(2)}%`} />
        <Row label="Treasury" value={info.data ? <AddressLink network={network} address={info.data.treasury} /> : '...'} />
        <Row label="Owner" value={info.data ? <AddressLink network={network} address={info.data.owner} /> : '...'} />
      </div>
      {isOwner ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Field label={`New fee (0 to ${(max / 100).toFixed(2)} %)`} placeholder="0.10" value={fee} onChange={(e) => setFee(e.target.value)} right="%" error={fee !== '' && !feeOk ? `0 to ${(max / 100).toFixed(2)}, two decimals at most` : null} />
            <Button variant="primary" className="mt-2 w-full" disabled={tx.busy || !feeOk} onClick={() => void send('Set bridge fee', 'setFeeBps', [Math.round(pct * 100)])}>
              Set fee
            </Button>
          </div>
          <div>
            <Field label="Treasury address" placeholder="0x..." value={treasury} onChange={(e) => setTreasury(e.target.value.trim())} error={treasury !== '' && !isAddress(treasury) ? 'Not an address' : null} />
            <Button variant="ghost" className="mt-2 w-full" disabled={tx.busy || !isAddress(treasury)} onClick={() => void send('Set bridge treasury', 'setTreasury', [treasury])}>
              Set treasury
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-mute">{info.data ? `Only the receiver's owner (${shortAddr(info.data.owner)}) can change the fee. Connect that wallet.` : 'Reading the receiver...'}</p>
      )}
    </Section>
  )
}

type Run = (label: string, fn: string, args: readonly unknown[]) => Promise<void>
interface SectionProps {
  network: NetworkConfig
  s: ContractState
  busy: boolean
  run: Run
}

function StatusSection({ network, s, busy, run }: SectionProps) {
  const [minimum, setMinimum] = useState('')
  const [newOwner, setNewOwner] = useState('')
  const min = Number(minimum)
  const minOk = minimum !== '' && Number.isFinite(min) && min >= 0 && min <= 10_000
  const q = network.quote
  return (
    <Section title="Contract controls" hint="Pause stops new escrow and executions. Cancels, refunds and expiries always keep working, so pausing never traps funds.">
      <div className="mb-3 divide-y divide-line rounded-lg border border-line px-3">
        <Row label="Orders created" value={(s.nextOrderId - 1n).toString()} />
        <Row label="DCA plans created" value={(s.nextDcaId - 1n).toString()} />
        <Row label="Config change delay" value={fmtDuration(s.configDelay)} />
        <Row label="Minimum order size" value={s.minOrderQuote === 0n ? 'None' : `${formatToken(s.minOrderQuote, q.decimals, 6)} ${q.symbol}`} />
      </div>
      <div className="space-y-4">
        <Button variant={s.paused ? 'primary' : 'danger'} className="w-full" disabled={busy} onClick={() => void run(s.paused ? 'Resume contract' : 'Pause contract', s.paused ? 'unpause' : 'pause', [])}>
          {s.paused ? 'Resume trading' : 'Pause trading (emergency)'}
        </Button>

        <div>
          <Field label={`Minimum order size (${q.symbol}, 0 to 10000)`} placeholder="0.10" value={minimum} onChange={(e) => setMinimum(e.target.value)} right={q.symbol} error={minimum !== '' && !minOk ? 'Enter 0 to 10000' : null} />
          <Button variant="ghost" className="mt-2 w-full" disabled={busy || !minOk} onClick={() => void run('Set minimum order', 'setMinOrderQuote', [parseUnits(minimum, q.decimals)])}>
            Set minimum order size
          </Button>
          <p className="mt-1 text-[11px] text-mute">Applies to new orders only and never touches escrow, so it takes effect at once.</p>
        </div>

        <div>
          <Field label="Transfer ownership (two steps)" placeholder="0x... new owner or multisig" value={newOwner} onChange={(e) => setNewOwner(e.target.value.trim())} error={newOwner !== '' && !isAddress(newOwner) ? 'Not an address' : null} />
          <Button variant="ghost" className="mt-2 w-full" disabled={busy || !isAddress(newOwner)} onClick={() => void run('Offer ownership', 'transferOwnership', [newOwner])}>
            Offer ownership
          </Button>
          <p className="mt-1 text-[11px] text-mute">
            {s.pendingOwner ? `Pending: ${shortAddr(s.pendingOwner)} must accept before anything changes.` : 'The new owner must accept from their wallet; until then you stay in control. Renouncing is disabled.'}
          </p>
        </div>
      </div>
    </Section>
  )
}

function ConfigSection({ network, s, busy, run }: SectionProps) {
  const cfg = useAdminConfig(network)
  const now = useNowSeconds(5_000)
  const [tokenAddr, setTokenAddr] = useState('')
  const [feed, setFeed] = useState('')
  const [stale, setStale] = useState('90000')
  const [target, setTarget] = useState('')
  const staleN = Number(stale)
  const tokenOk = isAddress(tokenAddr) && isAddress(feed) && Number.isInteger(staleN) && staleN >= 60 && staleN <= 172_800
  const delay = fmtDuration(s.configDelay)

  const data = cfg.data
  return (
    <Section title="Tokens, routers and timelocked changes" hint={`Adding or changing a token feed or a swap router is queued, then can be applied after ${delay}. Disabling is instant. Every queued change is public.`}>
      {cfg.isLoading ? (
        <Skeleton className="h-24" />
      ) : data === null ? (
        <Notice tone="warn" title="Owner history needs the indexer">
          Set INDEXER_ENABLED=true on the backend to list tokens, routers and queued changes here. You can still queue changes below.
        </Notice>
      ) : cfg.isError ? (
        <Notice tone="error">Could not load the owner history.</Notice>
      ) : (
        data && (
          <div className="space-y-5">
            <div>
              <h3 className="mb-1 text-xs font-medium text-mute">Queued changes</h3>
              {data.pending.length === 0 ? (
                <p className="text-xs text-mute">Nothing queued.</p>
              ) : (
                <ul className="space-y-2">
                  {data.pending.map((p) => {
                    const ready = now >= p.eta
                    return (
                      <li key={p.changeId} className="flex flex-wrap items-center gap-2 rounded-2xl bg-panel p-3 text-xs">
                        <Badge tone={p.kind > 0 ? 'warn' : p.isToken ? 'accent' : 'warn'}>{p.kind > 0 ? QUEUED_KIND_LABEL[p.kind] : p.isToken ? 'Token feed' : 'Swap router'}</Badge>
                        <span className="num">
                          {p.kind === 1 ? (
                            `delay becomes ${fmtDuration(Number(p.value))}`
                          ) : p.kind === 2 || p.kind === 3 ? (
                            `becomes ${(Number(p.value) / 100).toFixed(2)}% of output`
                          ) : (
                            <>
                              <AddressLink network={network} address={p.subject} label={p.isToken ? lookupToken(network, p.subject)?.symbol : undefined} />
                              {p.isToken ? ` feed ${p.feed === '0x0000000000000000000000000000000000000000' ? 'off' : shortAddr(p.feed)}` : p.allowed ? ' allow' : ' revoke'}
                            </>
                          )}
                        </span>
                        <span className="ml-auto text-mute">{ready ? 'Ready to apply' : `Ready in ${fmtDuration(p.eta - now)}`}</span>
                        <Button variant="primary" className="min-h-[32px] px-3 text-xs" disabled={busy || !ready} onClick={() => void run('Apply change', 'applyConfig', [p.changeId])}>
                          Apply
                        </Button>
                        <Button variant="danger" className="min-h-[32px] px-3 text-xs" disabled={busy} onClick={() => void run('Cancel change', 'cancelConfig', [p.changeId])}>
                          Cancel
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <div>
                <h3 className="mb-1 text-xs font-medium text-mute">Tokens with a price feed</h3>
                {data.tokens.length === 0 ? (
                  <p className="text-xs text-mute">None yet.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {data.tokens.map((t) => (
                      <li key={t.token} className="flex items-center gap-2 text-xs">
                        <AddressLink network={network} address={t.token} label={lookupToken(network, t.token)?.symbol} />
                        <Badge tone={t.enabled ? 'up' : 'mute'}>{t.enabled ? 'Enabled' : 'Disabled'}</Badge>
                        <span className="text-mute">{t.enabled ? `stale after ${fmtDuration(t.maxStaleness)}` : ''}</span>
                        {t.enabled && (
                          <Button variant="danger" className="ml-auto min-h-[28px] px-2 text-[11px]" disabled={busy} onClick={() => void run('Disable token', 'disableToken', [t.token])}>
                            Disable now
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <h3 className="mb-1 text-xs font-medium text-mute">Allowed swap routers</h3>
                {data.targets.filter((t) => t.allowed).length === 0 ? (
                  <p className="text-xs text-mute">None allowed.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {data.targets
                      .filter((t) => t.allowed)
                      .map((t) => (
                        <li key={t.target} className="flex items-center gap-2 text-xs">
                          <AddressLink network={network} address={t.target} />
                          <Badge tone="up">Allowed</Badge>
                          <Button variant="danger" className="ml-auto min-h-[28px] px-2 text-[11px]" disabled={busy} onClick={() => void run('Disable router', 'disableSwapTarget', [t.target])}>
                            Disable now
                          </Button>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )
      )}

      <div className="mt-5 grid gap-5 border-t border-line pt-4 lg:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-mute">Queue a token feed</h3>
          <Field label="Token address" placeholder="0x..." value={tokenAddr} onChange={(e) => setTokenAddr(e.target.value.trim())} error={tokenAddr && !isAddress(tokenAddr) ? 'Not an address' : null} />
          <Field label="Chainlink-style feed address" placeholder="0x..." value={feed} onChange={(e) => setFeed(e.target.value.trim())} error={feed && !isAddress(feed) ? 'Not an address' : null} />
          <Field label="Max staleness (60 to 172800 s)" value={stale} onChange={(e) => setStale(e.target.value)} right="seconds" error={stale !== '' && !(staleN >= 60 && staleN <= 172_800) ? 'Between 60 and 172800' : null} />
          <Button variant="primary" className="w-full" disabled={busy || !tokenOk} onClick={() => void run('Queue token feed', 'queueTokenConfig', [tokenAddr, feed, staleN])}>
            Queue token feed
          </Button>
          <p className="text-[11px] text-mute">Feeds have a heartbeat (Chainlink: 24 h on Arc). Set staleness a little above it.</p>
        </div>
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-mute">Queue a swap router</h3>
          <Field label="Router contract address" placeholder="0x..." value={target} onChange={(e) => setTarget(e.target.value.trim())} error={target && !isAddress(target) ? 'Not an address' : null} />
          <div className="flex gap-2">
            <Button variant="primary" className="flex-1" disabled={busy || !isAddress(target)} onClick={() => void run('Queue router allow', 'queueSwapTarget', [target, true])}>
              Queue allow
            </Button>
            <Button variant="ghost" className="flex-1" disabled={busy || !isAddress(target)} onClick={() => void run('Queue router revoke', 'queueSwapTarget', [target, false])}>
              Queue revoke
            </Button>
          </div>
          <Notice tone="warn">Only allow audited aggregator routers. Never allow a token or any contract that can call into the order contract.</Notice>
        </div>
      </div>

      {data && data.events.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="mb-2 text-xs font-medium text-mute">Recent owner actions</h3>
          <ul className="max-h-56 space-y-1 overflow-y-auto text-xs thin-scroll">
            {data.events.slice(0, 40).map((e, i) => (
              <li key={`${e.txHash}-${e.name}-${i}`} className="flex items-center gap-2">
                <span className="num w-36 shrink-0 text-mute">{fmtDateTime(e.blockTime)}</span>
                <span>{e.name}</span>
                <a href={buildTxExplorerUrl(network.chainId, e.txHash)} target="_blank" rel="noopener noreferrer" className="ml-auto text-mute underline" aria-label="Open transaction">
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  )
}

