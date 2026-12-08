/**
 * Visits every page with the test wallet and prints console errors, warnings and uncaught exceptions, on a desktop and a phone width.
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/audit-console.ts
 * Exit code 1 when anything was logged (known third-party noise is filtered in `IGNORE`).
 */
import { openSession, wait } from './social/session'

const IGNORE = [/favicon/i, /Download the React DevTools/i, /\[vite\]/i, /WebSocket connection to 'ws:\/\/localhost:5173/i]
const pages = process.argv.slice(2).length ? process.argv.slice(2) : ['#/trade', '#/bridge', '#/dashboard', '#/agent', '#/settings', '#/admin']
let bad = 0
for (const [w, h] of [
  [1440, 900],
  [390, 844],
] as const) {
  const s = await openSession(w, h, 1)
  const seen: string[] = []
  await s.c.send('Log.enable')
  s.c.on((m) => {
    const p = m.params as Record<string, unknown> | undefined
    if (m.method === 'Runtime.exceptionThrown') seen.push(`EXCEPTION ${JSON.stringify((p?.exceptionDetails as { exception?: { description?: string }; text?: string })?.exception?.description ?? (p?.exceptionDetails as { text?: string })?.text).slice(0, 300)}`)
    if (m.method === 'Runtime.consoleAPICalled' && (p?.type === 'error' || p?.type === 'warning')) seen.push(`${String(p.type).toUpperCase()} ${JSON.stringify((p.args as { value?: unknown; description?: string }[]).map((a) => (typeof a.value === "string" ? a.value : (a.description ?? JSON.stringify(a.value)))).join(' ')).slice(0, 300)}`)
    if (m.method === 'Log.entryAdded') {
      const e = p?.entry as { level?: string; text?: string; url?: string }
      if (e?.level === 'error') seen.push(`LOG ${e.text} ${e.url ?? ''}`.slice(0, 300))
    }
  })
  for (const page of pages) {
    seen.length = 0
    await s.go(page, 6000)
    const issues = [...new Set(seen)].filter((x) => !IGNORE.some((re) => re.test(x)))
    console.log(`${issues.length ? 'ISSUE' : 'ok   '} ${w}px ${page}`)
    for (const i of issues) console.log('   ' + i)
    bad += issues.length
  }
  await s.close()
  await wait(500)
}
process.exit(bad ? 1 : 0)
