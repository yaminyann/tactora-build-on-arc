import { useState, type ReactNode } from 'react'
import { clsx } from 'clsx'

/**
 * A small, safe Markdown reader for chat replies: paragraphs, bullet and numbered lists, bold, inline code and pipe tables.
 * It builds React elements and never sets HTML, so nothing a model or a stored message contains can run as script or load
 * anything. Links, images and raw HTML are not supported and show as plain text.
 */

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g
  let last = 0
  let i = 0
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const tok = m[0]
    if (tok.startsWith('**')) out.push(<strong key={`${key}-${i++}`}>{tok.slice(2, -2)}</strong>)
    else out.push(<code key={`${key}-${i++}`} className="num rounded bg-raised px-1 py-0.5 text-[0.92em]">{tok.slice(1, -1)}</code>)
    last = at + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const splitRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
const isDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)

/** A fenced code block (for JSON and other raw output): plain text only, with a button that copies it. */
function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-line bg-raised">
      <div className="flex items-center justify-between border-b border-line px-2.5 py-1 text-[11px] text-mute">
        <span>{lang || 'text'}</span>
        <button type="button" onClick={copy} className="min-h-[28px] rounded px-2 font-semibold text-ink hover:bg-panel">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="thin-scroll max-h-80 overflow-auto p-3 text-xs leading-relaxed">
        <code className="num">{code}</code>
      </pre>
    </div>
  )
}

export function MarkdownTable({ head, rows, className }: { head: string[]; rows: string[][]; className?: string }) {
  return (
    <div className={clsx('thin-scroll overflow-x-auto rounded-lg border border-line', className)}>
      <table className="w-full min-w-[480px] border-collapse text-left text-xs">
        <thead className="bg-raised text-mute">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="whitespace-nowrap px-2.5 py-2 font-semibold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line/70">
              {head.map((_, j) => (
                <td key={j} className="num whitespace-nowrap px-2.5 py-2">{r[j] ?? '-'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Markdown({ text, className }: { text: string; className?: string }) {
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
    // A fenced block: everything up to the closing fence is shown as it is.
    const fence = /^\s*```\s*([\w-]*)\s*$/.exec(line)
    if (fence) {
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++])
      i++
      blocks.push(<CodeBlock key={k++} code={code.join('\n')} lang={fence[1]} />)
      continue
    }
    // Table: a header row, a divider row, then rows.
    if (line.includes('|') && i + 1 < lines.length && isDivider(lines[i + 1])) {
      const head = splitRow(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]))
      blocks.push(<MarkdownTable key={k++} head={head} rows={rows} className="my-2" />)
      continue
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ''))
      blocks.push(
        <ul key={k++} className="my-1.5 list-disc space-y-0.5 pl-5">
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
        <ol key={k++} className="my-1.5 list-decimal space-y-0.5 pl-5">
          {items.map((t, j) => (
            <li key={j}>{inline(t, `o${k}-${j}`)}</li>
          ))}
        </ol>,
      )
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && isDivider(lines[i + 1])) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])) para.push(lines[i++])
    blocks.push(
      <p key={k++} className="my-1 first:mt-0 last:mb-0">
        {para.map((t, j) => (
          <span key={j}>
            {j > 0 && <br />}
            {inline(t, `p${k}-${j}`)}
          </span>
        ))}
      </p>,
    )
  }
  return <div className={clsx('break-words', className)}>{blocks}</div>
}
