/**
 * Builds the brand-kit library: motion clips (animated SVG, 1 to 5 seconds), still images, avatars and partner banners.
 *
 *   bun scripts/brand/build-assets.ts        (then: bun scripts/brand/export-png.ts)
 *
 * Output: public/brand/{motion,images,avatars,partners}/ and src/brand/assets.json (the list the Brand Kit page reads).
 * Everything is drawn from the logo geometry. The only text in any file is the partner name on the partner banners.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYMBOL, WORDMARK_METRICS } from './logo-geometry.ts'
import { COLORS, GAP, GRADIENTS, MARK_H, MARK_W, SM, WM, colorPaths, r, svg, symbolGroup, wordPaths, type SymbolFill, type Tone } from './shared.ts'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'public', 'brand')
for (const d of ['motion', 'images', 'avatars', 'partners']) mkdirSync(join(OUT, d), { recursive: true })
const write = (rel: string, body: string) => writeFileSync(join(OUT, rel), body)

export interface Asset {
  id: string
  kind: 'motion' | 'image' | 'avatar' | 'partner'
  name: string
  note: string
  /** Path under /brand/ without extension. Motion: `.svg` is animated, `-poster.svg` and `-poster.png` are the still. Others: `.svg` and `.png`. */
  file: string
  /** Pixel size of the PNG. */
  w: number
  h: number
  seconds?: number
  /** Needs the Geist font to render the PNG (it has text). */
  text?: boolean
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

const wash = (id: string, W: number, H: number) =>
  `<defs><linearGradient id="${id}w" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${W}" y2="${H}"><stop offset="0" stop-color="#DDE2F6"/><stop offset=".46" stop-color="#E6E1EE"/><stop offset="1" stop-color="#DCE0F4"/></linearGradient>` +
  `<radialGradient id="${id}p" gradientUnits="userSpaceOnUse" cx="${r(W * 0.88)}" cy="${r(H * 0.06)}" r="${r(Math.max(W, H) * 0.6)}"><stop offset="0" stop-color="#FAE2CE" stop-opacity=".85"/><stop offset="1" stop-color="#FAE2CE" stop-opacity="0"/></radialGradient>` +
  `<radialGradient id="${id}l" gradientUnits="userSpaceOnUse" cx="${r(W * 0.06)}" cy="0" r="${r(Math.max(W, H) * 0.6)}"><stop offset="0" stop-color="#D2DCFC" stop-opacity=".95"/><stop offset="1" stop-color="#D2DCFC" stop-opacity="0"/></radialGradient></defs>` +
  `<rect width="${W}" height="${H}" fill="url(#${id}w)"/><rect width="${W}" height="${H}" fill="url(#${id}p)"/><rect width="${W}" height="${H}" fill="url(#${id}l)"/>`

/** The three blades as a faded, oversized shape (the watermark look). */
const blades = (id: string, x: number, y: number, scale: number, opacity: number, tone: Tone = 'dark', flat?: string) =>
  `<g transform="translate(${r(x)} ${r(y)}) scale(${scale})" opacity="${opacity}">` +
  (flat
    ? `<path d="${SYMBOL.all}" fill="${flat}"/>`
    : `${GRADIENTS(id, tone)}${colorPaths(id)}`) +
  `</g>`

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
  extra?: (id: string) => string
}

const EASE = 'cubic-bezier(.22,1,.36,1)'

// Two symbol clips and the two intros: a reveal, a shine and a full opener are all a team needs from an animated SVG.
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
  {
    seconds: 3,
    slug: 'shine',
    name: 'Shine',
    note: 'A soft light sweeps across the mark and rests. For a hero, a splash screen or a hover.',
    css: `.sw{animation:sweep 3s cubic-bezier(.45,0,.2,1) infinite both}@keyframes sweep{0%{transform:translateX(0)}42%{transform:translateX(1300px)}100%{transform:translateX(1300px)}}`,
    extra: (id) => shineDefs(id),
  },
]

function symbolClipSvg(c: Clip, animated: boolean) {
  // The symbol clips sit on the deep field in the library, so they use the lifted tones.
  const id = `m${c.seconds}`
  const style = animated ? `<style>${BASE}${c.css}${REDUCED}</style>` : ''
  const extra = animated && c.extra ? c.extra(id) : ''
  const sweep = animated && c.slug === 'shine' ? shineRect(id) : ''
  return svg(MV.w, MV.h, `${MV.x} ${MV.y} ${MV.w} ${MV.h}`, `${style}<defs>${extra}</defs>${pieces(id, 'dark')}${sweep}`, `Tactora motion, ${c.seconds} second ${c.name.toLowerCase()}`)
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
for (const [theme, word] of [['light', COLORS.ink], ['dark', COLORS.white]] as const) {
  const file = `motion/tactora-motion-5s-intro-${theme}`
  const tone: Tone = theme === 'dark' ? 'dark' : 'light'
  write(`${file}.svg`, introSvg(word, true, `i5${theme[0]}`, tone))
  write(`${file}-poster.svg`, introSvg(word, false, `i5${theme[0]}p`, tone))
  assets.push({
    id: theme === 'light' ? 'M5' : 'M5D',
    kind: 'motion',
    name: `5s Intro, ${theme === 'light' ? 'for light backgrounds' : 'for dark backgrounds'}`,
    note: 'Mark assembles, the wordmark slides in, a shine passes, then it holds and fades. The full lockup reveal for a video opener or a splash.',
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
    id: '001',
    slug: 'hero-dark',
    name: 'Hero, dark',
    note: 'The deep field with the three blades blown up and faded. Hero banners and wallpaper.',
    w: 1920,
    h: 1080,
    body: (id) => glow(id, 1920, 1080) + blades(id + 'b', 1000, 140, 1.55, 0.16),
  },
  {
    id: '002',
    slug: 'hero-light',
    name: 'Hero, light',
    note: 'The app background: pale wash with a faint watermark. Light heroes and slides.',
    w: 1920,
    h: 1080,
    body: (id) => wash(id, 1920, 1080) + blades(id + 'b', 1060, 250, 1.4, 0.2, 'light'),
  },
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
const AVATARS: { name: string; bg: { flat: string }; mark: SymbolFill; scale?: number }[] = [
  { name: 'Deep', bg: { flat: COLORS.deep }, mark: 'color-dark' },
  { name: 'Pale', bg: { flat: COLORS.pale }, mark: 'color' },
  { name: 'Indigo', bg: { flat: COLORS.brand }, mark: '#FFFFFF' },
  { name: 'Ink', bg: { flat: COLORS.ink }, mark: '#FFFFFF' },
  { name: 'White', bg: { flat: '#FFFFFF' }, mark: COLORS.brand },
  { name: 'Periwinkle', bg: { flat: '#7FA0FA' }, mark: COLORS.deep },
]
AVATARS.forEach((a, i) => {
  const id = String(i + 1).padStart(2, '0')
  const S = 1000
  const bg = `<rect width="${S}" height="${S}" fill="${a.bg.flat}"/>`
  const file = `avatars/tactora-avatar-${id}`
  write(`${file}.svg`, svg(S, S, `0 0 ${S} ${S}`, bg + place(`a${id}`, a.mark, 500, 500, S * (a.scale ?? 0.56)), `Tactora avatar ${id}`))
  assets.push({ id: `A${id}`, kind: 'avatar', name: a.name, note: 'Square, full bleed. Platforms crop it to a circle: the mark stays inside the safe area.', file, w: 512, h: 512 })
})

// ================================================================ PARTNER BANNERS (1500 x 500)
function partnerBanner(theme: 'dark' | 'light', partner: 'Arc' | 'Circle' | null, id: string) {
  const W = 1500
  const H = 500
  const dark = theme === 'dark'
  const fg = dark ? COLORS.white : COLORS.ink
  const sub = dark ? 'rgba(255,255,255,.55)' : 'rgba(24,23,26,.5)'
  const bg = dark ? glow(id, W, H, 0.3) : wash(id, W, H)
  const left = lockupGroup(id + 'l', fg, 470, 250, 56, dark ? 'dark' : 'light')
  const cross = `<path d="M730 230L770 270M770 230L730 270" stroke="${sub}" stroke-width="5" stroke-linecap="round"/>`
  const right = partner
    ? `<text x="1030" y="282" text-anchor="middle" font-family="Geist, Inter, system-ui, sans-serif" font-size="92" font-weight="600" letter-spacing="-2" fill="${fg}">${partner}</text>`
    : `<rect x="880" y="190" width="300" height="120" rx="26" fill="none" stroke="${sub}" stroke-width="3" stroke-dasharray="10 9"/><text x="1030" y="259" text-anchor="middle" font-family="Geist, Inter, system-ui, sans-serif" font-size="26" font-weight="500" fill="${sub}">Partner logo</text>`
  return svg(W, H, `0 0 ${W} ${H}`, bg + left + cross + right, `Tactora and ${partner ?? 'partner'}`)
}
for (const [slug, partner, label, note] of [
  ['arc', 'Arc', 'Tactora x Arc', 'For announcements about the Arc network. Arc is set as plain text: use the official Arc mark from Arc\u2019s own brand page and only with their approval.'],
  ['circle', 'Circle', 'Tactora x Circle', 'For announcements about USDC, CCTP and the passkey wallet. Circle is set as plain text: use the official Circle mark from Circle\u2019s own brand page and only with their approval.'],
  ['partner', null, 'Tactora x Partner', 'A blank slot for any partner. Drop their official logo into the dashed box.'],
] as const) {
  for (const theme of ['dark', 'light'] as const) {
    const file = `partners/tactora-x-${slug}-${theme}`
    write(`${file}.svg`, partnerBanner(theme, partner, `p${slug[0]}${theme[0]}`))
    assets.push({ id: `P-${slug}-${theme}`, kind: 'partner', name: `${label}, ${theme}`, note, file, w: 1500, h: 500, text: true })
  }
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
