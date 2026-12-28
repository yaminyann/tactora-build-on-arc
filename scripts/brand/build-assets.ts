/**
 * Builds the brand-kit library: two motion clips (animated SVG), the share card and two avatars.
 *
 *   bun scripts/brand/build-assets.ts        (then: bun scripts/brand/export-png.ts)
 *
 * Output: public/brand/{motion,images,avatars}/ and src/brand/assets.json (the list the Brand Kit page reads).
 * Everything is drawn from the logo geometry, so no file holds any text.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYMBOL, WORDMARK_METRICS } from './logo-geometry.ts'
import { COLORS, GAP, GRADIENTS, MARK_H, MARK_W, SM, WM, colorPaths, r, svg, symbolGroup, wordPaths, type SymbolFill, type Tone } from './shared.ts'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'public', 'brand')
for (const d of ['motion', 'images', 'avatars']) mkdirSync(join(OUT, d), { recursive: true })
const write = (rel: string, body: string) => writeFileSync(join(OUT, rel), body)

export interface Asset {
  id: string
  kind: 'motion' | 'image' | 'avatar'
  name: string
  note: string
  /** Path under /brand/ without extension. Motion: `.svg` is animated, `-poster.svg` and `-poster.png` are the still. Others: `.svg` and `.png`. */
  file: string
  /** Pixel size of the PNG. */
  w: number
  h: number
  seconds?: number
}
const assets: Asset[] = []

const BOX = SYMBOL.box
const sw = (x: number, y: number, w: number) => {
  // transform that puts the symbol's box centre at (x, y) with width w
  const s = w / BOX.w
  return { s, t: `translate(${r(x - w / 2)} ${r(y - (BOX.h * s) / 2 - BOX.y * s)}) scale(${r(s)})` }
}
const place = (id: string, fill: SymbolFill, cx: number, cy: number, w: number) => symbolGroup(id, fill, sw(cx, cy, w).t)

// ---------------------------------------------------------------- backgrounds
/** The deep field with one soft indigo light in the top right corner. */
const glow = (id: string, W: number, H: number, a = 0.34) =>
  `<defs><radialGradient id="${id}a" gradientUnits="userSpaceOnUse" cx="${r(W * 0.8)}" cy="${r(H * 0.05)}" r="${r(Math.max(W, H) * 0.55)}"><stop offset="0" stop-color="#5131FA" stop-opacity="${a}"/><stop offset="1" stop-color="#5131FA" stop-opacity="0"/></radialGradient></defs>` +
  `<rect width="${W}" height="${H}" fill="${COLORS.deep}"/><rect width="${W}" height="${H}" fill="url(#${id}a)"/>`

/** The three blades as a faded, oversized shape (the watermark look). */
const blades = (id: string, x: number, y: number, scale: number, opacity: number) =>
  `<g transform="translate(${r(x)} ${r(y)}) scale(${scale})" opacity="${opacity}">${GRADIENTS(id, 'dark')}${colorPaths(id)}</g>`

// ================================================================ MOTION
const PAD = 70
const MV = { x: -PAD, y: BOX.y - PAD, w: BOX.w + PAD * 2, h: BOX.h + PAD * 2 }

/** The symbol as three animatable pieces (the facet travels with the stem). */
const pieces = (id: string, tone: Tone) =>
  `${GRADIENTS(id, tone)}<g class="p bar"><path d="${SYMBOL.bar}" fill="url(#${id}-bar)"/></g><g class="p stem"><path d="${SYMBOL.stem}" fill="url(#${id}-stem)"/><path d="${SYMBOL.facet}" fill="url(#${id}-facet)"/></g><g class="p shard"><path d="${SYMBOL.shard}" fill="url(#${id}-shard)"/></g>`

const REDUCED = '@media (prefers-reduced-motion:reduce){.p,.wd{animation:none!important;opacity:1!important;transform:none!important}.sw{display:none}}'
const BASE = '.p,.wd{transform-box:fill-box;transform-origin:50% 50%}'

const shineDefs = (id: string) =>
  `<linearGradient id="${id}-shine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><clipPath id="${id}-clip"><path d="${SYMBOL.all}"/></clipPath>`
const shineRect = (id: string) => `<g clip-path="url(#${id}-clip)"><g transform="skewX(-22)"><rect class="sw" x="-420" y="-40" width="150" height="620" fill="url(#${id}-shine)"/></g></g>`

interface Clip {
  seconds: number
  slug: string
  name: string
  note: string
  css: string
}

const EASE = 'cubic-bezier(.22,1,.36,1)'

// A reveal and a full opener are all a team needs from an animated SVG.
const symbolClips: Clip[] = [
  {
    seconds: 2,
    slug: 'assemble',
    name: 'Assemble',
    note: 'Each blade slides in from its own side and locks into the T. The standard logo reveal.',
    css:
      `.bar{animation:inBar 2s ${EASE} infinite both}.stem{animation:inStem 2s ${EASE} infinite both}.shard{animation:inShard 2s ${EASE} infinite both}` +
      `@keyframes inBar{0%{opacity:0;transform:translateX(-170px)}30%{opacity:1;transform:none}84%{opacity:1;transform:none}100%{opacity:0;transform:translateX(40px)}}` +
      `@keyframes inStem{0%,8%{opacity:0;transform:translateY(160px)}40%{opacity:1;transform:none}84%{opacity:1;transform:none}100%{opacity:0;transform:translateY(-30px)}}` +
      `@keyframes inShard{0%,16%{opacity:0;transform:translate(150px,-60px)}50%{opacity:1;transform:none}84%{opacity:1;transform:none}100%{opacity:0;transform:translate(40px,-20px)}}`,
  },
]

function symbolClipSvg(c: Clip, animated: boolean) {
  // The symbol clips sit on the deep field in the library, so they use the lifted tones.
  const id = `m${c.seconds}`
  const style = animated ? `<style>${BASE}${c.css}${REDUCED}</style>` : ''
  return svg(MV.w, MV.h, `${MV.x} ${MV.y} ${MV.w} ${MV.h}`, `${style}<defs></defs>${pieces(id, 'dark')}`, `Tactora motion, ${c.seconds} second ${c.name.toLowerCase()}`)
}

/** The 5 second intro: the mark assembles, the wordmark slides in, a shine passes, it holds and fades. */
function introSvg(word: string, animated: boolean, id: string, tone: Tone) {
  const cap = WORDMARK_METRICS.cap
  const capCenter = -cap / 2
  const top = capCenter - MARK_H / 2
  const bottom = capCenter + MARK_H / 2
  const w = MARK_W + GAP + WM.width
  const pad = 70
  const vb = `${-pad} ${r(top - pad)} ${r(w + pad * 2)} ${r(bottom - top + pad * 2)}`
  const css =
    `${BASE}` +
    `.bar{animation:iBar 5s ${EASE} infinite both}.stem{animation:iStem 5s ${EASE} infinite both}.shard{animation:iShard 5s ${EASE} infinite both}.wd{animation:iWord 5s ${EASE} infinite both}.sw{animation:iSweep 5s cubic-bezier(.45,0,.2,1) infinite both}` +
    `@keyframes iBar{0%{opacity:0;transform:translateX(-170px)}12%{opacity:1;transform:none}88%{opacity:1;transform:none}100%{opacity:0}}` +
    `@keyframes iStem{0%,3%{opacity:0;transform:translateY(160px)}16%{opacity:1;transform:none}88%{opacity:1;transform:none}100%{opacity:0}}` +
    `@keyframes iShard{0%,6%{opacity:0;transform:translate(150px,-60px)}20%{opacity:1;transform:none}88%{opacity:1;transform:none}100%{opacity:0}}` +
    `@keyframes iWord{0%,14%{opacity:0;transform:translateX(-36px)}34%{opacity:1;transform:none}88%{opacity:1;transform:none}100%{opacity:0}}` +
    `@keyframes iSweep{0%,44%{transform:translateX(0)}68%{transform:translateX(1300px)}100%{transform:translateX(1300px)}}` +
    REDUCED
  const markT = `translate(0 ${r(top - BOX.y * SM)}) scale(${r(SM)})`
  const inner =
    (animated ? `<style>${css}</style>` : '') +
    `<defs>${animated ? shineDefs(id) : ''}</defs>` +
    `<g transform="${markT}">${pieces(id, tone)}${animated ? shineRect(id) : ''}</g>` +
    `<g transform="translate(${r(MARK_W + GAP)} 0)"><g class="wd">${wordPaths(word)}</g></g>`
  return svg(w + pad * 2, bottom - top + pad * 2, vb, inner, 'Tactora motion, 5 second intro')
}

for (const c of symbolClips) {
  const file = `motion/tactora-motion-${c.seconds}s-${c.slug}`
  write(`${file}.svg`, symbolClipSvg(c, true))
  write(`${file}-poster.svg`, symbolClipSvg(c, false))
  assets.push({ id: `M${c.seconds}`, kind: 'motion', name: `${c.seconds}s ${c.name}`, note: c.note, file, w: 1000, h: Math.round((1000 * MV.h) / MV.w), seconds: c.seconds })
}
{
  const file = 'motion/tactora-motion-5s-intro-dark'
  write(`${file}.svg`, introSvg(COLORS.white, true, 'i5d', 'dark'))
  write(`${file}-poster.svg`, introSvg(COLORS.white, false, 'i5dp', 'dark'))
  assets.push({
    id: 'M5D',
    kind: 'motion',
    name: '5s Intro',
    note: 'The mark assembles, the wordmark slides in, a light passes, then it holds and fades. For a video opener or a splash, on a dark background.',
    file,
    w: 1600,
    h: 0,
    seconds: 5,
  })
}

// ================================================================ STILL IMAGES
interface Still {
  id: string
  name: string
  note: string
  slug: string
  w: number
  h: number
  body: (id: string) => string
}

const lockupGroup = (id: string, wordFill: string, cx: number, cy: number, capH: number, tone: Tone) => {
  const k = capH / WORDMARK_METRICS.cap
  const lw = (MARK_W + GAP + WM.width) * k
  const x0 = cx - lw / 2
  const capCenter = -WORDMARK_METRICS.cap / 2
  const top = capCenter - MARK_H / 2
  const base = cy + capH / 2 // baseline so that the caps centre on cy
  return (
    symbolGroup(id, tone === 'dark' ? 'color-dark' : 'color', `translate(${r(x0)} ${r(base + top * k - BOX.y * SM * k)}) scale(${r(SM * k)})`) +
    `<g transform="translate(${r(x0 + (MARK_W + GAP) * k)} ${r(base)}) scale(${r(k)})">${wordPaths(wordFill)}</g>`
  )
}

const stills: Still[] = [
  {
    id: '003',
    slug: 'share-card',
    name: 'Share card',
    note: '1200 by 630 link preview with the lockup. Open Graph and X link cards.',
    w: 1200,
    h: 630,
    body: (id) => glow(id, 1200, 630) + blades(id + 'b', 760, 70, 0.95, 0.12) + lockupGroup(id + 'l', COLORS.white, 600, 315, 74, 'dark'),
  },
]
for (const s of stills) {
  const file = `images/tactora-${s.id}-${s.slug}`
  write(`${file}.svg`, svg(s.w, s.h, `0 0 ${s.w} ${s.h}`, s.body(`i${s.id}`), `Tactora ${s.name}`))
  assets.push({ id: s.id, kind: 'image', name: s.name, note: s.note, file, w: s.w, h: s.h })
}

// ================================================================ AVATARS
const AVATARS: { id: string; name: string; bg: string; mark: SymbolFill }[] = [
  { id: '01', name: 'Deep', bg: COLORS.deep, mark: 'color-dark' },
  { id: '03', name: 'Indigo', bg: COLORS.brand, mark: '#FFFFFF' },
]
for (const a of AVATARS) {
  const S = 1000
  const file = `avatars/tactora-avatar-${a.id}`
  write(`${file}.svg`, svg(S, S, `0 0 ${S} ${S}`, `<rect width="${S}" height="${S}" fill="${a.bg}"/>` + place(`a${a.id}`, a.mark, 500, 500, S * 0.56), `Tactora avatar ${a.id}`))
  assets.push({ id: `A${a.id}`, kind: 'avatar', name: a.name, note: 'Square, full bleed. Platforms crop it to a circle: the mark stays inside the safe area.', file, w: 512, h: 512 })
}

// ================================================================ manifest
// Heights of the lockup assets come from their viewBox ratio.
for (const a of assets) {
  if (a.h === 0) {
    const w = MARK_W + GAP + WM.width + 140
    const h = MARK_H + 140
    a.h = Math.round((a.w * h) / w)
  }
}
mkdirSync(join(ROOT, 'src', 'brand'), { recursive: true })
writeFileSync(join(ROOT, 'src', 'brand', 'assets.json'), JSON.stringify(assets, null, 2) + '\n')
console.log(`wrote ${assets.length} library entries`)
