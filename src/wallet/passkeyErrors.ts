/**
 * Plain-words messages for the ways the passkey wallet can fail.
 *
 * Circle answers with its own numeric error codes (155xxx). The RPC library does not know them and reports every one as
 * "An unknown RPC error occurred.", with Circle's real reason in `details`. This reads that reason so the person (and the
 * operator, who sees the same text) learns what to fix instead of a dead end.
 */

interface Loose {
  name?: unknown
  message?: unknown
  details?: unknown
  shortMessage?: unknown
  code?: unknown
  cause?: unknown
}

function pick(e: unknown): { name: string; message: string; details: string; code: number | null } {
  const o = (typeof e === 'object' && e !== null ? e : {}) as Loose
  const cause = (typeof o.cause === 'object' && o.cause !== null ? o.cause : {}) as Loose
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const codeRaw = typeof o.code === 'number' ? o.code : typeof cause.code === 'number' ? cause.code : null
  return {
    name: text(o.name),
    message: text(o.shortMessage) || text(o.message),
    details: [text(o.details), text(cause.details), text(cause.message)].filter(Boolean).join(' '),
    code: codeRaw,
  }
}

export function passkeyErrorMessage(e: unknown): string {
  const { name, message, details, code } = pick(e)
  const all = `${message} ${details}`
  if (name === 'NotAllowedError') return 'The fingerprint prompt was cancelled or timed out. Try again.'
  if (name === 'InvalidStateError') return 'A passkey for this name already exists on this device. Choose "Sign in" instead.'
  if (name === 'SecurityError') return 'This passkey belongs to a different website address. The operator must add this address as the passkey domain in the Circle Console.'
  if (name === 'NotSupportedError') return 'This browser or device does not support passkeys.'

  // Circle's own codes. 155509: mainnet needs a Gas Station policy before any smart account can be created.
  if (code === 155509 || /155509|paymaster policy/i.test(all)) {
    return 'Mainnet wallets need a Gas Station policy in the Circle Console before an account can be created. The operator must create one (Console, Gas Station, Policies), or you can use the passkey wallet on Testnet meanwhile.'
  }
  if (/TEST_API key cannot be used|LIVE_API key cannot be used/i.test(all)) {
    return 'This site uses a Circle test key, which only works on Testnet. For Mainnet the operator must set a live Client Key (it starts with LIVE_). Switch to Testnet to use the passkey wallet now.'
  }
  if (code === 155507 || /155507/.test(all)) return 'Circle does not support passkey wallets on this network.'
  if (code === 155512 || /155512/.test(all)) return 'Circle could not find the owner of this passkey wallet. Try "Sign in" again, or create a new wallet.'
  if (/401|403|unauthor|client key|invalid credentials|invalid api key/i.test(all)) {
    return 'Circle rejected the Client Key. The operator must check VITE_CIRCLE_CLIENT_KEY (a LIVE_ key on mainnet) and that this site is both the Allowed Domain of the key and the Passkey Domain Name in the Circle Console.'
  }
  if (/failed to fetch|networkerror|load failed/i.test(all)) {
    return 'Could not reach Circle. If this keeps happening the operator must check the Client Key and the Passkey Domain in the Circle Console (a blocked request looks like this in the browser).'
  }
  // The library's own placeholder says nothing; show Circle's reason next to it so it can be acted on.
  if (/unknown rpc error/i.test(message)) {
    const reason = details.replace(/\s+/g, ' ').trim().slice(0, 160)
    return `Circle returned an error${code !== null ? ` (${code})` : ''}${reason ? `: ${reason}` : ''}. The operator can find the cause in the Circle Console (Client Key, Passkey Domain, Gas Station policy).`
  }
  return (message.split('Details:')[0].trim() || 'Could not use the passkey. Try again.').slice(0, 200)
}

/**
 * The same failure as a short fixed code, for the operator's count of why passkey steps fail. It never carries Circle's text or anything
 * the person typed: only one word from this list leaves the browser.
 */
export type PasskeyErrorCode = 'cancelled' | 'exists' | 'domain' | 'unsupported' | 'mainnet_policy' | 'key_mismatch' | 'chain_unsupported' | 'owner_not_found' | 'key_rejected' | 'network' | 'circle_error' | 'other'

export function passkeyErrorCode(e: unknown): PasskeyErrorCode {
  const { name, message, details, code } = pick(e)
  const all = `${message} ${details}`
  if (name === 'NotAllowedError') return 'cancelled'
  if (name === 'InvalidStateError') return 'exists'
  if (name === 'SecurityError') return 'domain'
  if (name === 'NotSupportedError') return 'unsupported'
  if (code === 155509 || /155509|paymaster policy/i.test(all)) return 'mainnet_policy'
  if (/TEST_API key cannot be used|LIVE_API key cannot be used/i.test(all)) return 'key_mismatch'
  if (code === 155507 || /155507/.test(all)) return 'chain_unsupported'
  if (code === 155512 || /155512/.test(all)) return 'owner_not_found'
  if (/401|403|unauthor|client key|invalid credentials|invalid api key/i.test(all)) return 'key_rejected'
  if (/failed to fetch|networkerror|load failed/i.test(all)) return 'network'
  if (/unknown rpc error/i.test(message)) return 'circle_error'
  return 'other'
}
