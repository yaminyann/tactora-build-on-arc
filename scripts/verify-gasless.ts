/**
 * Browser and chain check of gasless orders on Arc Testnet, with the throwaway test wallet of scripts/social/session.ts.
 *   Start the stack on the v4 contract (see docs/gasless.md), then
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-gasless.ts            (relayer on)
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-gasless.ts fallback   (relayer off)
 *
 * The proof of "gasless" is on the chain, not on the screen: the transaction is sent by the relayer, and the trader's own USDC balance
 * (which is also the trader's gas balance on Arc) drops by exactly the escrow and by nothing else. Testnet only, a few USDC.
 */
import { createPublicClient, erc20Abi, http, type Address } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { ordersAbi } from '../src/trading/ordersAbi'
import { fundTrader, openSession, trader, wait, type Session } from './social/session'

const mode = process.argv[2] === 'fallback' ? 'fallback' : 'gasless'
const ORDERS = (process.env.VITE_ORDERS_ADDRESS_ARC_TESTNET ?? '') as Address
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const relayerKey = process.env.RELAYER_PRIVATE_KEY_ARC_TESTNET as `0x${string}` | undefined
const relayer = relayerKey ? privateKeyToAccount(relayerKey).address : undefined
const USDC = '0x3600000000000000000000000000000000000000' as Address

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail.slice(0, 200) + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 90_000, gap = 700) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(gap)
  }
  return false
}
const native = () => pub.getBalance({ address: trader.address })
const myOrders = async () => (await pub.readContract({ address: ORDERS, abi: ordersAbi, functionName: 'getOrderIds', args: [trader.address] })) as bigint[]
const hasDialog = (s: Session) => s.c.eval(`Boolean(document.querySelector('[role=dialog]'))`) as Promise<boolean>
const dialogText = (s: Session) => s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`) as Promise<string>
const fillAll = (s: Session, vals: string[]) =>
  s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); const ins = [...p.querySelectorAll('input')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ${JSON.stringify(vals)}.forEach((v, i) => { if (!ins[i]) return; set.call(ins[i], v); ins[i].dispatchEvent(new Event('input', { bubbles: true })) }); return true })()`)
const nowPrice = async (s: Session) => {
  const ph = (await s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); return [...p.querySelectorAll('input')].map((i) => i.placeholder) })()`)) as string[]
  return ph.map((x) => Number(x.replace(/,/g, ''))).find((x) => x > 1) ?? 0
}

console.log(`mode: ${mode}, orders ${ORDERS}`)
if (!ORDERS) throw new Error('VITE_ORDERS_ADDRESS_ARC_TESTNET must be the v4 contract')
console.log('trader gas:', await fundTrader())
const s = await openSession(1500, 1000, 1)
try {
  const status = (await (await fetch(`${process.env.SITE ?? 'http://localhost:5173'}/api/relay/status?network=arc-testnet`)).json()) as { enabled: boolean; reason: string | null; forwarder: string | null }
  console.log('relay status:', JSON.stringify(status))
  check(mode === 'gasless' ? 'the server says gasless is on, with a forwarder' : 'the server says gasless is off', mode === 'gasless' ? status.enabled === true && Boolean(status.forwarder) : status.enabled === false)

  await s.go('#/trade', 6000)
  await s.click('Limit')
  await wait(800)
  const p = await nowPrice(s)
  check('the trade form reads the v4 contract oracle', p > 1, String(p))
  await fillAll(s, ['1.5', String(Math.round(p * 0.85))])
  await wait(2500)
  const before = await native()
  const idsBefore = await myOrders()
  check('review button is ready', await s.click('Review Limit order'))
  check('the confirmation opens', await until(() => hasDialog(s), 10_000))
  const text = await dialogText(s)
  if (mode === 'gasless') {
    check('the confirmation says Gasless and what that means', /Gasless/.test(text) && /pays the network fee/.test(text))
    check('there is no approval step (a permit is signed instead), and the button says Sign (gasless)', !/Approve USDC/.test(text) && /Sign \(gasless\)/.test(text))
  } else {
    check('the confirmation is the normal one: an approval step and a plain Confirm', /Approve USDC/.test(text) && !/Gasless/.test(text))
  }
  await s.shot(`verify-gasless-confirm-${mode}`)
  await wait(500)
  await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /^(Confirm|Sign \\(gasless\\))/.test(x.textContent.trim())); b?.click(); return Boolean(b) })()`)
  check('the order appears on the contract', await until(async () => (await myOrders()).length === idsBefore.length + 1, 120_000))
  const ids = await myOrders()
  const id = ids[ids.length - 1]
  const order = (await pub.readContract({ address: ORDERS, abi: ordersAbi, functionName: 'getOrder', args: [id] })) as { owner: Address; amountIn: bigint; status: number }
  check('the order belongs to the trader, not to the relayer or the forwarder', order.owner.toLowerCase() === trader.address.toLowerCase() && order.amountIn === 1_500_000n, `#${id} ${order.owner}`)
  await wait(2000)
  const after = await native()
  const spent = before - after
  console.log(`  trader balance before ${before} after ${after} spent ${spent}`)
  if (mode === 'gasless') {
    check('the trader paid the escrow and NOTHING else: no gas left the wallet', spent === 1_500_000n * 10n ** 12n, `spent ${spent} wei-USDC`)
    const allow = await pub.readContract({ address: USDC, abi: erc20Abi, functionName: 'allowance', args: [trader.address, ORDERS] })
    check('the permit approved exactly the escrow and it is used up: no allowance is left behind', allow === 0n, String(allow))
    const logs = await pub.getContractEvents({ address: ORDERS, abi: ordersAbi, eventName: 'OrderCreated', args: { id }, fromBlock: (await pub.getBlockNumber()) - 500n })
    const tx = logs[0] ? await pub.getTransaction({ hash: logs[0].transactionHash }) : null
    check('the transaction was sent by the relayer wallet', Boolean(tx && relayer && tx.from.toLowerCase() === relayer.toLowerCase()), tx?.from ?? 'no log')
  } else {
    check('without the relayer the trader paid gas as before (more than the escrow left the wallet)', spent > 1_500_000n * 10n ** 12n, `spent ${spent}`)
  }

  // Cancel from the orders table until the new order is the one that is gone. Orders from earlier runs may sit above it; each cancel
  // is measured on its own, and every one of them must return the whole escrow.
  await s.go('#/trade', 5000)
  const orderStatus = async () => ((await pub.readContract({ address: ORDERS, abi: ordersAbi, functionName: 'getOrder', args: [id] })) as { status: number }).status
  const refunds: bigint[] = []
  for (let i = 0; i < 6 && (await orderStatus()) !== 2; i++) {
    const beforeCancel = await native()
    const open = (await myOrders()).length
    const clicked = await s.c.eval(`(() => { const t = document.querySelector('[role=tablist][aria-label=Orders]').closest('.glass'); const b = [...t.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Cancel'); if (b) b.click(); return Boolean(b) })()`)
    if (!clicked) break
    await wait(1500)
    if (await hasDialog(s)) await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /Confirm|Cancel order/.test(x.textContent.trim())); if (b) b.click() })()`)
    const done = await until(async () => (await native()) !== beforeCancel, 120_000)
    await wait(2500)
    if (done) refunds.push((await native()) - beforeCancel)
    void open
    await s.go('#/trade', 3000)
  }
  check('the new order is cancelled and refunded', await until(async () => (await orderStatus()) === 2, 30_000))
  console.log(`  cancels changed the balance by ${refunds.join(', ')}`)
  const escrow = 1_500_000n * 10n ** 12n
  if (mode === 'gasless') check('every gasless cancel refunds the whole escrow with no gas deducted', refunds.length > 0 && refunds.every((r) => r === escrow), refunds.join(', '))
  else check('a normal cancel refunds the escrow minus gas', refunds.length > 0 && refunds.every((r) => r < escrow && r > 0n), refunds.join(', '))
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
