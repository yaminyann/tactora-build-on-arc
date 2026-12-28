/**
 * The Agent beside any page, opened from the header. It is the same conversation as the Agent page: on a wide window it sits
 * next to the page, on a smaller one over it, on a phone it fills the screen.
 */
import type { ReactNode } from 'react'
import { Maximize2, SquarePen, Volume2, VolumeX, X } from 'lucide-react'
import { clsx } from 'clsx'
import { useSettings } from '@/trading/settings'
import { Composer } from './Composer'
import { Conversation } from './Conversation'
import type { AgentSession } from './useAgentSession'

function HeadButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="press grid h-9 w-9 shrink-0 place-items-center rounded-full text-mute hover:bg-raised hover:text-ink disabled:opacity-40">
      {children}
    </button>
  )
}

export function AgentPanel({ a, beside, onClose }: { a: AgentSession; beside: boolean; onClose: () => void }) {
  const { setPage } = useSettings()
  const first = a.messages.find((m) => m.role === 'user')
  const title = first && 'text' in first ? first.text : 'New conversation'

  return (
    <aside
      id="agent-dock"
      aria-label="Agent"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) onClose()
      }}
      className={clsx('anim-dock fixed inset-0 flex flex-col pt-[env(safe-area-inset-top)] sm:left-auto sm:w-[360px] sm:border-l sm:border-line', beside ? 'z-40' : 'z-50 sm:shadow-hard-lg')}
      // A faint wash of the brand colour at the top, on the card colour.
      style={{ background: 'radial-gradient(120% 34% at 50% 0%, rgb(var(--brand) / 0.09), transparent 70%), rgb(var(--panel))' }}
    >
      <header className="flex h-[var(--header-h)] shrink-0 items-center gap-0.5 pl-4 pr-2">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={title}>
          {title}
        </h2>
        <HeadButton label="New chat" onClick={a.newChat} disabled={!a.canNewChat}>
          <SquarePen className="h-4 w-4" aria-hidden="true" />
        </HeadButton>
        {a.canSpeak && (
          <HeadButton label={a.muted ? 'Read replies aloud' : 'Stop reading replies aloud'} onClick={() => a.setMuted(!a.muted)}>
            {a.muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4 text-ink" aria-hidden="true" />}
          </HeadButton>
        )}
        {/* The page opens on this conversation, whatever tab was looked at there last. */}
        <HeadButton
          label="Open the Agent page"
          onClick={() => {
            a.setView('chat')
            setPage('agent')
          }}
        >
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </HeadButton>
        <HeadButton label="Close the Agent" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </HeadButton>
      </header>
      <Conversation a={a} variant="panel" />
      <Composer a={a} variant="panel" />
    </aside>
  )
}
