/**
 * Voice for the Agent: a microphone button that records a short clip and sends it for transcription, and spoken replies through the
 * browser's own speech synthesis (no key, no cost, nothing leaves the device).
 *
 * Safety: speech only ever becomes TEXT in the chat, exactly as if it had been typed, and goes through the same readback. A spoken
 * "yes" never confirms a proposal (the Confirm and sign button is the only way), so a misheard word or a voice from the next room
 * cannot sign anything. The clip is sent to the backend for one request and is not kept; only the text the trader sends is saved.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Lang } from './lang'

// ---------- pure helpers ----------

/** The recorder format this browser can make: WebM with Opus where there is, MP4 on Safari. Empty means no recorder. */
export function pickMime(supported: (type: string) => boolean): string | null {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) if (supported(t)) return t
  return null
}

/** Text that reads well aloud: no Markdown marks, links, long hex strings or emoji, and no more than a few sentences. */
export function plainForSpeech(text: string, max = 400): string {
  const t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/-{3,}/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/0x[0-9a-fA-F]{8,}/g, ' ')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (t.length <= max) return t
  // Cut at the last sentence end that fits, so the voice does not stop in the middle of a word.
  const cut = t.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('। '), cut.lastIndexOf('? '))
  return end > 80 ? cut.slice(0, end + 1) : cut
}

/** The speech voice language for a message language. Latin-letter Bangla and Hindi use an Indian English voice, which reads them best. */
export function speechLang(lang: Lang): string {
  return lang === 'bn' ? 'bn-BD' : lang === 'hi' ? 'hi-IN' : lang === 'banglish' || lang === 'hinglish' ? 'en-IN' : 'en-US'
}

/** "0:07" for a recording timer. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

// ---------- speaking ----------

export const speechSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'

export function stopSpeaking() {
  if (speechSupported()) window.speechSynthesis.cancel()
}

/** Reads text aloud, replacing anything still being spoken. Does nothing where speech synthesis is missing. */
export function speak(text: string, lang: Lang) {
  if (!speechSupported()) return
  const t = plainForSpeech(text)
  if (!t) return
  const u = new SpeechSynthesisUtterance(t)
  u.lang = speechLang(lang)
  u.rate = 1
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(u)
}

const MUTE_KEY = 'tactora-agent-voice-muted'

/** Whether the agent stays silent. Silent until the trader unmutes, and the choice is remembered on this device. */
export function useVoiceMute(): [boolean, (muted: boolean) => void] {
  const [muted, setMuted] = useState(() => {
    try {
      return localStorage.getItem(MUTE_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const set = useCallback((m: boolean) => {
    setMuted(m)
    if (m) stopSpeaking()
    try {
      localStorage.setItem(MUTE_KEY, m ? 'true' : 'false')
    } catch {
      /* storage blocked: the choice lasts for this page */
    }
  }, [])
  return [muted, set]
}

// ---------- recording and transcribing ----------

export type RecorderState = 'idle' | 'recording' | 'sending'

export interface Transcription {
  text: string
}

/**
 * The language to tell the speech service, from the language the conversation is in. Whisper has no Banglish or Hinglish, so those
 * map to Bangla and Hindi (the text comes back in Bangla or Devanagari script, which the fixed rules read). English or unknown gets no
 * hint, so the service detects it. A wrong hint only matters when someone switches language mid-conversation.
 */
export function voiceLanguageHint(lang: string): 'bn' | 'hi' | undefined {
  if (lang === 'bn' || lang === 'banglish') return 'bn'
  if (lang === 'hi' || lang === 'hinglish') return 'hi'
  return undefined
}

/** `token` is the wallet's chat sign-in, when there is one: the backend counts a clip against that wallet's share of the day (M3-4). */
export async function transcribeClip(clip: Blob, symbols: string[], language?: 'bn' | 'hi', signal?: AbortSignal, token?: string | null): Promise<Transcription> {
  const type = clip.type || 'audio/webm'
  const hint = language ? `&language=${language}` : ''
  const res = await fetch(`/api/agent/transcribe?symbols=${encodeURIComponent(symbols.slice(0, 20).join(','))}${hint}`, { method: 'POST', headers: { 'content-type': type, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: clip, signal: signal ?? AbortSignal.timeout(30_000) })
  if (!res.ok) {
    let message = 'The speech service did not answer.'
    try {
      const j = (await res.json()) as { error?: { message?: string } }
      if (j.error?.message) message = j.error.message
    } catch {
      /* keep the default */
    }
    throw new Error(message)
  }
  const j = (await res.json()) as { text?: unknown }
  return { text: typeof j.text === 'string' ? j.text : '' }
}

export type RecorderError = 'denied' | 'unsupported' | 'failed'

/**
 * Press once to record, press again to stop and send. A clip shorter than 0.6 seconds is dropped (a stray tap), and a recording
 * stops by itself at `maxSeconds`. The microphone is released as soon as recording ends, and when the page is left.
 */
export function useRecorder(opts: { maxSeconds: number; onClip: (clip: Blob) => void | Promise<void>; onError: (e: RecorderError) => void }) {
  const [state, setState] = useState<RecorderState>('idle')
  const [seconds, setSeconds] = useState(0)
  const rec = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const chunks = useRef<Blob[]>([])
  const started = useRef(0)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const cancelled = useRef(false)
  const o = useRef(opts)
  useEffect(() => {
    o.current = opts
  })

  const release = useCallback(() => {
    if (timer.current) clearInterval(timer.current)
    timer.current = null
    stream.current?.getTracks().forEach((t) => t.stop())
    stream.current = null
  }, [])

  const stop = useCallback(() => {
    if (rec.current && rec.current.state !== 'inactive') rec.current.stop()
  }, [])

  const cancel = useCallback(() => {
    cancelled.current = true
    stop()
    release()
    setState('idle')
  }, [stop, release])

  const start = useCallback(async () => {
    if (state !== 'idle') return
    const mime = typeof MediaRecorder === 'undefined' ? null : pickMime((t) => MediaRecorder.isTypeSupported(t))
    if (!mime || !navigator.mediaDevices?.getUserMedia) return void o.current.onError('unsupported')
    stopSpeaking()
    let s: MediaStream
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      return void o.current.onError(e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'denied' : 'failed')
    }
    stream.current = s
    cancelled.current = false
    chunks.current = []
    const r = new MediaRecorder(s, { mimeType: mime, audioBitsPerSecond: 32_000 })
    rec.current = r
    r.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data)
    }
    r.onstop = () => {
      const length = (Date.now() - started.current) / 1000
      release()
      if (cancelled.current || length < 0.6) return void setState('idle')
      const clip = new Blob(chunks.current, { type: mime.split(';')[0] })
      setState('sending')
      Promise.resolve(o.current.onClip(clip))
        .catch(() => o.current.onError('failed'))
        .finally(() => setState('idle'))
    }
    started.current = Date.now()
    setSeconds(0)
    r.start()
    setState('recording')
    timer.current = setInterval(() => {
      const t = (Date.now() - started.current) / 1000
      setSeconds(t)
      if (t >= o.current.maxSeconds) stop()
    }, 250)
  }, [state, release, stop])

  // Leaving the page releases the microphone and drops an unfinished clip.
  useEffect(
    () => () => {
      cancelled.current = true
      if (rec.current && rec.current.state !== 'inactive') rec.current.stop()
      release()
    },
    [release],
  )

  return { state, seconds, start, stop, cancel }
}
