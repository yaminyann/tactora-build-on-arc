/** The Agent's settings, used by the page's side menu and by its sheet on small screens. */
import { ShieldCheck } from 'lucide-react'
import { useNowSeconds } from '@/trading/hooks'
import { useSettings } from '@/trading/settings'
import { isGrantActive } from '@/trading/agent-permission'
import { Switch } from '../ui'
import { PermissionBadge } from './cards'
import type { AgentSession } from './useAgentSession'

export const SAFETY = 'Your wallet signs every transaction. The agent never holds keys.'

/** The permission at a glance: whether it is granted and how much of today's limit is used. Opens the full panel. */
export function PermissionRow({ a }: { a: AgentSession }) {
  const p = useSettings().agent
  const active = isGrantActive(p, useNowSeconds(10_000) * 1000)
  const used = p.dailyLimit > 0 ? Math.min(100, (a.spent / p.dailyLimit) * 100) : 0
  return (
    <button type="button" onClick={() => a.setSheet('permission')} className="press w-full rounded-2xl px-2.5 py-2 text-left hover:bg-panel/70">
      <span className="flex items-center gap-2.5">
        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-[13px] font-semibold">Permission</span>
        <PermissionBadge permission={p} />
      </span>
      {active && (
        <span className="mt-1.5 block pl-[26px]">
          <span className="block h-1 overflow-hidden rounded-full bg-raised">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${used}%` }} />
          </span>
          <span className="num mt-1 block text-[11px] text-mute">
            {a.spent.toLocaleString(undefined, { maximumFractionDigits: 2 })} of {p.dailyLimit} USDC used today
          </span>
        </span>
      )}
    </button>
  )
}

/** Voice replies, and what the optional chat model may see. */
export function Toggles({ a }: { a: AgentSession }) {
  return (
    <>
      {a.canSpeak && <Switch checked={!a.muted} onChange={(on) => a.setMuted(!on)} label="Voice replies" />}
      {a.modelOn && <Switch checked={a.shareAccount} onChange={a.setShareAccount} label="Share holdings" hint="With the chat model: rounded amounts and order counts, never your address or prices." />}
    </>
  )
}
