import { Fragment, type ReactNode } from 'react'
import { clsx } from 'clsx'
import { CopyButton } from '../brandkit/parts'

/*
 * A small Markdown reader for the docs pages: ## and ### headings, paragraphs, bullet and numbered lists, > notes, fenced code,
 * pipe tables, **bold**, `code` and [links](an https address) or [links](/docs/page). It builds React elements and never sets HTML, and
 * only https and in-app links are allowed, so content cannot run script or load anything.
 */

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export function headingsOf(md: string): { id: string; text: string }[] {
  return md
    .split('\n')
    .filter((l) => /^## /.test(l))
    .map((l) => ({ text: l.slice(3).trim(), id: slug(l.slice(3)) }))
}

function safeHref(href: string): string | null {
  // An address on this site: one slash, then letters, digits, dashes and more slashes (never `//`, which would leave the site).
  if (/^\/(?!\/)[a-z0-9\-/]*$/i.test(href)) return href
  if (/^https:\/\/[^\s]+$/.test(href)) return href
  return null
}

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g
  let last = 0
  let i = 0
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const tok = m[0]
    const k = `${key}-${i++}`
    if (tok.startsWith('**')) out.push(<strong key={k}>{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={k} className="rounded-md bg-raised px-1.5 py-0.5 font-mono text-[0.88em]">{tok.slice(1, -1)}</code>)
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)!
      const safe = safeHref(href)
      if (!safe) out.push(label)
      else if (safe.startsWith('/')) out.push(<a key={k} href={safe} className="font-semibold text-brand underline-offset-2 hover:underline">{label}</a>)
      else out.push(<a key={k} href={safe} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline-offset-2 hover:underline">{label}</a>)
    }
    last = at + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const splitRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
const isDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)

export function Code({ code, lang, className }: { code: string; lang?: string; className?: string }) {
  return (
    <div className={clsx('my-4 overflow-hidden rounded-2xl border border-line bg-raised', className)}>
      <div className="flex items-center justify-between border-b border-line pl-4 pr-1.5 text-xs text-mute">
        <span>{lang || 'text'}</span>
        <CopyButton value={code} label="the code" className="h-8 w-8" />
      </div>
      <pre className="thin-scroll overflow-x-auto p-4 font-mono text-[13px] leading-6">
        <code>{code}</code>
      </pre>
    </div>
  )
}

export function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="thin-scroll my-4 overflow-x-auto rounded-2xl border border-line">
      <table className="w-full min-w-[520px] border-collapse text-left text-sm">
        <thead className="bg-raised text-mute">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="whitespace-nowrap px-4 py-2.5 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line align-top">
              {head.map((_, j) => (
                <td key={j} className="px-4 py-2.5">
                  {inline(r[j] ?? '', `t${i}-${j}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function DocText({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = /^\s*```\s*([\w-]*)\s*$/.exec(line)
    if (fence) {
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++])
      i++
      blocks.push(<Code key={k++} code={code.join('\n')} lang={fence[1]} />)
      continue
    }
    if (/^## /.test(line)) {
      const t = line.slice(3).trim()
      blocks.push(
        <h2 key={k++} id={`doc-${slug(t)}`} className="mt-10 scroll-mt-32 text-2xl font-semibold tracking-tight first:mt-0">
          {t}
        </h2>,
      )
      i++
      continue
    }
    if (/^### /.test(line)) {
      blocks.push(
        <h3 key={k++} className="mt-6 text-lg font-semibold">
          {line.slice(4).trim()}
        </h3>,
      )
      i++
      continue
    }
    if (/^>\s?/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''))
      blocks.push(
        <p key={k++} className="my-4 rounded-2xl bg-raised px-4 py-3 text-sm">
          {inline(q.join(' '), `q${k}`)}
        </p>,
      )
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isDivider(lines[i + 1])) {
      const head = splitRow(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]))
      blocks.push(<Table key={k++} head={head} rows={rows} />)
      continue
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ''))
      blocks.push(
        <ul key={k++} className="my-3 list-disc space-y-1.5 pl-5">
          {items.map((t, j) => (
            <li key={j}>{inline(t, `l${k}-${j}`)}</li>
          ))}
        </ul>,
      )
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''))
      blocks.push(
        <ol key={k++} className="my-3 list-decimal space-y-1.5 pl-5">
          {items.map((t, j) => (
            <li key={j}>{inline(t, `o${k}-${j}`)}</li>
          ))}
        </ol>,
      )
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*```/.test(lines[i]) &&
      !/^#{2,3} /.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isDivider(lines[i + 1])) &&
      !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])
    )
      para.push(lines[i++])
    blocks.push(
      <p key={k++} className="my-3 leading-relaxed">
        {para.map((t, j) => (
          <Fragment key={j}>
            {j > 0 && ' '}
            {inline(t, `p${k}-${j}`)}
          </Fragment>
        ))}
      </p>,
    )
  }
  return <div className={clsx('break-words text-[15px]', className)}>{blocks}</div>
}
