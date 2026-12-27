/**
 * Load test for the market data: many visitors arriving at once, each with its own address, opening Markets and then a
 * coin's Trade page and polling it the way the browser does. Reads only.
 *
 *   bun scripts/load-test-markets.ts --url http://localhost:3001 --users 1000 --ramp 10 --seconds 60
 *
 * Point --url at the API (add --via direct) or at nginx (--via proxy, the default for a /api address). The API needs
 * TRUSTED_PROXY_HOPS=2, as behind Coolify, so each simulated visitor has its own rate-limit bucket. With --metrics the
 * upstream call counts are read before and after (operator access: loopback, or ADMIN_TOKEN).
 */
const args = new Map<string, string>()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1] ?? '')

const url = (args.get('url') ?? 'http://localhost:3001').replace(/\/$/, '')
const direct = (args.get('via') ?? (url.endsWith('/api') ? 'proxy' : 'direct')) === 'direct'
const users = Number(args.get('users') ?? 1000)
const rampS = Number(args.get('ramp') ?? 10)
const seconds = Number(args.get('seconds') ?? 60)
const metricsUrl = args.get('metrics')
const Q = 'chainId=5042'

interface Sample {
  route: string
  ms: number
  status: number
  cache: string | null
}
const samples: Sample[] = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function get(user: number, path: string): Promise<unknown> {
  const ip = `10.${(user >> 16) & 255}.${(user >> 8) & 255}.${user & 255}`
  const started = performance.now()
  try {
    // Straight to the API, stand in for the proxy in front (two hops); behind nginx it adds its own entry.
    const res = await fetch(`${url}${path}`, { headers: { 'x-forwarded-for': direct ? `${ip}, 10.255.255.1` : ip } })
    const body: unknown = await res.json().catch(() => ({}))
    samples.push({ route: path.split('?')[0], ms: performance.now() - started, status: res.status, cache: res.headers.get('x-cache-status') })
    return body
  } catch {
    samples.push({ route: path.split('?')[0], ms: performance.now() - started, status: 0, cache: null })
    return {}
  }
}

async function visitor(user: number, tokens: string[], until: number): Promise<void> {
  await sleep(Math.random() * rampS * 1000)
  // The Markets page.
  await Promise.all([get(user, `/market/board?${Q}`), get(user, `/market/sparks?${Q}`), get(user, `/market/activity?${Q}`), get(user, `/market/trend?${Q}`), get(user, `/tokens?${Q}`)])
  await sleep(2000 + Math.random() * 4000)
  // A coin, the busiest ones most often.
  const token = tokens[Math.floor(Math.random() ** 2 * tokens.length)]
  const tf = ['1m', '5m', '15m', '1h', '1h', '1h', '4h', '1D'][Math.floor(Math.random() * 8)]
  const candles = `/market/candles?${Q}&token=${token}&tf=${tf}`
  let lastCandles = 0
  let lastStats = 0
  while (Date.now() < until) {
    const now = Date.now()
    const due: Promise<unknown>[] = [get(user, `/market/trades?${Q}&token=${token}`)]
    if (now - lastCandles >= (tf === '1m' || tf === '5m' ? 10_000 : 20_000)) {
      lastCandles = now
      due.push(get(user, candles))
    }
    if (now - lastStats >= 10_000) {
      lastStats = now
      due.push(get(user, `/market/token?${Q}&token=${token}`))
    }
    await Promise.all(due)
    await sleep(5000)
  }
}

const readMetrics = async () => {
  if (!metricsUrl) return null
  const res = await fetch(metricsUrl, { headers: process.env.ADMIN_TOKEN ? { authorization: `Bearer ${process.env.ADMIN_TOKEN}` } : {} })
  const m = (await res.json()) as { rpc?: { name: string; endpoints: { requests: number }[] }[]; marketSources?: { id: string; calls: number; rateLimited: number }[]; http?: { rateLimited: number } }
  return {
    rpc: m.rpc?.filter((p) => p.name.startsWith('market')).reduce((a, p) => a + p.endpoints.reduce((b, e) => b + e.requests, 0), 0) ?? 0,
    sources: Object.fromEntries((m.marketSources ?? []).map((s) => [s.id, { calls: s.calls, rateLimited: s.rateLimited }])),
    apiRateLimited: m.http?.rateLimited ?? 0,
  }
}

const board = (await (await fetch(`${url}/market/board?${Q}`)).json()) as { markets?: { token: string }[] }
const tokens = (board.markets ?? []).map((m) => m.token)
if (tokens.length === 0) throw new Error('the board has no markets; is the API up?')
const before = await readMetrics()
console.log(`[load] ${users} visitors over ${rampS}s, running ${seconds}s, ${tokens.length} markets, ${direct ? 'straight to the API' : 'through the proxy'}`)
const started = performance.now()
const until = Date.now() + seconds * 1000
await Promise.all(Array.from({ length: users }, (_, i) => visitor(i + 1, tokens, until)))
const elapsed = (performance.now() - started) / 1000
const after = await readMetrics()

const pct = (list: number[], p: number) => Math.round(list[Math.min(list.length - 1, Math.floor((p / 100) * list.length))] ?? 0)
const report = (name: string, list: Sample[]) => {
  const ms = list.map((s) => s.ms).sort((a, b) => a - b)
  const bad = list.filter((s) => s.status !== 200)
  const hits = list.filter((s) => s.cache === 'HIT' || s.cache === 'STALE' || s.cache === 'UPDATING').length
  console.log(
    `${name.padEnd(18)} ${String(list.length).padStart(6)} req  p50 ${String(pct(ms, 50)).padStart(5)}ms  p95 ${String(pct(ms, 95)).padStart(5)}ms  p99 ${String(pct(ms, 99)).padStart(5)}ms  not 200: ${bad.length}${bad.length ? ` (${[...new Set(bad.map((s) => s.status))].join(',')})` : ''}${direct ? '' : `  from nginx cache ${Math.round((hits / Math.max(1, list.length)) * 100)}%`}`,
  )
}
for (const route of [...new Set(samples.map((s) => s.route))].sort()) report(route, samples.filter((s) => s.route === route))
report('all', samples)
console.log(`[load] ${(samples.length / elapsed).toFixed(0)} requests a second`)
if (before && after) {
  const diff = (a: number, b: number) => b - a
  console.log(`[load] upstream during the run: RPC ${diff(before.rpc, after.rpc)}, ${Object.keys(after.sources).map((id) => `${id} ${diff(before.sources[id]?.calls ?? 0, after.sources[id].calls)} (429: ${diff(before.sources[id]?.rateLimited ?? 0, after.sources[id].rateLimited)})`).join(', ')}; API refused ${diff(before.apiRateLimited, after.apiRateLimited)}`)
}
