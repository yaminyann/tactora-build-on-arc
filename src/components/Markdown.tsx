import type { ReactNode } from 'react'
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
    while (i < lines.length && lines[i].trim() && !(lines[i].includes('|') && i + 1 < lines.length && isDivider(lines[i + 1])) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])) para.push(lines[i++])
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
