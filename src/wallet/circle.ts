/**
 * Circle Modular Wallets: a wallet that signs with a passkey (fingerprint, Face ID or a security key).
 *
 * Needs a free Client Key from the Circle Console (see docs/api-keys.md). Without one the passkey option is simply not
 * offered. The SDK is loaded only when someone uses it, so it adds nothing to the first page load.
 *
 * Notes on safety:
 *  - The private key stays in the device's secure hardware. The page only ever sees a credential id and a public key.
 *  - The credential (an id and a public key, nothing secret) is kept in localStorage so a reload, a new tab or a later visit
 *    reconnects without asking again. Disconnecting removes it. It cannot sign by itself.
 *  - Every transaction still needs the fingerprint: the account cannot sign anything without a prompt on the device.
 */
import { createPublicClient, type Hex } from 'viem'
import { env as runtimeEnv } from '../runtimeEnv'
import { arc, arcTestnet } from 'viem/chains'
import type { P256Credential } from 'viem/account-abstraction'
import { CirclePasskeyProvider, type CircleAccountHandle, type CircleProviderDeps } from './circleProvider'

const DEFAULT_CLIENT_URL = 'https://modular-sdk.circle.com/v1/rpc/w3s/buidl'

/** Chain id to the path segment the Circle transport expects, and the viem chain. */
const CIRCLE_CHAINS = {
  5042002: { path: 'arcTestnet', chain: arcTestnet },
  5042: { path: 'arc', chain: arc },
} as const

export const CIRCLE_CHAIN_IDS = Object.keys(CIRCLE_CHAINS).map(Number)

export interface CircleConfig {
  clientKey: string
  clientUrl: string
}

/** The Client Key from the environment, or null when the passkey wallet is not set up. */
export function circleConfig(env: Record<string, string | undefined> = runtimeEnv): CircleConfig | null {
  const clientKey = env.VITE_CIRCLE_CLIENT_KEY?.trim()
  if (!clientKey) return null
  const url = env.VITE_CIRCLE_CLIENT_URL?.trim().replace(/\/+$/, '') || DEFAULT_CLIENT_URL
  if (!/^https:\/\//.test(url)) return null
  return { clientKey, clientUrl: url }
}

export const circleEnabled = circleConfig() !== null

/** Circle refuses a test Client Key on a mainnet (and a live one on a testnet), so the wallet cannot be created there. */
export function circleKeyMatchesChain(chainId: number, env: Record<string, string | undefined> = runtimeEnv): boolean {
  const key = circleConfig(env)?.clientKey ?? ''
  if (chainId === arcTestnet.id) return !/^LIVE_(CLIENT|API)_KEY:/i.test(key)
  return !/^TEST_(CLIENT|API)_KEY:/i.test(key)
}

/**
 * Whether Circle's Gas Station pays the network fee. Testnet: yes by default. Mainnet: no by default, because a
 * paymaster policy must exist in the Circle Console first (error 155509 otherwise). Set VITE_CIRCLE_SPONSOR_GAS to
 * true or false to override. Without sponsoring, the smart account pays gas in its own USDC balance.
 */
export function sponsorGas(chainId: number, env: Record<string, string | undefined> = runtimeEnv): boolean {
  const v = env.VITE_CIRCLE_SPONSOR_GAS?.trim().toLowerCase()
  if (v === 'true') return true
  if (v === 'false') return false
  return chainId === arcTestnet.id
}

const SESSION_KEY = 'lumarc-passkey-credential-v1'

let memory: P256Credential | null = null

/** The signed-in passkey, if any. Kept across reloads and tabs; an older tab-only copy is moved over once. */
export function getSessionCredential(): P256Credential | null {
  if (memory) return memory
  try {
    let raw = localStorage.getItem(SESSION_KEY)
    if (!raw) {
      raw = sessionStorage.getItem(SESSION_KEY)
      if (raw) {
        localStorage.setItem(SESSION_KEY, raw)
        sessionStorage.removeItem(SESSION_KEY)
      }
    }
    if (!raw) return null
    const parsed = JSON.parse(raw) as P256Credential
    if (typeof parsed?.id !== 'string' || typeof parsed?.publicKey !== 'string') return null
    memory = parsed
    return parsed
  } catch {
    return null
  }
}

export function setSessionCredential(c: P256Credential | null): void {
  memory = c
  try {
    if (c) localStorage.setItem(SESSION_KEY, JSON.stringify(c))
    else {
      localStorage.removeItem(SESSION_KEY)
      sessionStorage.removeItem(SESSION_KEY)
    }
  } catch {
    // Storage can be blocked: the credential still works for this page load.
  }
}

/** Asks the device for a passkey: creates one (register) or uses an existing one (login). Opens the system prompt. */
export async function requestPasskey(mode: 'register' | 'login', username?: string): Promise<P256Credential> {
  const cfg = circleConfig()
  if (!cfg) throw new Error('The passkey wallet is not set up on this site.')
  const sdk = await import('@circle-fin/modular-wallets-core')
  const transport = sdk.toPasskeyTransport(cfg.clientUrl, cfg.clientKey)
  const credential = await sdk.toWebAuthnCredential(mode === 'register' ? { transport, mode: sdk.WebAuthnMode.Register, username: (username ?? '').trim() } : { transport, mode: sdk.WebAuthnMode.Login })
  return credential
}

/** The bundle transaction can succeed while this wallet's own operation reverted inside it, so the operation's flag decides. */
export function userOpTransaction(result: { success: boolean; receipt: { status: string; transactionHash: Hex } }): Hex {
  if (!result.success || result.receipt.status !== 'success') throw new Error('The transaction failed on chain.')
  return result.receipt.transactionHash
}

/** The smart account and bundler for one chain. Built on first use and reused. */
async function buildAccount(credential: P256Credential, chainId: number): Promise<CircleAccountHandle> {
  const cfg = circleConfig()
  const target = CIRCLE_CHAINS[chainId as keyof typeof CIRCLE_CHAINS]
  if (!cfg || !target) throw new Error(`The passkey wallet does not support chain ${chainId}.`)
  const [sdk, aa] = await Promise.all([import('@circle-fin/modular-wallets-core'), import('viem/account-abstraction')])
  const transport = sdk.toModularTransport(`${cfg.clientUrl}/${target.path}`, cfg.clientKey)
  const client = createPublicClient({ chain: target.chain, transport })
  const account = await sdk.toCircleSmartAccount({ client, owner: aa.toWebAuthnAccount({ credential }) })
  const bundler = aa.createBundlerClient({ chain: target.chain, transport, account })
  return {
    address: account.address,
    signMessage: (message) => account.signMessage({ message }),
    signTypedData: (typedData) => account.signTypedData(typedData as never),
    async sendCalls(calls, { sponsor }) {
      const hash = await bundler.sendUserOperation({
        account,
        calls: calls.map((c) => ({ to: c.to, data: c.data, value: c.value ?? 0n })),
        paymaster: sponsor ? true : undefined,
      })
      return userOpTransaction(await bundler.waitForUserOperationReceipt({ hash }))
    },
  }
}

/** The provider the wagmi connector hands out. One account per chain, created on demand from the signed-in credential. */
export function createCircleProvider(initialChainId: number, rpcUrls: Record<number, string[]>): CirclePasskeyProvider {
  const accounts = new Map<number, Promise<CircleAccountHandle>>()
  const deps: CircleProviderDeps = {
    supportedChains: CIRCLE_CHAIN_IDS,
    sponsor: (chainId) => sponsorGas(chainId),
    account: (chainId) => {
      const credential = getSessionCredential()
      if (!credential) return Promise.reject(new Error('Sign in with your passkey first.'))
      let p = accounts.get(chainId)
      if (!p) {
        p = buildAccount(credential, chainId)
        // A failed build must not be cached, or one network blip would break the wallet until a reload.
        p.catch(() => accounts.delete(chainId))
        accounts.set(chainId, p)
      }
      return p
    },
    rpc: async (chainId, method, params) => {
      const urls = rpcUrls[chainId] ?? []
      if (urls.length === 0) throw new Error(`No RPC endpoint for chain ${chainId}.`)
      // Try each endpoint in turn: a rate limit, a dropped connection or a non-JSON answer moves on to the next one. A real JSON-RPC
      // error (a revert, a bad call) is the answer and is returned as it is.
      let last: unknown = new Error('RPC unavailable')
      for (const url of urls) {
        try {
          const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) })
          if (res.status === 429 || res.status >= 500) throw new Error(`RPC answered ${res.status}`)
          const json = (await res.json()) as { result?: unknown; error?: { message?: string; code?: number } }
          if (json.error) {
            if (json.error.code === -32005 || /rate|limit|too many/i.test(json.error.message ?? '')) throw new Error(json.error.message ?? 'RPC rate limited')
            throw Object.assign(new Error(json.error.message ?? 'RPC error'), { final: true })
          }
          return json.result
        } catch (e) {
          if ((e as { final?: boolean }).final) throw e
          last = e
        }
      }
      throw last instanceof Error ? last : new Error('RPC unavailable')
    },
  }
  return new CirclePasskeyProvider(deps, initialChainId)
}

// ---------------------------------------------------------------- the name given to a passkey wallet

const NAMES_KEY = 'lumarc-passkey-names-v1'

function readNames(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(NAMES_KEY) ?? '{}') as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string' && v.length > 0 && v.length <= 40) out[k] = v
    return out
  } catch {
    return {}
  }
}

/** Remembers the name a person gave their passkey wallet, by credential id, so this device can show it again after a reload or a sign-in. */
export function rememberPasskeyName(credentialId: string, name: string): void {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 40)
  if (!clean) return
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify({ ...readNames(), [credentialId]: clean }))
  } catch {
    /* the name is only a label */
  }
}

/** The name of the signed-in passkey wallet, or null when it is unknown (a passkey made on another device, or no passkey). */
export function currentPasskeyName(): string | null {
  const c = getSessionCredential()
  return c ? (readNames()[c.id] ?? null) : null
}

// ---------------------------------------------------------------- is this site allowed to use the Client Key?

/** True when a passkey bound to `rpId` can be used on `host`: the same host, or a sub-domain of it. This is the browser's own WebAuthn rule. */
export function rpIdMatchesHost(rpId: string, host: string): boolean {
  const r = rpId.trim().toLowerCase()
  const h = host.trim().toLowerCase()
  return r.length > 0 && (h === r || h.endsWith(`.${r}`))
}

export type PasskeyDomainCheck =
  | { ok: true; rpId: string; host: string }
  /** `rejected`: Circle does not accept this address for the Client Key. `domain`: Circle accepts it, but its passkeys belong to another domain, so the browser will refuse them. `unreachable`: no answer (offline, blocked); not conclusive. */
  | { ok: false; reason: 'rejected' | 'domain' | 'unreachable'; host: string; rpId?: string }

const domainChecks = new Map<string, Promise<PasskeyDomainCheck>>()

/**
 * Asks Circle (read only: it asks for sign-in options and creates nothing) whether this site may use the Client Key and which domain its passkeys
 * belong to. Both failures that look alike to a person ("not allowed" in the browser, or a 401 from Circle) are told apart here, before anyone
 * taps a button, with the exact setting to change. The answer is kept for the life of the page.
 */
export function checkPasskeyDomain(host: string = typeof window === 'undefined' ? '' : window.location.hostname, fetcher: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init), env: Record<string, string | undefined> = runtimeEnv): Promise<PasskeyDomainCheck> {
  const cfg = circleConfig(env)
  if (!cfg || !host) return Promise.resolve({ ok: false, reason: 'unreachable', host })
  const cacheKey = `${cfg.clientUrl}|${host}`
  const hit = domainChecks.get(cacheKey)
  if (hit) return hit
  const run = (async (): Promise<PasskeyDomainCheck> => {
    try {
      const res = await fetcher(cfg.clientUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.clientKey}`, 'X-AppInfo': `platform=web;version=1.0.16;uri=${host}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'domain-check', method: 'rp_getLoginOptions', params: [] }),
        signal: AbortSignal.timeout(10_000),
      })
      if (res.status === 401 || res.status === 403) return { ok: false, reason: 'rejected', host }
      const body = (await res.json()) as { result?: { rpId?: unknown }; error?: { code?: number } }
      if (body.error?.code === -32600) return { ok: false, reason: 'rejected', host }
      const rpId = typeof body.result?.rpId === 'string' ? body.result.rpId : null
      if (!rpId) return { ok: false, reason: 'unreachable', host }
      return rpIdMatchesHost(rpId, host) ? { ok: true, rpId, host } : { ok: false, reason: 'domain', host, rpId }
    } catch {
      return { ok: false, reason: 'unreachable', host }
    }
  })()
  domainChecks.set(cacheKey, run)
  // An inconclusive answer must not stick: the next look asks again.
  void run.then((r) => !r.ok && r.reason === 'unreachable' && domainChecks.delete(cacheKey))
  return run
}

/** The words for a failed domain check: what is wrong and the one setting that fixes it. Null when there is nothing to say. */
export function passkeyDomainMessage(c: PasskeyDomainCheck): { title: string; body: string } | null {
  if (c.ok || c.reason === 'unreachable') return null
  if (c.reason === 'rejected') {
    return {
      title: 'Circle does not accept this website address',
      body: `Circle refused this Client Key for ${c.host}. The operator must set the key's Allowed Domain to ${c.host} (and the Passkey Domain Name to the same value) in the Circle Console, under API and Client Keys. The two must match exactly. Browser wallets work meanwhile.`,
    }
  }
  return {
    title: 'Passkeys belong to a different address',
    body: `This Client Key allows ${c.host} but makes passkeys for ${c.rpId}, and a browser only lets a passkey work on its own address, so creating or using one here would fail. The operator must make the key's Allowed Domain and the Passkey Domain Name the same value (${c.rpId} for the live site) in the Circle Console. Browser wallets work meanwhile.`,
  }
}
