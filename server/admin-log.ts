/**
 * The server's own log, kept in memory for the admin panel: what the API, keeper, indexer and gateway printed, newest last.
 *
 * Everything the process writes with console.log, warn or error is copied into a ring buffer (the last 2,000 lines) as it is printed,
 * with its level and its source (the "[keeper@arc-testnet]" tag at the start of a line, when there is one). The admin panel reads it
 * a page at a time and can follow it live. It is a window onto the running process, not an archive: a restart empties it. What must
 * outlive a restart (model calls, voice clips, admin actions) goes to the database instead, see agent-events.ts.
 *
 * Lines are scrubbed on the way in: API keys, bearer tokens and long hex secrets that follow a key-like word never reach the buffer.
 */
export type LogLevel = 'info' | 'warn' | 'error'

export interface LogEntry {
  id: number
  at: number
  level: LogLevel
  source: string
  message: string
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\b(sk|or|AIza|gsk|pk)[-_][A-Za-z0-9_-]{12,}/g, '[key]'],
  [/AIza[A-Za-z0-9_-]{20,}/g, '[key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [token]'],
  [/((?:private[_ -]?key|secret|token|password|api[_ -]?key)["']?\s*[:=]\s*["']?)(0x)?[A-Za-z0-9+/=_-]{16,}/gi, '$1[hidden]'],
]

/** Removes anything that looks like a credential from one log line. */
export function scrub(line: string): string {
  let out = line
  for (const [re, to] of SECRET_PATTERNS) out = out.replace(re, to)
  return out.slice(0, 2_000)
}

export interface LogQuery {
  level?: LogLevel
  /** Only this source (the text inside the leading square brackets). */
  source?: string
  /** Case-insensitive text the message must contain. */
  q?: string
  page?: number
  limit?: number
}

export interface LogPage {
  rows: LogEntry[]
  page: number
  limit: number
  total: number
  pages: number
}

const RANK: Record<LogLevel, number> = { info: 0, warn: 1, error: 2 }

export class LogBuffer {
  private entries: LogEntry[] = []
  private nextId = 1
  private readonly listeners = new Set<(e: LogEntry) => void>()

  constructor(private readonly capacity = 2_000) {}

  push(level: LogLevel, text: string, at = Date.now()): LogEntry {
    const clean = scrub(text.replace(/\u001b\[[0-9;]*m/g, '').trim())
    const m = /^\[([^\]]{1,40})\]\s*/.exec(clean)
    const entry: LogEntry = { id: this.nextId++, at, level, source: m ? m[1] : 'api', message: m ? clean.slice(m[0].length) : clean }
    this.entries.push(entry)
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
    for (const l of this.listeners) {
      try {
        l(entry)
      } catch {
        /* one broken listener must not stop the others */
      }
    }
    return entry
  }

  get size(): number {
    return this.entries.length
  }

  /** The distinct sources seen, for the filter menu. */
  sources(): string[] {
    return [...new Set(this.entries.map((e) => e.source))].sort()
  }

  /** Counts per level over the whole buffer. */
  counts(): Record<LogLevel, number> {
    const c: Record<LogLevel, number> = { info: 0, warn: 0, error: 0 }
    for (const e of this.entries) c[e.level] += 1
    return c
  }

  /** Newest first, cut into pages. `level` means that level and worse. */
  query(q: LogQuery = {}): LogPage {
    const needle = q.q?.trim().toLowerCase()
    const min = q.level ? RANK[q.level] : 0
    const hits: LogEntry[] = []
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i]
      if (RANK[e.level] < min) continue
      if (q.source && e.source !== q.source) continue
      if (needle && !e.message.toLowerCase().includes(needle) && !e.source.toLowerCase().includes(needle)) continue
      hits.push(e)
    }
    const limit = Math.min(200, Math.max(1, Math.floor(q.limit ?? 50) || 50))
    const pages = Math.max(1, Math.ceil(hits.length / limit))
    const page = Math.min(Math.max(1, Math.floor(q.page ?? 1) || 1), pages)
    return { rows: hits.slice((page - 1) * limit, page * limit), page, limit, total: hits.length, pages }
  }

  /** Lines after `id`, oldest first, for a live view that reconnects. */
  since(id: number, limit = 200): LogEntry[] {
    return this.entries.filter((e) => e.id > id).slice(-limit)
  }

  subscribe(fn: (e: LogEntry) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
}

export const serverLog = new LogBuffer()

const fmt = (args: unknown[]) =>
  args
    .map((a) => {
      if (typeof a === 'string') return a
      if (a instanceof Error) return a.message
      try {
        return JSON.stringify(a)
      } catch {
        return String(a)
      }
    })
    .join(' ')

let captured = false

/** Copies everything the process prints into the buffer, once. The original output still goes where it went before. */
export function captureConsole(target: Pick<Console, 'log' | 'info' | 'warn' | 'error'> = console, buffer: LogBuffer = serverLog): void {
  if (captured && buffer === serverLog) return
  if (buffer === serverLog) captured = true
  const wrap = (name: 'log' | 'info' | 'warn' | 'error', level: LogLevel) => {
    const original = target[name].bind(target)
    target[name] = (...args: unknown[]) => {
      try {
        buffer.push(level, fmt(args))
      } catch {
        /* logging must never break the thing being logged */
      }
      original(...args)
    }
  }
  wrap('log', 'info')
  wrap('info', 'info')
  wrap('warn', 'warn')
  wrap('error', 'error')
}
