import { useState, type ReactNode } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'

/** Writes to the clipboard, with the old textarea route for pages that are not on https. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    } catch {
      return false
    }
  }
}

/** One click copies `value`. `label` names it for screen readers and the toast. */
export function CopyButton({ value, label, className }: { value: string; label: string; className?: string }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    const ok = await copyText(value)
    if (ok) {
      setDone(true)
      toast.success(`Copied ${label}`, { duration: 1600 })
      setTimeout(() => setDone(false), 1400)
    } else toast.error('Copy is blocked in this browser')
  }
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      onClick={() => void copy()}
      className={clsx('press grid h-9 w-9 shrink-0 place-items-center rounded-full text-mute hover:bg-raised hover:text-ink', className)}
    >
      {done ? <Check className="h-4 w-4 text-up" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
    </button>
  )
}

/** A label, its value in the mono font, and a copy button. */
export function ValueRow({ label, value, copy }: { label: string; value: string; copy?: string }) {
  return (
    <div className="flex min-h-[44px] items-center gap-2 border-t border-line first:border-t-0">
      <span className="w-14 shrink-0 text-xs text-mute">{label}</span>
      <code className="min-w-0 flex-1 break-all font-mono text-xs leading-snug text-ink" title={value}>
        {value}
      </code>
      <CopyButton value={copy ?? value} label={`${label} ${value}`} />
    </div>
  )
}

const pill = 'press inline-flex h-8 items-center gap-1.5 rounded-full bg-raised px-3 text-xs font-semibold text-ink hover:bg-control/50'

/** Download links for one asset. `download` names the saved file. */
export function DownloadLinks({ files }: { files: { label: string; href: string }[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {files.map((f) => (
        <a key={f.href} href={f.href} download={f.href.split('/').pop()} className={pill} aria-label={`Download ${f.label}, ${f.href.split('/').pop()}`}>
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {f.label}
        </a>
      ))}
    </span>
  )
}

export const TILE_BG = {
  light: 'bg-white',
  mist: 'bg-tactora-mist',
  dark: 'bg-tactora-deep',
  ink: 'bg-tactora-ink',
  indigo: 'bg-tactora-indigo',
  checker: 'bg-white',
} as const
export type TileBg = keyof typeof TILE_BG

/** A showcase card: the asset on a background, its name, and its download links. */
export function Tile({
  title,
  sub,
  src,
  files,
  bg = 'light',
  imgClass = 'max-h-24',
  minH = 'min-h-[176px]',
  className,
  children,
}: {
  title: string
  sub?: string
  src?: string
  files: { label: string; href: string }[]
  bg?: TileBg
  imgClass?: string
  minH?: string
  className?: string
  children?: ReactNode
}) {
  return (
    <figure className={clsx('flex flex-col overflow-hidden rounded-[22px] bg-panel shadow-card', className)}>
      <div className={clsx('grid flex-1 place-items-center px-6 py-8', minH, TILE_BG[bg])}>
        {children ?? <img src={src} alt={title} loading="lazy" decoding="async" draggable={false} className={clsx('h-auto w-auto max-w-full select-none object-contain', imgClass)} />}
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{title}</span>
          {sub && <span className="block text-xs text-mute">{sub}</span>}
        </span>
        <DownloadLinks files={files} />
      </figcaption>
    </figure>
  )
}

export function Section({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section id={`bk-${id}`} aria-labelledby={`bk-${id}-h`} className="scroll-mt-32">
      <h2 id={`bk-${id}-h`} className="text-3xl font-semibold tracking-tight md:text-4xl">
        {title}
      </h2>
      {intro && <p className="mt-2 max-w-2xl text-base text-mute">{intro}</p>}
      <div className="mt-6">{children}</div>
    </section>
  )
}

export function SubHead({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="mb-3 mt-10 first:mt-0">
      <h3 className="text-lg font-semibold">{children}</h3>
      {note && <p className="mt-0.5 max-w-2xl text-sm text-mute">{note}</p>}
    </div>
  )
}
