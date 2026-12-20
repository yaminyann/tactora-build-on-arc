/**
 * The brand films, drawn and encoded inside headless Chrome (bundled and served by build-video.ts).
 *
 * Every picture is a pure function of time: draw(ctx, t) paints frame t of a film on a 2D canvas from the logo geometry, so a
 * film is the same on every run. Frames go straight from the canvas into Chrome's WebCodecs encoders (VP9 for WebM, H.264 for MP4);
 * nothing is recorded in real time and nothing is downloaded. Loops start and end in the same state, so the seam cannot be seen.
 */
import { SYMBOL, WORDMARK_METRICS, wordmarkLetters } from '../logo-geometry'
import { GRADIENT_DEFS, GRADIENT_DEFS_ON_DARK } from '../shared'

// ---------------------------------------------------------------- colours (src/brand/palette.ts)
const DEEP = '#0A0A29'
const INDIGO = '#5131FA'
const PALE = '#EEF0FF'
const WHITE = '#FFFFFF'

// ---------------------------------------------------------------- easing and time helpers
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
/** 0 before `a`, 1 after `b`, linear between. */
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a))
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2)
const easeOutExpo = (x: number) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x))
const TAU = Math.PI * 2

// ---------------------------------------------------------------- the mark
const BOX = SYMBOL.box
const PATH = { bar: new Path2D(SYMBOL.bar), stem: new Path2D(SYMBOL.stem), facet: new Path2D(SYMBOL.facet), shard: new Path2D(SYMBOL.shard) }
const ALL = new Path2D()
for (const p of Object.values(PATH)) ALL.addPath(p)

type Tone = 'light' | 'dark'
/** "light" and "dark" pick the gradient tone sets of the mark; any other string is a flat CSS colour. */
type Fill = string
type Off = [number, number]
interface MarkOpts {
  /** Centre of the mark on the canvas. */
  cx: number
  cy: number
  /** Width in pixels. */
  width: number
  fill: Fill
  /** Offsets of the three pieces in symbol units (the facet travels with the stem). */
  bar?: Off
  stem?: Off
  shard?: Off
  alpha?: { bar?: number; stem?: number; shard?: number }
  /** Called inside the mark's coordinate space, clipped to the mark, for a highlight. */
  overlay?: (ctx: CanvasRenderingContext2D) => void
}

function gradientFor(ctx: CanvasRenderingContext2D, key: 'bar' | 'stem' | 'facet' | 'shard', tone: Tone) {
  const g = (tone === 'dark' ? GRADIENT_DEFS_ON_DARK : GRADIENT_DEFS)[key]
  const grad = ctx.createLinearGradient(g.x1, g.y1, g.x2, g.y2)
  for (const [o, c] of g.stops) grad.addColorStop(o, c)
  return grad
}

function drawMark(ctx: CanvasRenderingContext2D, o: MarkOpts) {
  const s = o.width / BOX.w
  ctx.save()
  ctx.translate(o.cx - o.width / 2, o.cy - (BOX.h * s) / 2 - BOX.y * s)
  ctx.scale(s, s)
  const flat = o.fill !== 'light' && o.fill !== 'dark'
  const part = (keys: ('bar' | 'stem' | 'facet' | 'shard')[], off: Off | undefined, alpha: number | undefined) => {
    if (alpha === 0) return
    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha = alpha
    if (off) ctx.translate(off[0], off[1])
    for (const k of keys) {
      ctx.fillStyle = flat ? o.fill : gradientFor(ctx, k, o.fill as Tone)
      ctx.fill(PATH[k])
    }
    ctx.restore()
  }
  part(['bar'], o.bar, o.alpha?.bar)
  part(['stem', 'facet'], o.stem, o.alpha?.stem)
  part(['shard'], o.shard, o.alpha?.shard)
  if (o.overlay) {
    ctx.save()
    ctx.clip(ALL)
    o.overlay(ctx)
    ctx.restore()
  }
  ctx.restore()
}

/** A soft diagonal band of light that travels across the mark. `p` runs from 0 to 1. */
function shine(p: number, strength = 0.5) {
  return (ctx: CanvasRenderingContext2D) => {
    if (p <= 0 || p >= 1) return
    const x = -220 + p * 1100
    ctx.save()
    ctx.transform(1, 0, Math.tan((-22 * Math.PI) / 180), 1, 0, 0)
    const g = ctx.createLinearGradient(x - 90, 0, x + 90, 0)
    g.addColorStop(0, 'rgba(255,255,255,0)')
    g.addColorStop(0.5, `rgba(255,255,255,${strength})`)
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(x - 90, -40, 180, 600)
    ctx.restore()
  }
}

function hairlines(ctx: CanvasRenderingContext2D, w: number, h: number, color: string, columns: number, cy?: number) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let k = 1; k < columns; k++) {
    const x = Math.round((w * k) / columns) + 0.5
    ctx.moveTo(x, 0)
    ctx.lineTo(x, h)
  }
  if (cy !== undefined) {
    const y = Math.round(cy) + 0.5
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
  }
  ctx.stroke()
  ctx.restore()
}

// ---------------------------------------------------------------- the films
interface Film {
  id: string
  name: string
  note: string
  w: number
  h: number
  fps: number
  seconds: number
  /** The frame used as the poster. */
  poster: number
  /** `light` films sit on a pale field and are shown on light surfaces. */
  surface: 'dark' | 'light'
  /** Target bit rate; flat pictures need little, busy ones a bit more. */
  bitrate?: number
  draw: (ctx: CanvasRenderingContext2D, t: number) => void
}

/** The three blades part, hold, and lock back together; a light passes over the mark. Starts and ends assembled. */
const heroLoop: Film = {
  id: 'hero-loop',
  name: 'Hero loop',
  note: 'The three blades part, hold and lock together while a light passes over the mark. A quiet loop for a wide hero: the mark sits on the right and the left stays clear for text.',
  w: 1600,
  h: 500,
  fps: 30,
  seconds: 8,
  poster: 0,
  surface: 'dark',
  draw(ctx, t) {
    const { w, h } = this
    ctx.fillStyle = DEEP
    ctx.fillRect(0, 0, w, h)
    hairlines(ctx, w, h, 'rgba(255,255,255,0.055)', 10, h / 2)
    const apart = easeInOut(seg(t, 0.8, 2.7)) - easeInOut(seg(t, 3.7, 5.3))
    const lock = Math.sin(Math.PI * seg(t, 5.2, 5.7)) // a tiny settle when the blades meet
    const float = Math.sin((TAU * t) / this.seconds) * 4
    drawMark(ctx, {
      cx: w * 0.74,
      cy: h / 2 + float,
      width: 280 * (1 + 0.012 * lock),
      fill: 'dark',
      bar: [-150 * apart, 0],
      stem: [0, 90 * apart],
      shard: [120 * apart, -60 * apart],
      overlay: shine(seg(t, 5.6, 7.1)),
    })
  },
}

/** The lockup: the blades arrive, the letters rise out of the baseline one by one, a light passes, then it fades. */
const lockup: Film = (() => {
  const LETTERS = wordmarkLetters()
  const CAP = WORDMARK_METRICS.cap
  const MARK_H = 1.7 * CAP
  const SM = MARK_H / BOX.h
  const MARK_W = BOX.w * SM
  const GAP = 0.2 * MARK_H
  const last = LETTERS[LETTERS.length - 1]
  const WORD_W = last.x + last.w
  const TOTAL = MARK_W + GAP + WORD_W
  return {
    id: 'lockup-dark',
    name: 'Lockup reveal',
    note: 'The blades arrive, the letters rise out of the baseline one by one, a light passes over the mark, then it fades out. An opener or a closing card, five seconds, ends on an empty frame so it can loop.',
    w: 1280,
    h: 720,
    fps: 30,
    seconds: 5,
    poster: 3.0,
    surface: 'dark',
    draw(ctx, t) {
      const { w, h } = this
      ctx.fillStyle = DEEP
      ctx.fillRect(0, 0, w, h)
      hairlines(ctx, w, h, 'rgba(255,255,255,0.05)', 8)
      const k = 700 / TOTAL // lockup units to pixels
      const ox = (w - TOTAL * k) / 2
      const baseline = h / 2 + (CAP * k) / 2
      const fade = 1 - seg(t, 4.2, 4.9)
      ctx.save()
      ctx.globalAlpha = fade
      // the mark
      const a = easeOutExpo(seg(t, 0.2, 1.3))
      const b = easeOutExpo(seg(t, 0.3, 1.4))
      const c = easeOutExpo(seg(t, 0.4, 1.5))
      drawMark(ctx, {
        cx: ox + (MARK_W * k) / 2,
        cy: baseline - ((CAP / 2) * k),
        width: MARK_W * k,
        fill: 'dark',
        bar: [-170 * (1 - a), 0],
        stem: [0, 160 * (1 - b)],
        shard: [150 * (1 - c), -60 * (1 - c)],
        alpha: { bar: clamp(a * 2), stem: clamp(b * 2), shard: clamp(c * 2) },
        overlay: shine(seg(t, 2.4, 3.5)),
      })
      // the letters rise out of the baseline: clipped just above it, so each one slides up into view
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, baseline - CAP * k - 40, w, CAP * k + 40 + 2 * k)
      ctx.clip()
      ctx.fillStyle = WHITE
      LETTERS.forEach((l, i) => {
        const p = easeOutExpo(seg(t, 1.1 + 0.1 * i, 1.9 + 0.1 * i))
        ctx.save()
        ctx.globalAlpha = fade * clamp(p * 3)
        ctx.translate(ox + (MARK_W + GAP) * k, baseline + (1 - p) * CAP * k * 0.9)
        ctx.scale(k, k)
        for (const path of l.paths) ctx.fill(new Path2D(path.d), path.evenodd ? 'evenodd' : 'nonzero')
        ctx.restore()
      })
      ctx.restore()
      ctx.restore()
    },
  }
})()

/** Large blades in indigo tints drift slowly over a pale field. Every motion is a whole number of cycles, so it loops. */
const bladesLight: Film = {
  id: 'blades-light',
  name: 'Blades, light',
  note: 'Oversized blades in tints of indigo drift slowly across a pale field. A calm background for light sections, ten seconds, seamless.',
  w: 1280,
  h: 720,
  fps: 30,
  seconds: 10,
  poster: 0,
  surface: 'light',
  bitrate: 700_000,
  draw(ctx, t) {
    const { w, h } = this
    ctx.fillStyle = PALE
    ctx.fillRect(0, 0, w, h)
    const ph = (TAU * t) / this.seconds
    const big = (cx: number, cy: number, width: number, color: string, alpha: number, dx: number, dy: number, rot: number) => {
      const s = width / BOX.w
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.translate(cx + dx, cy + dy)
      ctx.rotate(rot)
      ctx.scale(s, s)
      ctx.translate(-BOX.w / 2, -(BOX.y + BOX.h / 2))
      ctx.fillStyle = color
      ctx.fill(ALL)
      ctx.restore()
    }
    big(w * 0.62, h * 0.52, 1500, '#C2C4FE', 0.55, Math.sin(ph) * 46, Math.cos(ph) * 18, 0)
    big(w * 0.78, h * 0.6, 980, '#9696FD', 0.4, Math.sin(ph + 2.1) * 38, Math.cos(ph + 2.1) * 22, 0)
    big(w * 0.9, h * 0.7, 620, INDIGO, 0.16, Math.sin(ph + 4.2) * 30, Math.cos(ph + 4.2) * 16, 0)
    hairlines(ctx, w, h, 'rgba(81,49,250,0.10)', 8)
  },
}

/** The white mark on a flat indigo square: the blades take turns to step aside and return. Loops every six seconds. */
const markIndigo: Film = {
  id: 'mark-indigo',
  name: 'Mark on indigo',
  note: 'The white mark on flat indigo. The three blades take turns to step aside and return, then a light passes. Square, six seconds, seamless. For a card or a social post.',
  w: 720,
  h: 720,
  fps: 30,
  seconds: 6,
  poster: 0,
  surface: 'dark',
  draw(ctx, t) {
    const { w, h } = this
    ctx.fillStyle = INDIGO
    ctx.fillRect(0, 0, w, h)
    // a blade steps out and back during its own window of the loop
    const step = (a: number) => easeInOut(seg(t, a, a + 0.9)) - easeInOut(seg(t, a + 0.9, a + 1.8))
    drawMark(ctx, {
      cx: w / 2,
      cy: h / 2,
      width: 360,
      fill: WHITE,
      bar: [-60 * step(0.3), 0],
      stem: [0, 55 * step(1.1)],
      shard: [50 * step(1.9), -34 * step(1.9)],
      overlay: (ctx2) => shine(seg(t, 3.6, 5.2), 0.28)(ctx2),
    })
  },
}

const FILMS: Film[] = [heroLoop, lockup, bladesLight, markIndigo]

// ---------------------------------------------------------------- encoding
interface Encoded {
  codec: string
  /** avcC for H.264. */
  description: string | null
  chunks: { ts: number; key: boolean; size: number }[]
  data: string
}

const toBase64 = (bytes: Uint8Array): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(typeof r.result === 'string' ? (r.result.split(',')[1] ?? '') : '')
    r.onerror = () => reject(new Error('could not read the encoded bytes'))
    r.readAsDataURL(new Blob([bytes as BlobPart]))
  })

const KEY_EVERY = 60

async function encode(film: Film, which: 'vp9' | 'h264'): Promise<Encoded> {
  const canvas = document.createElement('canvas')
  canvas.width = film.w
  canvas.height = film.h
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('no 2d canvas')
  const frames = Math.round(film.seconds * film.fps)
  const frameUs = 1e6 / film.fps
  const config: VideoEncoderConfig =
    which === 'vp9'
      ? { codec: 'vp09.00.41.08', width: film.w, height: film.h, bitrate: film.bitrate ?? 1_600_000, framerate: film.fps, latencyMode: 'quality', bitrateMode: 'variable' }
      : { codec: 'avc1.4d0028', width: film.w, height: film.h, bitrate: film.bitrate ?? 1_600_000, framerate: film.fps, latencyMode: 'quality', bitrateMode: 'variable', avc: { format: 'avc' } }
  const support = await VideoEncoder.isConfigSupported(config)
  if (!support.supported) throw new Error(`${which} is not supported here`)

  const chunks: { ts: number; key: boolean; bytes: Uint8Array }[] = []
  let description: Uint8Array | null = null
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description
      if (d && !description) description = new Uint8Array(d as ArrayBuffer)
      const bytes = new Uint8Array(chunk.byteLength)
      chunk.copyTo(bytes)
      chunks.push({ ts: chunk.timestamp, key: chunk.type === 'key', bytes })
    },
    error: (e) => {
      throw e
    },
  })
  enc.configure(config)
  for (let i = 0; i < frames; i++) {
    film.draw(ctx, i / film.fps)
    const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) })
    while (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 4))
    enc.encode(frame, { keyFrame: i % KEY_EVERY === 0 })
    frame.close()
  }
  await enc.flush()
  enc.close()

  const total = chunks.reduce((n, c) => n + c.bytes.length, 0)
  const all = new Uint8Array(total)
  let o = 0
  for (const c of chunks) {
    all.set(c.bytes, o)
    o += c.bytes.length
  }
  return {
    codec: config.codec,
    description: description ? await toBase64(description) : null,
    chunks: chunks.map((c) => ({ ts: c.ts, key: c.key, size: c.bytes.length })),
    data: await toBase64(all),
  }
}

function poster(film: Film): string {
  const canvas = document.createElement('canvas')
  canvas.width = film.w
  canvas.height = film.h
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('no 2d canvas')
  film.draw(ctx, film.poster)
  return canvas.toDataURL('image/webp', 0.86).split(',')[1] ?? ''
}

const api = {
  films: () => FILMS.map(({ id, name, note, w, h, fps, seconds, surface }) => ({ id, name, note, w, h, fps, seconds, surface })),
  encode: (id: string, which: 'vp9' | 'h264') => encode(find(id), which),
  poster: (id: string) => poster(find(id)),
}
function find(id: string): Film {
  const f = FILMS.find((x) => x.id === id)
  if (!f) throw new Error(`no film ${id}`)
  return f
}
declare global {
  interface Window {
    films: typeof api
  }
}
window.films = api
