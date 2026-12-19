import { describe, expect, test } from 'bun:test'
import { clock, pickMime, plainForSpeech, speechLang, transcribeClip } from '../src/trading/agent/voice'
import { fromStored, toStored, type Msg } from '../src/trading/agent/messages'
import { tr, type Lang } from '../src/trading/agent/lang'

describe('a clip is sent with the sign-in of its wallet', () => {
  const sent = async (token?: string | null) => {
    const real = globalThis.fetch
    let headers: Record<string, string> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      headers = (init?.headers ?? {}) as Record<string, string>
      return new Response(JSON.stringify({ text: 'buy one', language: 'en' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    try {
      await transcribeClip(new Blob([new Uint8Array(2000)], { type: 'audio/webm' }), ['tBTC'], undefined, undefined, token)
    } finally {
      globalThis.fetch = real
    }
    return headers
  }
  test('the bearer header is added when there is a sign-in, so the day\'s clips are counted for that wallet (M3-4)', async () => {
    expect((await sent('abc'))['authorization']).toBe('Bearer abc')
    expect((await sent(null))['authorization']).toBeUndefined()
    expect((await sent())['authorization']).toBeUndefined()
  })
})

describe('recorder format', () => {
  test('prefers WebM with Opus, falls back to MP4 (Safari), and gives null when nothing records', () => {
    expect(pickMime(() => true)).toBe('audio/webm;codecs=opus')
    expect(pickMime((t) => t === 'audio/mp4')).toBe('audio/mp4')
    expect(pickMime(() => false)).toBeNull()
  })
})

describe('text for speech', () => {
  test('marks, links, hashes and emoji are removed', () => {
    const t = plainForSpeech('**Done.** See `tBTC` at https://example.com/x and tx 0x' + 'ab'.repeat(32) + ' | table | \u{1F680}')
    expect(t).toBe('Done. See tBTC at and tx table')
  })
  test('long text is cut at a sentence end, short text is kept whole', () => {
    const sentence = 'This is a sentence that is long enough to matter here. '
    const long = sentence.repeat(20)
    const out = plainForSpeech(long, 400)
    expect(out.length).toBeLessThanOrEqual(400)
    expect(out.endsWith('.')).toBe(true)
    expect(plainForSpeech('Short one.')).toBe('Short one.')
    expect(plainForSpeech('```code```')).toBe('')
  })
  test('the voice language follows the message language', () => {
    const want: Record<Lang, string> = { en: 'en-US', bn: 'bn-BD', hi: 'hi-IN', banglish: 'en-IN', hinglish: 'en-IN' }
    for (const l of Object.keys(want) as Lang[]) expect(speechLang(l)).toBe(want[l])
  })
  test('the timer reads minutes and seconds', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(7.9)).toBe('0:07')
    expect(clock(65)).toBe('1:05')
  })
})

describe('voice messages and templates', () => {
  test('a spoken message is saved as text with a voice flag and read back with it', () => {
    const m: Msg = { id: 'v'.repeat(16), role: 'user', text: 'balance', voice: true }
    const row = toStored(m)!
    expect(row.content).toBe('balance')
    expect(row.metadata).toEqual({ voice: true })
    expect(fromStored({ ...row, createdAt: 1 })).toEqual(m)
    expect(toStored({ id: 'w'.repeat(16), role: 'user', text: 'typed' })!.metadata).toEqual({})
  })
  test('every language has the voice sentences, with their slots filled', () => {
    for (const l of ['en', 'bn', 'banglish', 'hi', 'hinglish'] as const) {
      expect(tr(l, 'spokenTable', { count: 5, total: 41, page: 1, pages: 3 })).toContain('41')
      expect(tr(l, 'spokenProposal', { title: 'Limit buy tETH', fees: '0.011 USDC' })).toContain('0.011 USDC')
      expect(tr(l, 'spokenProposalNoFees', { title: 'Limit buy tETH' })).toContain('Limit buy tETH')
      for (const k of ['voiceConfirm', 'voiceEmpty', 'voiceDenied', 'voiceFailed', 'voiceUnsupported'] as const) expect(tr(l, k).length).toBeGreaterThan(10)
    }
    // A spoken yes is explained the same way in every language: only the button signs.
    expect(tr('en', 'voiceConfirm')).toContain('Confirm and sign')
  })
})
