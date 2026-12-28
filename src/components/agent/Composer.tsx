/** The box to write in: follow-up buttons, the words, the command list, the permission limit, the microphone and send. */
import { useLayoutEffect, type KeyboardEvent } from 'react'
import { ArrowUp, Loader2, Mic, Plus, ShieldCheck, Square, X } from 'lucide-react'
import { clsx } from 'clsx'
import { useNowSeconds } from '@/trading/hooks'
import { useSettings } from '@/trading/settings'
import { isGrantActive } from '@/trading/agent-permission'
import { clock } from '@/trading/agent/voice'
import type { AgentVariant } from './Conversation'
import type { AgentSession } from './useAgentSession'

const round = 'press grid h-9 w-9 shrink-0 place-items-center rounded-full disabled:cursor-not-allowed disabled:opacity-40'

export function Composer({ a, variant }: { a: AgentSession; variant: AgentVariant }) {
  const p = useSettings().agent
  const active = isGrantActive(p, useNowSeconds(10_000) * 1000)
  const { input, inputRef, recorder, thinking, chips, voiceOn } = a

  // The box grows with what is written, up to a few lines, and shrinks again once it is sent.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`
  }, [input, recorder.state, inputRef])

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void a.submit(input)
    }
  }

  return (
    <div className={clsx('shrink-0 pb-3 pt-1', variant === 'page' ? 'mx-auto w-full max-w-3xl px-3 sm:px-5' : 'px-3')}>
      {chips.length > 0 && recorder.state === 'idle' && (
        <div className="-mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Suggestions">
          {chips.map((c) => (
            <button key={c.label + c.command} onClick={() => void a.submit(c.command, { display: c.label })} disabled={thinking} className="press min-h-[32px] shrink-0 whitespace-nowrap rounded-full border border-line bg-panel px-3 text-xs font-semibold shadow-card hover:bg-raised disabled:opacity-50">
              {c.label}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void a.submit(input)
        }}
      >
        <label className="sr-only" htmlFor="agent-command">
          Describe a strategy or type a command
        </label>
        <div className="rounded-[22px] border border-control/50 bg-panel p-2 shadow-card focus-within:border-control focus-within:ring-2 focus-within:ring-[rgb(var(--ring)/0.3)]">
          {recorder.state === 'recording' ? (
            <div className="flex min-h-[40px] items-center gap-3 px-2 text-sm" role="status">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-down" aria-hidden="true" />
              <span className="num font-semibold">Listening {clock(recorder.seconds)}</span>
              <span className="truncate text-xs text-mute">Square sends, X discards</span>
            </div>
          ) : recorder.state === 'sending' ? (
            <div className="flex min-h-[40px] items-center gap-2 px-2 text-sm text-mute" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Turning your voice into text...
            </div>
          ) : (
            <textarea
              id="agent-command"
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => a.setInput(e.target.value)}
              onKeyDown={onKey}
              placeholder="Ask or describe a trade"
              autoComplete="off"
              className="block max-h-32 min-h-[40px] w-full resize-none bg-transparent px-2 py-2 text-sm text-ink outline-none placeholder:text-mute"
            />
          )}
          <div className="mt-1 flex items-center gap-1.5">
            <button type="button" onClick={() => a.setSheet('commands')} aria-label="Commands" title="Commands" className={clsx(round, 'bg-raised text-ink hover:brightness-95 dark:hover:brightness-125')}>
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => a.setSheet('permission')} title="Permission and limits" className="press inline-flex h-9 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs font-semibold text-mute hover:bg-raised hover:text-ink">
              <ShieldCheck className={clsx('h-4 w-4 shrink-0', active && 'text-up')} aria-hidden="true" />
              <span className="truncate">{active ? `Up to ${p.maxPerCommand} USDC` : p.granted ? 'Permission expired' : 'Set permission'}</span>
            </button>
            <span className="flex-1" />
            {recorder.state === 'recording' ? (
              <>
                <button type="button" onClick={recorder.cancel} aria-label="Discard the recording" className={clsx(round, 'bg-raised hover:brightness-95')}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" onClick={recorder.stop} aria-label="Stop and send" className={clsx(round, 'bg-accent text-accent-ink hover:brightness-110')}>
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void recorder.start()}
                  disabled={!voiceOn || thinking || recorder.state === 'sending'}
                  aria-label="Speak your request"
                  title={voiceOn ? 'Speak your request. It becomes text and is reviewed like a typed one.' : 'Voice input is not set up on this backend'}
                  className={clsx(round, 'text-mute hover:bg-raised hover:text-ink')}
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                </button>
                {a.stoppable ? (
                  <button type="button" onClick={a.stop} aria-label="Stop the answer" className={clsx(round, 'bg-accent text-accent-ink hover:brightness-110')}>
                    <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  </button>
                ) : (
                  <button type="submit" disabled={!input.trim() || thinking || recorder.state === 'sending'} aria-label="Send" title="Enter sends, Shift and Enter adds a line" className={clsx(round, 'bg-accent text-accent-ink hover:brightness-110')}>
                    {thinking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="h-[18px] w-[18px]" aria-hidden="true" />}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </form>
      {a.modelOn && <p className="mt-1.5 text-center text-[11px] text-mute">AI answers can be wrong and are not financial advice.</p>}
    </div>
  )
}
