import { describe, expect, test } from 'bun:test'
import { passkeyErrorMessage } from '../src/wallet/passkeyErrors'

const rpc = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra)

describe('passkey error messages', () => {
  test('browser prompt problems are explained in plain words', () => {
    expect(passkeyErrorMessage(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toContain('cancelled')
    expect(passkeyErrorMessage(Object.assign(new Error('x'), { name: 'InvalidStateError' }))).toContain('already exists')
    expect(passkeyErrorMessage(Object.assign(new Error('x'), { name: 'SecurityError' }))).toContain('passkey domain')
  })

  test('Circle code 155509 (mainnet needs a Gas Station policy) is named, not hidden as "unknown RPC error"', () => {
    const e = rpc('An unknown RPC error occurred.', { code: 155509, details: 'Paymaster policy required' })
    const m = passkeyErrorMessage(e)
    expect(m).toContain('Gas Station policy')
    expect(m).not.toMatch(/unknown RPC/i)
  })

  test('the code is found in the cause and in the details text too', () => {
    expect(passkeyErrorMessage(rpc('An unknown RPC error occurred.', { cause: { code: 155509 } }))).toContain('Gas Station policy')
    expect(passkeyErrorMessage(rpc('An unknown RPC error occurred.', { details: '{"code":155509}' }))).toContain('Gas Station policy')
  })

  test('a rejected Client Key points at the key and the Passkey Domain', () => {
    expect(passkeyErrorMessage(rpc('Request failed', { details: 'Invalid credentials.' }))).toContain('Client Key')
  })

  test('an unrecognised Circle error shows Circle\'s own reason next to the code', () => {
    const m = passkeyErrorMessage(rpc('An unknown RPC error occurred.', { code: 155999, details: 'Something specific happened' }))
    expect(m).toContain('155999')
    expect(m).toContain('Something specific happened')
  })

  test('a plain error keeps its own message', () => {
    expect(passkeyErrorMessage(new Error('Give the wallet a name'))).toBe('Give the wallet a name')
    expect(passkeyErrorMessage('weird')).toBe('Could not use the passkey. Try again.')
  })
})
