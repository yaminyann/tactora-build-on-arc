/**
 * Live check of M1-8: two API processes on one relayer key send at the same moment through the real relayer code, a real Redis and the
 * real Arc Testnet RPC. Each process sends 10 small transactions at once (a 1 micro-USDC transfer from the relayer wallet to itself, so
 * nothing is lost but gas); together they must use 20 consecutive nonces, with no "nonce too low" from the node.
 *
 *   REDIS_URL=redis://127.0.0.1:6392 bun --env-file=.env.stack --env-file=.env.v4 run scripts/verify-relay-replicas.ts
 *   ... run scripts/verify-relay-replicas.ts control     (the same 20 without shared state: the collisions this removes)
 *
 * Needs a throwaway Redis (docker run -d --rm -p 127.0.0.1:6392:6379 redis:7-alpine) and a relayer key with a little testnet USDC
 * (RELAYER_PRIVATE_KEY_ARC_TESTNET). Testnet only. The relayer must not be sending for anyone else while this runs.
 */
import { createPublicClient, erc20Abi, http, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { Relayer } from '../server/relay'
import { MemoryRelayState, relayStateFor } from '../server/relay-state'
import { publicClientFor } from '../server/rpc'

const USDC = '0x3600000000000000000000000000000000000000' as Address
const PER_REPLICA = 10
const role = process.argv[2]
const control = process.argv.includes('control')

function relayer(): { relayer: Relayer; call: (i: number) => Promise<unknown> } {
  const key = process.env.RELAYER_PRIVATE_KEY_ARC_TESTNET as Hex | undefined
  if (!key) throw new Error('RELAYER_PRIVATE_KEY_ARC_TESTNET is not set')
  const account = privateKeyToAccount(key)
  const state = control ? new MemoryRelayState() : relayStateFor('arc-testnet')
  const r = new Relayer('arc-testnet', process.env, { state })
  const dispatch = (r as unknown as { dispatch: (a: unknown, c: unknown, tx: unknown, ctx: unknown, cap: string) => Promise<unknown> }).dispatch.bind(r)
  const pub = publicClientFor(5042002)
  const tx = { address: USDC, abi: erc20Abi, functionName: 'transfer', args: [account.address, 1n], gas: 100_000n }
  return { relayer: r, call: (i) => dispatch(account, pub, tx, { ip: `203.0.113.${i + 1}` }, 'cap') }
}

if (role === 'child') {
  // One API process: wait for the shared start time, then send PER_REPLICA at once and print what happened.
  const index = Number(process.argv[3])
  const startAt = Number(process.env.START_AT)
  const { call } = relayer()
  console.warn = (...a: unknown[]) => console.log(`WARN ${index} ${a.join(' ').slice(0, 160)}`)
  await new Promise((r) => setTimeout(r, Math.max(0, startAt - Date.now())))
  const out = await Promise.all(Array.from({ length: PER_REPLICA }, (_, i) => call(index * PER_REPLICA + i)))
  for (const o of out) console.log(`RESULT ${index} ${JSON.stringify(o)}`)
  process.exit(0)
}

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail.slice(0, 200) + ')' : ''}`)
  if (!ok) failures++
}

const key = process.env.RELAYER_PRIVATE_KEY_ARC_TESTNET as Hex | undefined
if (!key) throw new Error('RELAYER_PRIVATE_KEY_ARC_TESTNET is not set (use --env-file=.env.stack --env-file=.env.v4)')
if (!control && !process.env.REDIS_URL) throw new Error('REDIS_URL is not set: point it at a throwaway Redis')
const me = privateKeyToAccount(key).address
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
process.env.REDIS_PREFIX = `live-${Math.random().toString(36).slice(2, 8)}`

const balance = await pub.getBalance({ address: me })
console.log(`relayer ${me} holds ${Number(balance) / 1e18} USDC for gas; mode: ${control ? 'control (no shared state)' : 'shared through Redis'}`)
check('the relayer wallet has gas money', balance > 10n ** 17n)
const first = await pub.getTransactionCount({ address: me, blockTag: 'pending' })

const startAt = Date.now() + 5000
const kids = [0, 1].map((i) => Bun.spawn(['bun', 'run', import.meta.path, 'child', String(i)], { env: { ...process.env, START_AT: String(startAt) }, stdout: 'pipe', stderr: 'pipe' }))
const texts = await Promise.all(kids.map(async (k) => (await new Response(k.stdout).text()) + (await new Response(k.stderr).text())))
const lines = texts.flatMap((t) => t.split('\n'))
const results = lines.filter((l) => l.startsWith('RESULT ')).map((l) => JSON.parse(l.replace(/^RESULT \d+ /, '')) as { ok: boolean; hash?: Hex; status?: number; message?: string })
const warns = lines.filter((l) => l.startsWith('WARN '))
const sent = results.filter((r) => r.ok && r.hash)
console.log(`${results.length} results, ${sent.length} sent, ${results.length - sent.length} refused, ${warns.length} warnings`)
for (const w of warns.slice(0, 6)) console.log('  ' + w)
for (const r of results.filter((x) => !x.ok).slice(0, 4)) console.log('  refused: ' + JSON.stringify(r).slice(0, 200))

const unique = new Set(sent.map((r) => r.hash)).size
console.log(`${unique} different transaction hashes among ${sent.length} accepted sends (two processes that pick the same nonce sign the same transaction)`)
check(`all ${2 * PER_REPLICA} sends were accepted`, sent.length === 2 * PER_REPLICA, `${sent.length}`)
check('every accepted send is a different transaction', unique === sent.length, `${unique}/${sent.length}`)
check('the node never answered "nonce too low"', !warns.some((w) => /nonce/i.test(w)), warns[0] ?? '')

// An accepted send is only a send that was taken by one node: it counts once it is mined. A transaction that lost its nonce to
// another one never is.
const mined = await Promise.all(
  sent.map(async (r) => {
    const rec = await pub.waitForTransactionReceipt({ hash: r.hash!, timeout: control ? 40_000 : 90_000 }).catch(() => null)
    const tx = rec?.status === 'success' ? await pub.getTransaction({ hash: r.hash! }).catch(() => null) : null
    return tx ? tx.nonce : null
  }),
)
const nonces = mined.filter((n): n is number => n !== null).sort((a, b) => a - b)
if (control) {
  console.log(`control run: ${nonces.length} of ${sent.length} accepted sends were mined, with ${new Set(nonces).size} different nonces (first free was ${first}); a gap or a missing one is a collision the shared state prevents`)
  process.exit(0)
}
check('every transaction was mined', nonces.length === sent.length, `${nonces.length}/${sent.length}`)
check('they used consecutive nonces, one each', nonces.length > 0 && nonces.every((n, i) => n === first + i), `${nonces[0]}..${nonces[nonces.length - 1]}, first free was ${first}`)

const state = relayStateFor('arc-testnet')
const used = await state.count('day', new Date().toISOString().slice(0, 10))
check('the daily count both processes made is in one place', used === 2 * PER_REPLICA, `${used}`)

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
