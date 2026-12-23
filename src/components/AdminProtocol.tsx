import { useState } from 'react'
import { isAddress, parseUnits } from 'viem'
import type { NetworkConfig } from '@/trading/networks'
import { useAdminConfig, useProtocolConfig, type ContractState } from '@/trading/admin'
import { fmtDuration, shortAddr } from '@/trading/format'
import { formatToken } from '@/trading/math'
import { Badge, Button, Field, Notice, Row, Skeleton } from './ui'
import { AddressLink, Section } from './AdminParts'

type Run = (label: string, fn: string, args: readonly unknown[]) => Promise<void>

const KIND_DELAY = 1
const KIND_PLATFORM_FEE = 2
const KIND_KEEPER_FEE = 3
const KIND_KEEPER_FLAT_FEE = 4
const MAX_KEEPER_FLAT_FEE = 1_000_000n // 1 USDC, the contract ceiling (quote-token units)
const MAX_KEEPER_FEE = 100
const MAX_PLATFORM_FEE = 300

const whole = (v: string) => v !== '' && /^[0-9]+$/.test(v)
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`

/**
 * Every operating parameter of the order contract. A change that can only help users (lowering a fee, raising the
 * delay) is sent at once; one that could hurt open orders (raising a fee, lowering the delay) is queued and applies
 * after the configuration delay, in the "Queued changes" list below. The contract enforces all of it.
 */
export function ProtocolSection({ network, s, busy, run, readOnly = false }: { network: NetworkConfig; s: ContractState; busy: boolean; run: Run; readOnly?: boolean }) {
  const pc = useProtocolConfig(network)
  const cfg = useAdminConfig(network)
  const [keeperFee, setKeeperFee] = useState('')
  const [platformFee, setPlatformFee] = useState('')
  const [flatFee, setFlatFee] = useState('')
  const [treasury, setTreasury] = useState('')
  const [delayHours, setDelayHours] = useState('')
  const [slip, setSlip] = useState('')
  const [interval, setIntervalMin] = useState('')
  const [buys, setBuys] = useState('')
  const [keeper, setKeeper] = useState('')

  if (pc.isLoading) return <Skeleton className="h-64" />
  const c = pc.data
  if (!c) {
    return (
      <Section title="Fees and parameters" hint="This contract is an older version without the configurable parameters. Only the keeper fee can be lowered.">
        <Notice tone="warn" title="Older contract version">Deploy the current contract before mainnet so fees, limits and the delay can be changed without another redeploy.</Notice>
        <div className="mt-3 divide-y divide-line/60 rounded-2xl bg-panel px-4">
          <Row label="Keeper fee" value={`${pct(s.keeperFeeBps)} of output`} />
          <Row label="Config change delay" value={fmtDuration(s.configDelay)} />
        </div>
      </Section>
    )
  }

  const q = network.quote
  const kf = Number(keeperFee)
  const pf = Number(platformFee)
  const kfOk = whole(keeperFee) && kf <= MAX_KEEPER_FEE && kf !== c.keeperFeeBps
  const flatUnits = /^[0-9]+(.[0-9]{1,6})?$/.test(flatFee) ? parseUnits(flatFee, network.quote.decimals) : null
  const flatOk = flatUnits !== null && flatUnits <= MAX_KEEPER_FLAT_FEE && flatUnits !== c.keeperFlatFee
  const pfOk = whole(platformFee) && pf <= MAX_PLATFORM_FEE && pf !== c.platformFeeBps
  const dh = Number(delayHours)
  const delaySec = Math.round(dh * 3600)
  const delayOk = delayHours !== '' && Number.isFinite(dh) && delaySec >= 3600 && delaySec <= 14 * 86400 && delaySec !== c.configDelay
  const slipN = Number(slip)
  const intN = Number(interval) * 60
  const buysN = Number(buys)
  const limitsOk = whole(slip) && slipN >= 10 && slipN <= 5000 && whole(interval) && intN >= 300 && intN <= 7 * 86400 && whole(buys) && buysN >= 1 && buysN <= 1000
  const keepers = cfg.data?.keepers ?? []

  return (
    <Section title="Fees and parameters" hint={readOnly ? 'Read from the contract now. Only the owner can change these.' : `Changes that only help users apply at once. A fee increase or a shorter delay is queued and applies after ${fmtDuration(c.configDelay)}, so users can cancel first.`}>
      <div className="divide-y divide-line/60 rounded-2xl bg-panel px-4">
        <Row label="Flat keeper fee (paid to whoever executes, in USDC)" value={`${formatToken(c.keeperFlatFee, q.decimals, 6)} ${q.symbol} per execution, ceiling ${formatToken(MAX_KEEPER_FLAT_FEE, q.decimals, 6)} ${q.symbol}`} />
        <Row label="Keeper fee on output (older percentage fee)" value={`${pct(c.keeperFeeBps)} of output, ceiling ${pct(MAX_KEEPER_FEE)}`} />
        <Row label="Protocol fee (paid to the treasury)" value={`${pct(c.platformFeeBps)} paid in USDC, ceiling ${pct(MAX_PLATFORM_FEE)}`} />
        <Row label="Treasury" value={<AddressLink network={network} address={c.treasury} />} />
        <Row label="Config change delay" value={fmtDuration(c.configDelay)} />
        <Row label="Slippage ceiling for users" value={pct(c.maxSlippageBps)} />
        <Row label="Shortest DCA interval" value={fmtDuration(c.minDcaInterval)} />
        <Row label="Most buys in one DCA plan" value={String(c.maxDcaBuys)} />
        <Row label="Minimum order size" value={c.minOrderQuote === 0n ? 'None' : `${formatToken(c.minOrderQuote, q.decimals, 6)} ${q.symbol}`} />
        <Row label="Keeper allowlist" value={<Badge tone={c.keeperAllowlistEnabled ? 'warn' : 'up'}>{c.keeperAllowlistEnabled ? 'On: only listed keepers execute' : 'Off: anyone can execute'}</Badge>} />
      </div>

      {!readOnly && (
      <>
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div className="space-y-2">
          <Field label={`Flat keeper fee in ${q.symbol} (0 to ${formatToken(MAX_KEEPER_FLAT_FEE, q.decimals, 6)})`} placeholder={formatToken(c.keeperFlatFee, q.decimals, 6)} value={flatFee} onChange={(e) => setFlatFee(e.target.value.trim())} right={q.symbol} error={flatFee !== '' && !flatOk ? 'An amount up to the ceiling, not the current value' : null} />
          <Button variant="ghost" className="w-full" disabled={busy || !flatOk} onClick={() => void (flatUnits !== null && flatUnits < c.keeperFlatFee ? run('Lower flat keeper fee', 'setKeeperFlatFee', [flatUnits]) : run('Queue flat keeper fee raise', 'queueParam', [KIND_KEEPER_FLAT_FEE, flatUnits ?? 0n]))}>
            {flatOk && flatUnits !== null && flatUnits > c.keeperFlatFee ? 'Queue the raise' : 'Lower now'}
          </Button>
          <p className="text-[11px] text-mute">Taken in USDC from the output of a sell and from the spend of a buy or DCA purchase, never more than a tenth of the swap. It pays the keeper's gas.</p>
        </div>
        <div className="space-y-2">
          <Field label={`Keeper fee in bps (0 to ${MAX_KEEPER_FEE})`} placeholder={String(c.keeperFeeBps)} value={keeperFee} onChange={(e) => setKeeperFee(e.target.value)} right="bps" error={keeperFee !== '' && !kfOk ? `Whole number 0 to ${MAX_KEEPER_FEE}, not the current value` : null} />
          <Button variant="ghost" className="w-full" disabled={busy || !kfOk} onClick={() => void (kf < c.keeperFeeBps ? run('Lower keeper fee', 'setKeeperFeeBps', [kf]) : run('Queue keeper fee raise', 'queueParam', [KIND_KEEPER_FEE, BigInt(kf)]))}>
            {kfOk && kf > c.keeperFeeBps ? 'Queue the raise' : 'Lower now'}
          </Button>
        </div>
        <div className="space-y-2">
          <Field label={`Protocol fee in bps (0 to ${MAX_PLATFORM_FEE})`} placeholder={String(c.platformFeeBps)} value={platformFee} onChange={(e) => setPlatformFee(e.target.value)} right="bps" error={platformFee !== '' && !pfOk ? `Whole number 0 to ${MAX_PLATFORM_FEE}, not the current value` : null} />
          <Button variant="ghost" className="w-full" disabled={busy || !pfOk} onClick={() => void (pf < c.platformFeeBps ? run('Lower protocol fee', 'setPlatformFeeBps', [pf]) : run('Queue protocol fee raise', 'queueParam', [KIND_PLATFORM_FEE, BigInt(pf)]))}>
            {pfOk && pf > c.platformFeeBps ? 'Queue the raise' : 'Lower now'}
          </Button>
          <p className="text-[11px] text-mute">The fee comes out of the swap output, so users with a tight slippage setting see their order refused instead of filled. Keep it small.</p>
        </div>

        <div className="space-y-2">
          <Field label="Treasury address (receives the protocol fee)" placeholder="0x... wallet or multisig" value={treasury} onChange={(e) => setTreasury(e.target.value.trim())} error={treasury !== '' && !isAddress(treasury) ? 'Not an address' : null} />
          <Button variant="ghost" className="w-full" disabled={busy || !isAddress(treasury)} onClick={() => void run('Set treasury', 'setTreasury', [treasury])}>
            Set treasury
          </Button>
          <p className="text-[11px] text-mute">Takes effect at once. It never touches escrow. Current: {shortAddr(c.treasury)}.</p>
        </div>
        <div className="space-y-2">
          <Field label="Config change delay in hours (1 to 336)" placeholder={String(c.configDelay / 3600)} value={delayHours} onChange={(e) => setDelayHours(e.target.value)} right="hours" error={delayHours !== '' && !delayOk ? 'Between 1 and 336 hours, not the current value' : null} />
          <Button variant="ghost" className="w-full" disabled={busy || !delayOk} onClick={() => void (delaySec > c.configDelay ? run('Raise config delay', 'setConfigDelay', [delaySec]) : run('Queue shorter delay', 'queueParam', [KIND_DELAY, BigInt(delaySec)]))}>
            {delayOk && delaySec < c.configDelay ? 'Queue the shorter delay' : 'Raise now'}
          </Button>
          <p className="text-[11px] text-mute">A longer delay protects users more and applies at once. A shorter one waits out the current delay.</p>
        </div>
      </div>

      <div className="mt-5 border-t border-line/60 pt-4">
        <h3 className="mb-2 text-xs font-medium text-mute">Limits for new orders and plans</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Slippage ceiling (bps, 10 to 5000)" placeholder={String(c.maxSlippageBps)} value={slip} onChange={(e) => setSlip(e.target.value)} right="bps" />
          <Field label="Shortest DCA gap (minutes, 5 to 10080)" placeholder={String(c.minDcaInterval / 60)} value={interval} onChange={(e) => setIntervalMin(e.target.value)} right="min" />
          <Field label="Most DCA buys (1 to 1000)" placeholder={String(c.maxDcaBuys)} value={buys} onChange={(e) => setBuys(e.target.value)} />
        </div>
        <Button variant="ghost" className="mt-2 w-full sm:w-auto" disabled={busy || !limitsOk} onClick={() => void run('Set limits', 'setLimits', [slipN, intN, buysN])}>
          Set all three limits
        </Button>
        <p className="mt-1 text-[11px] text-mute">Fill all three. They shape orders and plans created afterwards and never touch escrow.</p>
      </div>

      <div className="mt-5 border-t border-line/60 pt-4">
        <h3 className="mb-2 text-xs font-medium text-mute">Who may execute</h3>
        <p className="mb-2 text-[11px] text-mute">By default anyone can run a keeper, which keeps orders filling even if yours stops. With the allowlist on, only the keepers below can execute. Users can always cancel and get a refund.</p>
        <Button variant={c.keeperAllowlistEnabled ? 'primary' : 'danger'} className="w-full sm:w-auto" disabled={busy} onClick={() => void run(c.keeperAllowlistEnabled ? 'Open execution to anyone' : 'Restrict execution to the allowlist', 'setKeeperAllowlistEnabled', [!c.keeperAllowlistEnabled])}>
          {c.keeperAllowlistEnabled ? 'Open execution to anyone' : 'Restrict to the allowlist'}
        </Button>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <div className="min-w-0 flex-1">
            <Field label="Keeper wallet address" placeholder="0x..." value={keeper} onChange={(e) => setKeeper(e.target.value.trim())} error={keeper !== '' && !isAddress(keeper) ? 'Not an address' : null} />
          </div>
          <div className="flex items-end gap-2">
            <Button variant="primary" disabled={busy || !isAddress(keeper)} onClick={() => void run('Authorize keeper', 'setKeeper', [keeper, true])}>
              Authorize
            </Button>
            <Button variant="ghost" disabled={busy || !isAddress(keeper)} onClick={() => void run('Remove keeper', 'setKeeper', [keeper, false])}>
              Remove
            </Button>
          </div>
        </div>
        {keepers.length > 0 && (
          <ul className="mt-3 space-y-1.5 text-xs">
            {keepers.map((k) => (
              <li key={k.keeper} className="flex items-center gap-2">
                <AddressLink network={network} address={k.keeper} />
                <Badge tone={k.authorized ? 'up' : 'mute'}>{k.authorized ? 'Authorized' : 'Removed'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
      </>
      )}
    </Section>
  )
}
