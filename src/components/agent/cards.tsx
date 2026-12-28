/** The cards of the Agent conversation: the proposal to confirm, the one-time permission, and the small parts they share. */
import { useState, type ReactNode } from 'react'
import { ExternalLink, Loader2, Pencil, RotateCcw } from 'lucide-react'
import { clsx } from 'clsx'
import { buildTxExplorerUrl } from '@/onchain-facts'
import type { NetworkConfig } from '@/trading/networks'
import { useNowSeconds } from '@/trading/hooks'
import { useSettings } from '@/trading/settings'
import { describeIntent } from '@/trading/agent/summary'
import { pct } from '@/trading/agent/fees'
import { tr } from '@/trading/agent/lang'
import { walletPrompt } from '@/trading/agent/formats'
import { DEFAULT_AGENT, DURATIONS, isGrantActive, SCOPE_LABEL, type AgentMode, type AgentPermission, type AgentScope } from '@/trading/agent-permission'
import { Badge, Button, Field, Segmented, Switch } from '../ui'
import type { ConfirmMsg } from './useAgentSession'

/** The surface of a card inside the conversation. */
export const CARD = 'min-w-0 rounded-2xl border border-line bg-panel p-3.5 text-sm shadow-card'

/** Forgets what was spent today against the daily limit. */
export function forgetSpentToday() {
  try {
    localStorage.removeItem('lumarc-agent-usage-v1')
  } catch {
    /* storage blocked: nothing was remembered */
  }
}

/** Labelled values in a grid. Used for the interpreted strategy and for the exact terms. */
export function Fields({ fields, dense }: { fields: [string, string][]; dense?: boolean }) {
  return (
    <dl className="flex flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line">
      {fields.map(([k, v], i) => (
        <div key={`${k}-${i}`} className={clsx('min-w-0 grow bg-raised px-2.5 py-1.5', dense ? 'basis-[7rem]' : 'basis-[8rem]')}>
          <dt className="text-[11px] text-mute">{k}</dt>
          <dd className="num mt-0.5 break-words text-[13px] font-semibold">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** One-time permission form. It never touches keys: the wallet still signs every transaction. */
export function GrantForm({ initial, onGrant }: { initial: AgentPermission; onGrant: (p: AgentPermission) => void }) {
  const [duration, setDuration] = useState<(typeof DURATIONS)[number]['id']>('24h')
  const [mode, setMode] = useState<AgentMode>(initial.mode)
  const [maxCmd, setMaxCmd] = useState(String(initial.maxPerCommand))
  const [daily, setDaily] = useState(String(initial.dailyLimit))
  const [scopes, setScopes] = useState(initial.scopes)
  const maxN = Number(maxCmd)
  const dayN = Number(daily)
  const valid = Number.isFinite(maxN) && maxN > 0 && Number.isFinite(dayN) && dayN >= maxN

  const grant = () => {
    const d = DURATIONS.find((x) => x.id === duration)!
    const now = Date.now()
    // "This tab only" is kept as a short grant that the page also drops when it closes.
    const expiresAt = d.ms === 0 ? null : d.ms === -1 ? now + 12 * 3_600_000 : now + d.ms
    onGrant({ granted: true, grantedAt: now, expiresAt, mode, maxPerCommand: maxN, dailyLimit: dayN, scopes })
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-1.5 text-xs font-semibold">How long</div>
        <div className="flex flex-wrap gap-2">
          {DURATIONS.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setDuration(d.id)}
              aria-pressed={duration === d.id}
              className={clsx('press min-h-[44px] rounded-lg border px-3 text-xs font-semibold', duration === d.id ? 'border-transparent bg-accent text-accent-ink' : 'border-control bg-panel hover:bg-raised')}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1.5 text-xs font-semibold">Before each command runs</div>
        <Segmented className="w-full" value={mode} onChange={setMode} options={[{ id: 'confirm', label: 'Ask "is this exact?"' }, { id: 'auto', label: 'Run inside limits' }]} />
        <p className="mt-1.5 text-xs text-mute">{mode === 'confirm' ? 'The agent reads every command back and waits for your yes.' : 'Commands inside the limits run right after the readback. Anything bigger, or anything it cannot price, still waits for your yes.'}</p>
      </div>

      {/* Fits the column it is in: two side by side only when there is room, whatever the window. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3">
        <Field label="Largest command" value={maxCmd} onChange={(e) => setMaxCmd(e.target.value)} right="USDC" error={maxCmd !== '' && !(maxN > 0) ? 'Above 0' : null} />
        <Field label="Largest per day" value={daily} onChange={(e) => setDaily(e.target.value)} right="USDC" error={daily !== '' && !(dayN >= maxN) ? 'At least the per-command limit' : null} />
      </div>

      <div>
        <div className="mb-1 text-xs font-semibold">What it may do</div>
        <div className="divide-y divide-line rounded-lg border border-line px-3">
          {(Object.keys(SCOPE_LABEL) as AgentScope[]).map((k) => (
            <Switch key={k} checked={scopes[k]} onChange={(v) => setScopes({ ...scopes, [k]: v })} label={SCOPE_LABEL[k]} />
          ))}
        </div>
      </div>

      <Button variant="primary" className="w-full" disabled={!valid} onClick={grant}>
        Allow the agent
      </Button>
      <p className="text-xs text-mute">Your wallet still asks you to approve every transaction. You can change or revoke this at any time.</p>
    </div>
  )
}

export function PermissionBadge({ permission }: { permission: AgentPermission }) {
  const active = isGrantActive(permission, useNowSeconds(10_000) * 1000)
  return <Badge tone={active ? 'up' : permission.granted ? 'down' : 'mute'}>{active ? 'Granted' : permission.granted ? 'Expired' : 'Not granted'}</Badge>
}

/** The grant in full: what it allows and until when, with Change, Revoke and the form. */
export function PermissionPanel({ spent, onReset }: { spent: number; onReset: () => void }) {
  const s = useSettings()
  const p = s.agent
  const active = isGrantActive(p, useNowSeconds(10_000) * 1000)
  const [editing, setEditing] = useState(false)
  const used = p.dailyLimit > 0 ? Math.min(100, (spent / p.dailyLimit) * 100) : 0

  const row = (k: string, v: ReactNode) => (
    <div className="flex items-center justify-between gap-3 border-b border-line py-2 text-xs last:border-b-0">
      <span className="text-mute">{k}</span>
      <span className="num text-right font-semibold">{v}</span>
    </div>
  )

  if (!active || editing) {
    return (
      <div>
        <p className="mb-3 text-xs text-mute">Grant it once. It keeps working inside the limits you set, until it expires or you revoke it.</p>
        <GrantForm
          initial={p.granted ? p : DEFAULT_AGENT}
          onGrant={(next) => {
            s.setAgent(next)
            setEditing(false)
          }}
        />
      </div>
    )
  }

  return (
    <div>
      <div className="rounded-lg border border-line px-3">
        {row('Status', <PermissionBadge permission={p} />)}
        {row('Until', p.expiresAt ? new Date(p.expiresAt).toLocaleString() : 'You revoke it')}
        {row('Before running', p.mode === 'auto' ? 'Run inside limits' : 'Ask "is this exact?"')}
        {row('Largest command', `${p.maxPerCommand} USDC`)}
        {row('Largest per day', `${p.dailyLimit} USDC`)}
        {row('Used today', `${spent.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC`)}
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-raised" role="img" aria-label={`${Math.round(used)} percent of today's limit used`}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${used}%` }} />
      </div>
      <div className="mt-3 flex gap-2">
        <Button className="flex-1" onClick={() => setEditing(true)}>
          Change
        </Button>
        <Button variant="danger" className="flex-1" onClick={() => s.setAgent({ ...p, granted: false })}>
          Revoke
        </Button>
      </div>
      <button
        className="mt-2 min-h-[32px] text-xs font-semibold underline underline-offset-2"
        onClick={() => {
          forgetSpentToday()
          onReset()
        }}
      >
        Reset today's usage
      </button>
    </div>
  )
}

/** The grouped command examples. Picking one puts it in the box. */
export function CommandList({ groups, onPick }: { groups: { group: string; items: string[] }[]; onPick: (command: string) => void }) {
  return (
    <div className="divide-y divide-line overflow-hidden rounded-xl border border-line">
      {groups.map((g, i) => (
        <details key={g.group} open={i === 0} className="group">
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between px-3 text-sm font-semibold hover:bg-raised">
            {g.group}
            <span className="num text-xs font-normal text-mute group-open:hidden">{g.items.length}</span>
          </summary>
          <ul className="space-y-1.5 px-2 pb-2">
            {g.items.map((c) => (
              <li key={c}>
                <button onClick={() => onPick(c)} className="num min-h-[40px] w-full rounded-lg border border-line bg-raised px-2.5 text-left text-xs hover:border-control">
                  {c}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  )
}

const STATE_TAG: Record<ConfirmMsg['state'], { label: string; tone: 'accent' | 'warn' | 'up' | 'down' | 'mute' }> = {
  waiting: { label: 'Proposal', tone: 'accent' },
  running: { label: 'Waiting for wallet', tone: 'warn' },
  done: { label: 'Confirmed', tone: 'up' },
  failed: { label: 'Failed', tone: 'down' },
  cancelled: { label: 'Not sent', tone: 'mute' },
}

/** The order confirmation card: the exact terms, the fee breakdown, any small-order warning, and the two buttons that matter. */
export function ConfirmCard({ m, network, symbols, onConfirm, onCancel, onEdit }: { m: ConfirmMsg; network: NetworkConfig; symbols: string[]; onConfirm: () => void; onCancel: () => void; onEdit: () => void }) {
  const tag = STATE_TAG[m.state]
  const view = describeIntent(m.intent, symbols)
  const fees = m.plan.fees
  const lang = m.lang
  return (
    <div className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{m.plan.title}</h3>
        <Badge tone={tag.tone}>{tag.label}</Badge>
      </div>
      {m.state === 'waiting' && <p className="mt-0.5 text-xs text-mute">{tr(lang, 'proposalNote')}</p>}
      {m.note && m.state !== 'cancelled' && <p className="mt-1 text-xs font-semibold text-warn">{m.note}</p>}

      <div className="mt-2.5">
        <div className="mb-1 text-xs font-semibold">{tr(lang, 'reviewTitle')}</div>
        <Fields fields={m.plan.lines} />
      </div>

      {fees && (
        <div className="mt-2.5">
          <div className="mb-1 text-xs font-semibold">{tr(lang, 'feeBreakdown')}</div>
          <Fields
            dense
            fields={[
              [tr(lang, 'protocolFee'), fees.protocol],
              [tr(lang, 'flatFee'), fees.flat],
              ...(fees.keeperBps > 0 ? ([['Keeper fee', pct(fees.keeperBps)]] as [string, string][]) : []),
              [tr(lang, 'totalFees'), fees.total],
            ]}
          />
        </div>
      )}
      {fees?.small && m.state === 'waiting' && (
        <p className="mt-2 rounded-lg border border-warn/60 bg-raised px-3 py-2 text-xs font-semibold" role="alert">
          {tr(lang, 'smallOrder', { pct: pct(fees.totalBps), slip: pct(fees.slippageBps) })}
        </p>
      )}

      {view && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-mute">How I read your request</summary>
          <div className="mt-1.5">
            <Fields fields={view.fields} dense />
          </div>
        </details>
      )}

      {m.plan.warnings.length > 0 && m.state === 'waiting' && (
        <ul className="mt-2 space-y-1 rounded-lg border border-line bg-raised p-2.5 text-xs text-mute">
          {m.plan.warnings.map((w) => (
            <li key={w} className="flex gap-2">
              <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warn" aria-hidden="true" />
              {w}
            </li>
          ))}
        </ul>
      )}

      {m.state === 'waiting' && (
        <div className="mt-2 rounded-lg border border-line bg-raised p-2.5 text-xs" data-testid="wallet-prompt">
          <div className="font-semibold">Your wallet will ask: {walletPrompt(m.plan).headline}</div>
          <p className="mt-0.5 text-mute">{walletPrompt(m.plan).detail}</p>
        </div>
      )}

      {m.state === 'waiting' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" className="min-h-[44px] min-w-[10rem] flex-1" onClick={onConfirm}>
            {tr(lang, 'confirmSign')}
          </Button>
          <Button className="min-h-[44px]" onClick={onEdit}>
            <Pencil className="h-4 w-4" aria-hidden="true" /> {tr(lang, 'edit')}
          </Button>
          <Button className="min-h-[44px]" onClick={onCancel}>
            {tr(lang, 'cancel')}
          </Button>
        </div>
      )}
      {m.state === 'running' && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-raised px-3 py-2 text-xs font-semibold" role="status">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          <span>
            {m.auto ? 'Running inside your limits. ' : ''}
            {m.progress}
          </span>
        </div>
      )}
      {m.state === 'done' && m.result && (
        <div className="mt-3 space-y-1 rounded-lg border border-line bg-raised p-2.5 text-xs">
          <div className="font-semibold text-up">{m.result.summary}</div>
          {m.result.hashes.map((h) => (
            <a key={h} href={buildTxExplorerUrl(network.chainId, h)} target="_blank" rel="noopener noreferrer" className="num flex items-center gap-1 underline underline-offset-2">
              {h.slice(0, 10)}...{h.slice(-6)} <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ))}
        </div>
      )}
      {m.state === 'failed' && (
        <div className="mt-3 space-y-2">
          <div className="rounded-lg border border-down/50 bg-raised p-2.5 text-xs font-semibold text-down" role="alert">
            Nothing was completed: {m.error}
          </div>
          <Button onClick={onEdit}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> Edit and try again
          </Button>
        </div>
      )}
      {m.state === 'cancelled' && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-mute">
          <span>{m.note ?? tr(lang, 'cancelled')}</span>
          <button onClick={onEdit} className="min-h-[32px] font-semibold text-ink underline underline-offset-2">
            Use this command again
          </button>
        </div>
      )}
    </div>
  )
}
