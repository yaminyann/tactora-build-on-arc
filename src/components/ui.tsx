import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, ArrowLeft, CheckCircle2, Info, Loader2, X } from 'lucide-react'
import { clsx } from 'clsx'

/** A white card. `glass` is the frosted panel that holds cards; `raised` adds a deeper lift for the one featured block. */
export function Panel({ className, children, raised, glass }: { className?: string; children: ReactNode; raised?: boolean; glass?: boolean }) {
  return <section className={clsx(glass ? 'glass rounded-[28px]' : 'rounded-[22px] bg-panel shadow-card', raised && 'shadow-hard', className)}>{children}</section>
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('animate-pulse rounded-xl bg-raised', className)} aria-hidden="true" />
}

type BtnVariant = 'primary' | 'ghost' | 'buy' | 'sell' | 'danger'

/** Pills. The main action is a near-black pill; everything else is a white one. */
export function Button({
  variant = 'ghost',
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; loading?: boolean }) {
  const styles: Record<BtnVariant, string> = {
    primary: 'bg-accent text-accent-ink hover:opacity-90',
    buy: 'bg-accent text-accent-ink hover:opacity-90',
    sell: 'bg-accent text-accent-ink hover:opacity-90',
    ghost: 'bg-panel text-ink shadow-hard-sm hover:bg-raised',
    danger: 'bg-panel text-down shadow-hard-sm hover:bg-raised',
  }
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={clsx('press inline-flex min-h-[48px] items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40', styles[variant], className)}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  )
}

/** A small grey pill, for quick amounts and filters. The chosen one is near-black. */
export function Chip({ active, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      aria-pressed={active}
      className={clsx('num min-h-[32px] rounded-full px-3 text-xs font-medium disabled:opacity-40', active ? 'bg-accent text-accent-ink' : 'bg-raised text-mute hover:text-ink', className)}
    >
      {children}
    </button>
  )
}

/** Tabs as one pill track. The chosen tab is a near-black pill. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  tone,
  className,
}: {
  value: T
  options: { id: T; label: string; disabled?: boolean }[]
  onChange: (v: T) => void
  tone?: (v: T) => string
  className?: string
}) {
  return (
    <div className={clsx('inline-flex gap-1 rounded-full bg-raised/80 p-1', className)} role="tablist">
      {options.map((o) => (
        <button
          key={String(o.id)}
          role="tab"
          aria-selected={o.id === value}
          disabled={o.disabled}
          onClick={() => onChange(o.id)}
          className={clsx(
            'min-h-[38px] flex-1 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-40',
            o.id === value ? 'bg-accent text-accent-ink shadow-hard-sm' : clsx('hover:bg-panel/60', tone?.(o.id) ?? 'text-ink'),
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A white card with a small label above a big number. The unit sits on the right. */
export function Field({
  label,
  hint,
  right,
  error,
  compact,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; right?: ReactNode; error?: string | null; compact?: boolean }) {
  return (
    <label className="block">
      {/* The wrapper draws the focus ring, so the bare input can hide its own. */}
      <span className={clsx('block bg-panel shadow-card focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[rgb(var(--ring))]', compact ? 'rounded-2xl px-3.5 pb-1.5 pt-2' : 'rounded-[20px] px-4 pb-3 pt-3', error && 'ring-1 ring-down')}>
        <span className="flex items-center justify-between gap-2 text-xs text-mute">
          <span>{label}</span>
          {hint && <span className="num">{hint}</span>}
        </span>
        <span className="mt-1 flex items-center gap-2">
          <input {...input} inputMode="decimal" autoComplete="off" className={clsx('num w-full min-w-0 bg-transparent font-medium leading-none text-ink outline-none placeholder:text-mute/50', compact ? 'min-h-[36px] text-[20px]' : 'min-h-[44px] text-[28px]')} />
          {right && <span className="shrink-0 text-sm font-semibold text-ink">{right}</span>}
        </span>
        {error && <span className="mt-1 block text-xs font-medium text-down">{error}</span>}
      </span>
    </label>
  )
}

export function Row({ label, value, tone, dense }: { label: ReactNode; value: ReactNode; tone?: 'up' | 'down' | 'mute'; dense?: boolean }) {
  return (
    <div className={clsx('flex items-baseline justify-between gap-3', dense ? 'py-0.5 text-xs' : 'py-1.5 text-[13px]')}>
      <span className="text-mute">{label}</span>
      <span className={clsx('num text-right font-semibold', tone === 'up' && 'text-up', tone === 'down' && 'text-down', tone === 'mute' && 'font-medium text-mute')}>{value}</span>
    </div>
  )
}

/** A message block. The icon is paired with text, so meaning never rests on colour alone. */
export function Notice({
  tone = 'info',
  title,
  children,
}: {
  tone?: 'info' | 'warn' | 'error' | 'ok'
  title?: string
  children?: ReactNode
}) {
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle
  const color = tone === 'ok' ? 'text-up' : tone === 'error' ? 'text-down' : tone === 'warn' ? 'text-warn' : 'text-ink'
  return (
    <div className="flex gap-2.5 rounded-2xl bg-raised/80 p-3 text-xs">
      <Icon className={clsx('mt-0.5 h-4 w-4 shrink-0', color)} aria-hidden="true" />
      <div className="min-w-0">
        {title && <div className="mb-0.5 font-semibold">{title}</div>}
        <div className="text-mute">{children}</div>
      </div>
    </div>
  )
}

/** A small status pill. Use it only for a real state or label. */
export function Badge({ children, tone = 'mute' }: { children: ReactNode; tone?: 'up' | 'down' | 'warn' | 'mute' | 'accent' }) {
  const tones = {
    up: 'bg-pill-up text-up',
    down: 'bg-pill-down text-down',
    warn: 'bg-[rgb(255_236_190)] text-[rgb(120_80_0)]',
    mute: 'bg-raised text-mute',
    accent: 'bg-accent text-accent-ink',
  }
  return <span className={clsx('inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold leading-none', tones[tone])}>{children}</span>
}

/** On/off switch with a label and optional hint. */
export function Switch({ checked, onChange, label, hint, disabled, compact }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean; compact?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className={clsx('flex min-h-[44px] items-center justify-between gap-3 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-50', compact ? '' : 'w-full')}>
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-xs text-mute">{hint}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className="num w-7 text-right text-[11px] font-semibold text-mute">{checked ? 'On' : 'Off'}</span>
        <span className={clsx('relative h-6 w-11 rounded-full', checked ? 'bg-accent' : 'bg-control/60')}>
          <span className={clsx('absolute top-[3px] h-[18px] w-[18px] rounded-full bg-panel shadow-hard-sm transition-all', checked ? 'left-[23px]' : 'left-[3px]')} />
        </span>
      </span>
    </button>
  )
}

/** A click on a toast while a dialog is open must not close the dialog behind it. */
const keepToasts = (e: { target: EventTarget | null; preventDefault: () => void }) => {
  if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]')) e.preventDefault()
}

const closeButton = 'press grid h-10 w-10 shrink-0 place-items-center rounded-full bg-raised text-mute hover:text-ink'

/** The head every dialog and side panel shares: a title, an optional line under it, and Close (with Back inside a panel's sub-view). */
function DialogHead({ title, description, actions, onBack }: { title: string; description?: ReactNode; actions?: ReactNode; onBack?: () => void }) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-4 border-b border-line px-5 py-4 sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        {onBack && (
          <button type="button" onClick={onBack} className={closeButton} aria-label="Back">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        <div className="min-w-0">
          <Dialog.Title className="truncate text-lg font-semibold leading-tight">{title}</Dialog.Title>
          {description && <Dialog.Description className="mt-1 text-xs text-mute">{description}</Dialog.Description>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {actions}
        <Dialog.Close className={closeButton} aria-label="Close">
          <X className="h-4 w-4" aria-hidden="true" />
        </Dialog.Close>
      </div>
    </header>
  )
}

/**
 * A dialog: roomy, with its own head and a body that scrolls. Radix handles focus (trapped and returned), Escape, the page
 * behind (no scroll) and screen readers. On a phone it rises from the bottom. `wide` is for tables and long text.
 */
export function Modal({ open, onClose, title, description, children, wide }: { open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-50 flex items-end justify-center bg-black/35 backdrop-blur-[3px] sm:items-center sm:p-4">
          <Dialog.Content
            {...(description ? {} : { 'aria-describedby': undefined })}
            onPointerDownOutside={keepToasts}
            onInteractOutside={keepToasts}
            className={clsx('anim-modal flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[28px] bg-panel text-ink shadow-hard-lg outline-none sm:max-h-[min(90dvh,760px)] sm:rounded-[28px]', wide ? 'sm:max-w-3xl' : 'sm:max-w-xl')}
          >
            <DialogHead title={title} description={description} />
            <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** A panel that slides in from the right edge (from the bottom on a phone), for things that stay beside the page: settings, the deposit. */
export function Sheet({ open, onClose, onBack, title, description, actions, footer, children, className }: { open: boolean; onClose: () => void; onBack?: () => void; title: string; description?: ReactNode; actions?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-50 flex items-end justify-end bg-black/30 sm:items-stretch sm:p-2">
          <Dialog.Content
            {...(description ? {} : { 'aria-describedby': undefined })}
            onPointerDownOutside={keepToasts}
            onInteractOutside={keepToasts}
            className={clsx('anim-sheet flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[28px] bg-panel text-ink shadow-hard-lg outline-none sm:max-h-none sm:w-[440px] sm:rounded-[28px]', className)}
          >
            <DialogHead title={title} description={description} actions={actions} onBack={onBack} />
            <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">{children}</div>
            {footer && <footer className="shrink-0 border-t border-line px-5 py-3 sm:px-6">{footer}</footer>}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-10 text-center">
      <div className="text-sm font-semibold">{title}</div>
      {children && <div className="max-w-sm text-xs text-mute">{children}</div>}
    </div>
  )
}
