import { describe, expect, test } from 'bun:test'
import { checkAllowedOrigins, type Finding } from '../scripts/coolify/origins'

const levels = (f: Finding[]) => f.map((x) => x.level)
const test_ = { mainnetLive: false, admins: 1 }
const live = { mainnetLive: true, admins: 1 }

describe('preflight: ALLOWED_ORIGINS', () => {
  test('empty is a warning while only testnet runs and a failure once mainnet is live', () => {
    for (const empty of [undefined, '', '  ', ' , ,']) {
      expect(levels(checkAllowedOrigins(empty, test_))).toEqual(['warn'])
      expect(levels(checkAllowedOrigins(empty, live))).toEqual(['fail'])
    }
  })

  test('the message names the setting, an example, and the admin sign-in when admins are listed', () => {
    const [withAdmin] = checkAllowedOrigins('', live)
    expect(withAdmin.message).toContain('https://tactora.xyz')
    expect(withAdmin.message).toContain('admin wallet sign-in')
    expect(withAdmin.message).toContain('required once mainnet is live')
    const [noAdmin] = checkAllowedOrigins('', { mainnetLive: false, admins: 0 })
    expect(noAdmin.message).not.toContain('admin wallet sign-in')
    expect(noAdmin.message).not.toContain('required once')
  })

  test('good origins pass, with www and a port, case and a trailing slash tolerated', () => {
    expect(levels(checkAllowedOrigins('https://tactora.xyz,https://www.tactora.xyz', live))).toEqual(['ok'])
    expect(levels(checkAllowedOrigins('https://tactora.xyz/', live))).toEqual(['ok'])
    expect(levels(checkAllowedOrigins('HTTPS://Tactora.XYZ', live))).toEqual(['ok'])
    expect(levels(checkAllowedOrigins('https://staging.tactora.xyz:8443', live))).toEqual(['ok'])
    expect(checkAllowedOrigins(' https://tactora.xyz , https://www.tactora.xyz ', live)[0].message).toBe('ALLOWED_ORIGINS: https://tactora.xyz, https://www.tactora.xyz')
  })

  test('an entry the browser could never match fails on any network, and says what to write', () => {
    const cases: Record<string, string> = {
      'tactora.xyz': 'not an origin',
      'https://tactora.xyz/app': 'https://tactora.xyz',
      'https://tactora.xyz:443': 'https://tactora.xyz',
      'http://localhost:80': 'http://localhost',
      'ftp://tactora.xyz': 'not an http or https origin',
      '*': 'not an origin',
      'https://': 'not an origin',
    }
    for (const [entry, hint] of Object.entries(cases)) {
      for (const opts of [test_, live]) {
        const f = checkAllowedOrigins(entry, opts)
        expect(levels(f)).toEqual(['fail'])
        expect(f[0].message).toContain(hint)
      }
    }
  })

  test('one bad entry fails the run even when another is fine, and the good one is not reported as ok', () => {
    const f = checkAllowedOrigins('https://tactora.xyz,tactora.xyz', test_)
    expect(levels(f)).toEqual(['fail'])
  })

  test('plain http is fine for a local host and a warning on testnet, a failure on mainnet, for anything else', () => {
    expect(levels(checkAllowedOrigins('http://localhost:8080,http://127.0.0.1:5173', live))).toEqual(['ok'])
    expect(levels(checkAllowedOrigins('http://tactora.xyz', test_))).toEqual(['warn'])
    expect(levels(checkAllowedOrigins('http://tactora.xyz', live))).toEqual(['fail'])
    expect(levels(checkAllowedOrigins('http://localhost.evil.example', live))).toEqual(['fail'])
  })
})
