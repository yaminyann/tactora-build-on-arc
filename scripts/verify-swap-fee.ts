/**
 * Browser check of the platform fee on testnet market swaps (the instant buy). With the test wallet it buys tBTC and tSOL with
 * 5 USDC each through the real UI and checks, on chain, that the fee wallet received exactly 0.10% of each swap in USDC and no coin.
 *   ~/.bun/bin/bun --env-file=.env.stack run scripts/verify-swap-fee.ts
 * Needs the stack from docker-compose.yml plus a ports file on http://localhost:8080 and the market router in the harness record.
 */
import { createPublicClient, erc20Abi, http, type Address } from 'viem'
import { arcTestnet } from 'viem/chains'
import { getUsdc } from '../src/onchain-facts'
import harness from '../src/trading/testnet-harness.json'
import { faucetAll, fundTrader, openSession, wait, type Session } from './social/session'

const h = harness as { marketRouter?: Address; marketFeeReceiver?: Address; assets: { symbol: string; address: Address }[] }
if (!h.marketRouter || !h.marketFeeReceiver) throw new Error('no market router in the harness record')
const USDC = getUsdc(arcTestnet.id)!.address as Address
const pub = createPublicClient({ chain: arcTestnet, transport: http(process.env.CHECK_RPC ?? 'https://rpc.quicknode.testnet.arc.io') })
const bal = (token: Address, who: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [who] })

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 90_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(800)
  }
  return false
}
const hasDialog = (s: Session) => s.c.eval(`Boolean(document.querySelector('[role=dialog]'))`) as Promise<boolean>

console.log('trader gas:', await fundTrader())
await faucetAll()
const have = await bal(USDC, (await import('./social/session')).trader.address)
if (have < 12_000_000n) throw new Error(`the test trader holds ${Number(have) / 1e6} USDC; it needs about 12 for two 5 USDC buys. Send it some test USDC first.`)
const s = await openSession(1500, 1000, 1)
const fill = (v: string) =>
  s.c.eval(`(() => { const p = [...document.querySelectorAll('.glass')].find((g) => g.querySelector('input')); const i = p.querySelector('input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const pick = async (symbol: string) => {
  await s.clickSel('button[aria-haspopup=listbox]')
  await wait(500)
  await s.c.eval(`(() => { const o = [...document.querySelectorAll('[role=option]')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(symbol)})); if (o) o.click() })()`)
  await wait(2500)
}

try {
  for (const symbol of ['tBTC', 'tSOL']) {
    await s.go('#/trade', 7000)
    await pick(symbol)
    const coin = h.assets.find((a) => a.symbol === symbol)!.address
    const usdcBefore = await bal(USDC, h.marketFeeReceiver)
    const coinBefore = await bal(coin, h.marketFeeReceiver)
    await fill('5')
    const quoted = await until(async () => /You receive/.test(await s.text()), 30_000)
    const text = (await s.text()).replace(/\s+/g, ' ')
    check(`${symbol}: the quote shows a platform fee line in USDC`, quoted && /Platform fee \(0\.10%\)\s*0\.005 USDC/.test(text), (text.match(/Platform fee[^A-Z]{0,40}USDC/) ?? [''])[0])
    await s.click(`Buy ${symbol}`)
    await wait(1500)
    let done = true
    for (let i = 0; i < 3 && (await hasDialog(s)); i++) {
      await s.c.eval(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => /^(Confirm|Approve|Swap|Buy)/.test(x.textContent.trim())); if (b) b.click() })()`)
      done = await until(async () => !(await hasDialog(s)), 120_000)
      await wait(2500)
    }
    check(`${symbol}: the instant buy completes`, done)
    await wait(4000)
    const usdcAfter = await bal(USDC, h.marketFeeReceiver)
    const coinAfter = await bal(coin, h.marketFeeReceiver)
    check(`${symbol}: the fee wallet received exactly 0.10% of 5 USDC, in USDC`, usdcAfter - usdcBefore === 5_000n, `${usdcAfter - usdcBefore} units`)
    check(`${symbol}: and no ${symbol}`, coinAfter === coinBefore)
  }
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
