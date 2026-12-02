/**
 * Concurrency check of the history reads against a running backend with the indexer on:
 *   BASE=http://localhost:3001 OWNER=0x... ~/.bun/bin/bun run scripts/load-history.ts
 * It sends 100 visitors at once for the same wallet's profit and loss, then for its trade log and fee table, and prints how long
 * each wave took and how many were answered. The shared cache means a hundred identical requests cost about one database read, so
 * the waves should finish in about the time of one.
 */
const BASE = process.env.BASE ?? 'http://localhost:3001'
const OWNER = process.env.OWNER
const CHAIN = process.env.CHAIN_ID ?? '5042002'
if (!OWNER) throw new Error('set OWNER to a wallet address that has trades')

async function wave(name: string, path: string, n = 100) {
  const t0 = performance.now()
  const rs = await Promise.all(
    Array.from({ length: n }, async () => {
      const t = performance.now()
      try {
        const r = await fetch(`${BASE}${path}`)
        await r.text()
        return { status: r.status, ms: performance.now() - t }
      } catch {
        return { status: 0, ms: performance.now() - t }
      }
    }),
  )
  const ok = rs.filter((r) => r.status === 200).length
  const ms = rs.map((r) => r.ms).sort((a, b) => a - b)
  const limited = rs.filter((r) => r.status === 429).length
  console.log(`${name}: ${ok}/${n} answered (${limited} rate limited, ${n - ok - limited} other) in ${Math.round(performance.now() - t0)} ms, median ${Math.round(ms[Math.floor(n / 2)])} ms, slowest ${Math.round(ms[n - 1])} ms`)
  return { ok, limited }
}

const a = await wave('profit and loss', `/pnl?owner=${OWNER}&chainId=${CHAIN}`)
const b = await wave('trade log page 1', `/activity?owner=${OWNER}&chainId=${CHAIN}&page=1&limit=20&gas=1`)
const c = await wave('history page 1', `/history?owner=${OWNER}&chainId=${CHAIN}&page=1&limit=20`)
// A per-client limit may answer some with 429 when every request comes from one address; that is the limiter working, not an error.
const bad = [a, b, c].some((w) => w.ok + w.limited < 100)
console.log(bad ? 'SOME REQUESTS FAILED' : 'ALL ANSWERED')
process.exit(bad ? 1 : 0)
