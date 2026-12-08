/**
 * Browser check of the Agent's strategy orders with the test wallet against a running stack (web and API on the v4 contract):
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-agent-strategies.ts
 * Six plain-language prompts (a bracket, a TWAP, a ladder, closing part of a position, cancelling by price, and a cross-chain deposit with
 * an order to follow) must each be read into one command, shown as a structured confirmation card with every figure, and wait for the
 * button. The script never presses Confirm and never signs: it ends by proving, on the chain, that the wallet's orders are unchanged.
 */
import { createPublicClient, http, type Address } from 'viem'
import { arcTestnet } from 'viem/chains'
import { ordersAbi } from '../src/trading/ordersAbi'
import { openSession, trader, wait, type Session } from './social/session'

const ORDERS = (process.env.VITE_ORDERS_ADDRESS_ARC_TESTNET ?? '') as Address
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail.replace(/\s+/g, ' ').slice(0, 220) + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 40_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(400)
  }
  return false
}
const countOrders = async () => (ORDERS ? ((await pub.readContract({ address: ORDERS, abi: ordersAbi, functionName: 'getOrderIds', args: [trader.address] })) as bigint[]).length : -1)
const countDcas = async () => (ORDERS ? ((await pub.readContract({ address: ORDERS, abi: ordersAbi, functionName: 'getDcaIds', args: [trader.address] })) as bigint[]).length : -1)

const s: Session = await openSession(1400, 1000, 1)
const log = async () => ((await s.c.eval(`document.querySelector('[role=log]')?.innerText ?? ''`)) as string).replace(/\s+/g, ' ')
const say = async (message: string) => {
  await s.c.eval(`(() => { const t = document.querySelector('#agent-command'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(message)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await wait(150)
  await s.c.eval(`document.querySelector('button[aria-label=Send]').click(); true`)
}
const asks = async (message: string, expected: RegExp, ms = 45_000) => {
  const before = (await log()).length
  await say(message)
  const ok = await until(async () => {
    const now = await log()
    return now.length > before && expected.test(now.slice(before))
  }, ms)
  if (!ok) console.log('  chat said:', (await log()).slice(before).slice(0, 500))
  return ok
}
// The newest part of the conversation: the card is its last element, so its text is the tail of the log.
const lastCard = async () => {
  const tail = (await log()).slice(-3500)
  const at = tail.lastIndexOf('Confirm and sign')
  return at < 0 ? '' : tail.slice(0, at + 40)
}
const press = (label: string) => s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return Boolean(b) })()`)

try {
  console.log('v4 contract:', ORDERS || '(not set)')
  const ordersBefore = await countOrders()
  const dcasBefore = await countDcas()
  await s.go('#/agent', 6000)
  check('one wallet signature opens the conversation', await until(async () => (await s.c.eval(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)) as boolean, 30_000))

  // The one-time permission, so plans can be built. Confirming each still needs its own tap.
  await say('cancel order 999999')
  await until(async () => (await press('Allow the agent')) === true, 15_000)
  await wait(1500)

  // 1. Bracket
  check('1. bracket: the plain sentence is read into a bracket and a card appears', await asks('Buy $5 ETH if it dips 4%, set take-profit at +12% and stop-loss at -3%', /Bracket tETH|Bracket: buy tETH/i))
  let card = await lastCard()
  check('1. the card shows entry, take-profit, stop-loss and when the exits are placed', /Entry/.test(card) && /Take-profit/.test(card) && /Stop-loss/.test(card) && /Exits are placed/.test(card) && /Confirm and sign/.test(card), card.slice(0, 200))
  await s.shot('verify-strategy-bracket')
  await press('Cancel')
  await wait(800)

  // 2. TWAP
  check('2. TWAP: "over 2 hours" becomes three buys an hour apart', await asks('TWAP buy $4 ETH over 2 hours', /TWAP into tETH/i))
  card = await lastCard()
  check('2. the card shows the buys, the schedule and the budget', /3 of 1\.333333 USDC/.test(card) && /every 1 hour/.test(card) && /Budget escrowed now/.test(card), card.slice(0, 260))
  await press('Cancel')
  await wait(800)

  // 3. Ladder
  check('3. ladder: "scale into ... between ... across 4 limit orders" becomes four rungs', await asks('Scale into $4 BTC between $80,000 and $85,000 across 4 limit orders', /Buy ladder, tBTC/i))
  card = await lastCard()
  check('3. the card lists every rung with its price, evenly spaced', /Order 1[^O]*80,000/.test(card) && /Order 2[^O]*81,666/.test(card) && /Order 3[^O]*83,333/.test(card) && /Order 4[^O]*85,000/.test(card), card.slice(0, 300))
  await press('Cancel')
  await wait(800)

  // 4. Close part of a position and move the stop
  check('4. close part: the wording is read and either a card or an honest reason comes back', await asks('Close 50% of my tETH position and move stop-loss to 1500', /Close part of tETH|cannot work out|Only .* is free to sell|stop would be|No route has liquidity/i, 60_000))
  card = await lastCard()
  console.log('  card:', card.slice(0, 220).replace(/\s+/g, ' ') || '(an explanation instead of a card)')
  if (card) {
    check('4. the card shows the sale, the old stops and the new stop price', /Sell at market/.test(card) && /New stop-loss/.test(card) && /1,?500/.test(card), card.slice(0, 260))
    await press('Cancel')
  }
  await wait(800)

  // 5. Cancel by price
  check('5. cancel by price: "below current market price" is read, with a card or an honest "none match"', await asks('Cancel all open limit orders below current market price', /Cancel limit orders below market|No open limit orders are priced below/i, 60_000))
  await press('Cancel')
  await wait(800)

  // 6. Cross-chain
  check('6. cross-chain: the deposit and the order to follow are offered, not run', await asks('Bridge 1,000 USDC from Arbitrum and set a limit buy for ETH at $3,100', /not on Arc until/i))
  check('6. there is a deposit button and a "then the limit buy" button', ((await s.c.eval(`[...document.querySelectorAll('button')].some((b) => /Deposit 1000 USDC from arbitrum/i.test(b.textContent)) && [...document.querySelectorAll('button')].some((b) => /Then: the limit buy/.test(b.textContent))`)) as boolean) === true)
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Deposit 1000 USDC from arbitrum/i.test(x.textContent)); b?.click(); return Boolean(b) })()`)
  check('6. the deposit panel opens with 1000 USDC and Arbitrum already chosen', await until(async () => {
    const d = (await s.c.eval(`document.querySelector('[role=dialog]')?.innerText ?? ''`)) as string
    const v = (await s.c.eval(`[...document.querySelectorAll('[role=dialog] input')].map((i) => i.value).join('|')`)) as string
    // The chain is a menu button ("From chain: Arbitrum Sepolia") since the Bridge redesign; older builds had a radio group.
    const sel = (await s.c.eval(`(document.querySelector('[role=dialog] button[aria-label^="From chain"]') ?? document.querySelector('[role=dialog] [role=radio][aria-checked=true]'))?.getAttribute('aria-label') ?? ''`)) as string
    return /Deposit USDC to Arc/.test(d) && v.includes('1000') && /Arbitrum Sepolia/.test(sel)
  }, 10_000))
  await s.shot('verify-strategy-bridge')

  // Nothing was sent
  await wait(1500)
  check('no order and no DCA plan was created by any of this', (await countOrders()) === ordersBefore && (await countDcas()) === dcasBefore, `${ordersBefore} orders, ${dcasBefore} plans`)
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
