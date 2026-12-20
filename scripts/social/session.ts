/**
 * Test-wallet session for marketing screenshots of the real app on Arc Testnet (run with bun).
 *
 * - A throwaway trader key is derived from TESTNET_DEPLOYER_PRIVATE_KEY (.env) and a seed, the same way the live e2e
 *   script does, so leftover funds are always recoverable. The key is never printed or written to disk.
 * - The trader is funded with testnet USDC (the gas token) from the deployer when it runs low.
 * - Headless Chrome gets an EIP-1193 provider (window.ethereum) whose requests are answered here and signed with the
 *   throwaway key. It talks to Arc Testnet only. Nothing is ever sent to mainnet.
 */
import { createPublicClient, createWalletClient, erc20Abi, http, keccak256, parseUnits, stringToHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import fs from 'node:fs'
import { getChain } from '../../src/onchain-facts'
import harness from '../../src/trading/testnet-harness.json'
import { launch, type Cdp, type CdpEvent } from './chrome'

const deployerKey = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
if (!deployerKey) throw new Error('TESTNET_DEPLOYER_PRIVATE_KEY is not set in .env')
const rpc = process.env.SOCIAL_RPC ?? getChain(arcTestnet.id)?.rpcUrls[0]
if (!rpc) throw new Error('Arc Testnet RPC missing')

export const SITE = process.env.SITE ?? 'http://localhost:8080'
export const OUT = new URL('../../brand/social/shots/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
fs.mkdirSync(OUT, { recursive: true })
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const deployer = privateKeyToAccount(deployerKey)
const SEED = process.env.SOCIAL_SEED ?? 'social-1'
export const trader = privateKeyToAccount(keccak256(stringToHex(`${deployerKey}:social:${SEED}`)))
const deployerWallet = createWalletClient({ account: deployer, chain: arcTestnet, transport: http(rpc) })
const traderWallet = createWalletClient({ account: trader, chain: arcTestnet, transport: http(rpc) })
const faucetAbi = [{ type: 'function', name: 'faucet', stateMutability: 'nonpayable', inputs: [], outputs: [] }] as const

/** Gives the trader gas money if it has less than 0.8 USDC. Returns its USDC balance. */
export async function fundTrader(): Promise<string> {
  let bal = await pub.getBalance({ address: trader.address })
  if (bal < parseUnits('0.8', 18)) {
    const h = await deployerWallet.sendTransaction({ to: trader.address, value: parseUnits(process.env.SOCIAL_FUND ?? '1.6', 18) })
    await pub.waitForTransactionReceipt({ hash: h })
    bal = await pub.getBalance({ address: trader.address })
  }
  return (Number(bal) / 1e18).toFixed(3)
}

export async function faucetAll() {
  for (const a of harness.assets) {
    const bal = await pub.readContract({ address: a.address as Address, abi: erc20Abi, functionName: 'balanceOf', args: [trader.address] })
    if (bal === 0n) {
      const h = await traderWallet.writeContract({ address: a.address as Address, abi: faucetAbi, functionName: 'faucet' })
      await pub.waitForTransactionReceipt({ hash: h })
    }
  }
}

/** The provider the page sees. Every request goes to the Node side through the CDP binding named __bridge. */
const PROVIDER = `
(() => {
  const pending = new Map(); let n = 0
  window.__bridgeReply = (id, ok, payload) => { const p = pending.get(id); if (!p) return; pending.delete(id); ok ? p.res(payload) : p.rej(Object.assign(new Error(payload.message), { code: payload.code })) }
  const listeners = {}
  const provider = {
    isMetaMask: false, isTactoraTestWallet: true,
    request: ({ method, params }) => new Promise((res, rej) => { const id = ++n; pending.set(id, { res, rej }); window.__bridge(JSON.stringify({ id, method, params: params || [] })) }),
    on: (e, f) => { (listeners[e] = listeners[e] || []).push(f); return provider },
    removeListener: (e, f) => { listeners[e] = (listeners[e] || []).filter((x) => x !== f); return provider },
    enable: () => provider.request({ method: 'eth_requestAccounts' }),
  }
  window.ethereum = provider
  const info = { uuid: 'b1f8a2d4-0000-4000-8000-00000000a001', name: 'Test Wallet', icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiByeD0iOCIgZmlsbD0iIzcxMzhGRiIvPjwvc3ZnPg==', rdns: 'xyz.tactora.testwallet' }
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }))
  window.addEventListener('eip6963:requestProvider', announce); announce()
})()`

const hexBig = (v: unknown) => (v === undefined || v === null ? undefined : BigInt(v as string))

/** The public RPC answers "Request exceeds defined limit" under load. A short wait and a retry gets past it. */
async function patient<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown
  for (let i = 0; i < 5; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      if (!/exceeds defined limit|rate limit|429/i.test(String((e as Error)?.message ?? e) + String((e as { details?: string })?.details ?? ''))) throw e
      await wait(1500 * (i + 1))
    }
  }
  throw last
}

async function handle(method: string, params: unknown[]): Promise<unknown> {
  return patient(() => handleOnce(method, params))
}

async function handleOnce(method: string, params: unknown[]): Promise<unknown> {
  switch (method) {
    case 'eth_requestAccounts':
    case 'eth_accounts':
      return [trader.address]
    case 'eth_chainId':
      return '0x' + arcTestnet.id.toString(16)
    case 'net_version':
      return String(arcTestnet.id)
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain':
    case 'wallet_requestPermissions':
      return null
    case 'eth_sendTransaction': {
      const t = params[0] as { to: Address; data?: Hex; value?: string; gas?: string }
      return traderWallet.sendTransaction({ to: t.to, data: t.data, value: hexBig(t.value), gas: hexBig(t.gas) })
    }
    case 'personal_sign':
      return traderWallet.signMessage({ account: trader, message: { raw: params[0] as Hex } })
    case 'eth_sign':
      return traderWallet.signMessage({ account: trader, message: { raw: params[1] as Hex } })
    case 'eth_signTypedData_v4': {
      const d = JSON.parse(params[1] as string) as { types: Record<string, { name: string; type: string }[]>; domain: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }
      const types = Object.fromEntries(Object.entries(d.types).filter(([k]) => k !== 'EIP712Domain'))
      return traderWallet.signTypedData({ account: trader, domain: d.domain, types, primaryType: d.primaryType, message: d.message })
    }
    default:
      return pub.request({ method, params } as never)
  }
}

export interface Session {
  c: Cdp
  address: Address
  go: (hash: string, ms?: number) => Promise<void>
  shot: (name: string, opts?: Record<string, unknown>) => Promise<void>
  click: (label: string, root?: string) => Promise<boolean>
  clickSel: (sel: string) => Promise<boolean>
  fill: (sel: string, value: string) => Promise<boolean>
  text: () => Promise<string>
  close: () => Promise<void>
}

export async function openSession(width: number, height: number, dsf: number, opts: { wallet?: boolean; extra?: string[] } = {}): Promise<Session> {
  const c = await launch({ width, height, dsf, extra: ['--disable-gpu', ...(opts.extra ?? [])] })
  await c.send('Runtime.addBinding', { name: '__bridge' })
  if (opts.wallet !== false) await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PROVIDER })
  c.on((m: CdpEvent) => {
    if (m.method !== 'Runtime.bindingCalled' || m.params?.name !== '__bridge') return
    void answer(JSON.parse(m.params.payload ?? '{}') as { id: number; method: string; params: unknown[] })
  })
  const answer = async ({ id, method, params }: { id: number; method: string; params: unknown[] }) => {
    let ok = true
    let payload: unknown
    try {
      payload = await handle(method, params)
    } catch (e) {
      ok = false
      const err = e as { shortMessage?: string; message?: string; code?: number }
      payload = { message: String(err.shortMessage ?? err.message ?? e).slice(0, 300), code: err.code ?? -32000 }
    }
    await c.eval(`window.__bridgeReply(${id}, ${ok}, ${JSON.stringify(payload ?? null)}); true`).catch(() => undefined)
  }
  await c.goto(SITE + '/')
  await c.eval(`localStorage.setItem('lumarc-settings-v2', JSON.stringify({networkKey:'arc-testnet', themePref:'light', motion:'off', toasts:'bottom-right'})); localStorage.setItem('arc-terminal-banner-arc-testnet','1'); true`)
  // `route` is written as '/trade' (or the old '#/trade'); the app has clean addresses, so it is opened like a click on a link.
  const go = async (route: string, ms = 5000) => {
    const path = route.replace(/^#/, '')
    await c.eval(`history.scrollRestoration='manual'; history.pushState(null, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate')); true`)
    await wait(ms)
    await c.eval('window.scrollTo(0,0); true')
  }
  const click = async (label: string, root = 'document') =>
    (await c.eval(`(() => { const b = [...${root}.querySelectorAll('button,a,[role=tab],[role=option]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled); if (b) b.click(); return Boolean(b) })()`)) as boolean
  const clickSel = async (sel: string) => (await c.eval(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (b) b.click(); return Boolean(b) })()`)) as boolean
  const fill = async (sel: string, value: string) =>
    (await c.eval(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)) as boolean
  return {
    c,
    address: trader.address,
    go,
    shot: (name, opts) => c.shot(OUT + name + '.png', opts),
    click,
    clickSel,
    fill,
    text: async () => (await c.eval('document.body.innerText')) as string,
    close: () => c.close(),
  }
}
