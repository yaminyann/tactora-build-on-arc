/**
 * Builds every logo file from the geometry in logo-geometry.ts.
 *
 *   bun scripts/brand/build-logo.ts
 *
 * Writes public/brand/logo/*.svg (symbol, wordmark, lockups, app icon, in colour, black, white, one brand colour)
 * and src/brand/logoPaths.ts (the same paths as constants for the React logo, so the site draws inline SVG).
 * PNG exports are made from these SVGs by scripts/brand/export-png.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYMBOL, WORDMARK_METRICS } from './logo-geometry.ts'
import { COLORS, GRADIENT_DEFS, MARK_H, MARK_W, GAP, SM, WM, horizontal, stacked, symbolGroup, svg, r, wordPaths, type SymbolFill } from './shared.ts'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'public', 'brand', 'logo')
mkdirSync(OUT, { recursive: true })


// ---------------------------------------------------------------- symbol only (padded 8 percent, square)
function symbolFile(fill: SymbolFill, id: string) {
  const { x, y, w, h } = SYMBOL.box
  return svg(w, h, `${x} ${y} ${w} ${h}`, symbolGroup(id, fill, 'translate(0 0)'), 'Tactora symbol')
}

/** Square canvas with the symbol centred and 8 percent room on each side: what avatars and square image slots want. */
function symbolSquare(id: string) {
  const { w, h } = SYMBOL.box
  const side = Math.max(w, h) * 1.16
  const tx = (side - w) / 2
  const ty = (side - h) / 2 - SYMBOL.box.y
  return svg(512, 512, `0 0 ${r(side)} ${r(side)}`, symbolGroup(id, 'color', `translate(${r(tx)} ${r(ty)})`), 'Tactora symbol')
}

// ---------------------------------------------------------------- wordmark only
function wordmarkFile(fill: string) {
  const pad = 0
  const w = WM.width + pad * 2
  const h = WORDMARK_METRICS.cap + 4 // 2 units overshoot above and below
  return svg(w, h, `${-pad} ${-WORDMARK_METRICS.cap - 2} ${r(w)} ${r(h)}`, wordPaths(fill), 'Tactora')
}


// ---------------------------------------------------------------- app icon (square tile)
/** dark/light: rounded tile for favicons and web. square: full bleed (iOS applies its own mask). maskable: full bleed, mark inside the safe circle. */
function appIcon(kind: 'dark' | 'light' | 'square' | 'maskable') {
  const size = 1024
  const bg = kind === 'light' ? '#F4F2FF' : COLORS.deep
  const inner = kind === 'maskable' ? 0.5 : 0.66 // share of the tile the mark may fill
  const sm = (size * inner) / SYMBOL.box.w
  const mw = SYMBOL.box.w * sm
  const mh = SYMBOL.box.h * sm
  const tx = (size - mw) / 2
  const ty = (size - mh) / 2 - SYMBOL.box.y * sm
  const radius = kind === 'dark' || kind === 'light' ? 228 : 0
  const tile = `<rect width="${size}" height="${size}" rx="${radius}" fill="${bg}"/>`
  const inner2 = tile + symbolGroup('ic' + kind, 'color', `translate(${r(tx)} ${r(ty)}) scale(${r(sm)})`)
  return svg(size, size, `0 0 ${size} ${size}`, inner2, 'Tactora app icon')
}

// ---------------------------------------------------------------- X (Twitter) profile picture and cover
/** Profile picture: square, full bleed. X crops it to a circle, so the mark stays inside the inner 66 percent. */
function xAvatar(kind: 'dark' | 'light') {
  const size = 1000
  const bg = kind === 'dark' ? COLORS.deep : '#F4F2FF'
  const sm = (size * 0.56) / SYMBOL.box.w
  const tx = (size - SYMBOL.box.w * sm) / 2
  const ty = (size - SYMBOL.box.h * sm) / 2 - SYMBOL.box.y * sm
  const glow =
    kind === 'dark'
      ? `<defs><radialGradient id="xg${kind}" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#5131FA" stop-opacity=".38"/><stop offset="1" stop-color="#5131FA" stop-opacity="0"/></radialGradient></defs><rect width="${size}" height="${size}" fill="url(#xg${kind})"/>`
      : ''
  const inner = `<rect width="${size}" height="${size}" fill="${bg}"/>${glow}` + symbolGroup('xa' + kind, 'color', `translate(${r(tx)} ${r(ty)}) scale(${r(sm)})`)
  return svg(size, size, `0 0 ${size} ${size}`, inner, 'Tactora on X')
}

/** Cover: 3:1. The lockup sits in the middle third, clear of the profile picture (lower left) and of the crop on phones (top and bottom). */
function xCover() {
  const W = 1500
  const H = 500
  const capH = 82 // cap height of the lockup on the banner
  const k = capH / WORDMARK_METRICS.cap
  const lockW = (MARK_W + GAP + WM.width) * k
  const lockX = (W - lockW) / 2
  const baseY = H / 2 + capH / 2 // baseline: caps centred on the middle of the banner
  const capCenter = -WORDMARK_METRICS.cap / 2
  const top = capCenter - MARK_H / 2
  // Large faded blades behind the lockup, cropped by the edges: the same three shapes, scaled up.
  const bigSm = 1.5
  const bigX = W - 650 * bigSm * 0.62
  const bigY = H * 0.5 - SYMBOL.box.h * bigSm * 0.34 - SYMBOL.box.y * bigSm
  const lockMark = symbolGroup('xcm', 'color', `translate(${r(lockX)} ${r(baseY + top * k - SYMBOL.box.y * SM * k)}) scale(${r(SM * k)})`)
  const defs = `<defs>
<radialGradient id="xc-a" gradientUnits="userSpaceOnUse" cx="1180" cy="60" r="760"><stop offset="0" stop-color="#5131FA" stop-opacity=".62"/><stop offset="1" stop-color="#5131FA" stop-opacity="0"/></radialGradient>
<radialGradient id="xc-b" gradientUnits="userSpaceOnUse" cx="120" cy="520" r="620"><stop offset="0" stop-color="#A04FFA" stop-opacity=".30"/><stop offset="1" stop-color="#A04FFA" stop-opacity="0"/></radialGradient>
<linearGradient id="xc-bar" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="650" y2="0"><stop offset="0" stop-color="#4F2DFA"/><stop offset="1" stop-color="#E0A3FF"/></linearGradient>
</defs>`
  const faded = `<g transform="translate(${r(bigX)} ${r(bigY)}) scale(${bigSm})" opacity=".13"><path d="${SYMBOL.bar}" fill="url(#xc-bar)"/><path d="${SYMBOL.stem}" fill="#7233FA"/><path d="${SYMBOL.shard}" fill="#8A6BFB"/></g>`
  const inner =
    `<rect width="${W}" height="${H}" fill="${COLORS.deep}"/>` +
    defs +
    `<rect width="${W}" height="${H}" fill="url(#xc-a)"/><rect width="${W}" height="${H}" fill="url(#xc-b)"/>` +
    faded +
    lockMark +
    `<g transform="translate(${r(lockX + (MARK_W + GAP) * k)} ${r(baseY)}) scale(${r(k)})">${wordPaths(COLORS.white)}</g>`
  return svg(W, H, `0 0 ${W} ${H}`, inner, 'Tactora cover')
}

const files: Record<string, string> = {
  'tactora-symbol.svg': symbolFile('color', 'sy'),
  'tactora-symbol-square.svg': symbolSquare('sq'),
  'tactora-symbol-black.svg': symbolFile(COLORS.ink, 'sb'),
  'tactora-symbol-white.svg': symbolFile(COLORS.white, 'sw'),
  'tactora-symbol-brand.svg': symbolFile(COLORS.brand, 'sr'),
  'tactora-wordmark.svg': wordmarkFile(COLORS.ink),
  'tactora-wordmark-white.svg': wordmarkFile(COLORS.white),
  'tactora-wordmark-brand.svg': wordmarkFile(COLORS.brand),
  'tactora-logo.svg': horizontal('color', COLORS.ink, 'hl', 'Tactora'),
  'tactora-logo-dark.svg': horizontal('color', COLORS.white, 'hd', 'Tactora'),
  'tactora-logo-black.svg': horizontal(COLORS.ink, COLORS.ink, 'hk', 'Tactora'),
  'tactora-logo-white.svg': horizontal(COLORS.white, COLORS.white, 'hw', 'Tactora'),
  'tactora-logo-brand.svg': horizontal(COLORS.brand, COLORS.brand, 'hr', 'Tactora'),
  'tactora-logo-stacked.svg': stacked('color', COLORS.ink, 'tl', 'Tactora'),
  'tactora-logo-stacked-dark.svg': stacked('color', COLORS.white, 'td', 'Tactora'),
  'tactora-logo-stacked-black.svg': stacked(COLORS.ink, COLORS.ink, 'tk', 'Tactora'),
  'tactora-logo-stacked-white.svg': stacked(COLORS.white, COLORS.white, 'tw', 'Tactora'),
  'tactora-app-icon.svg': appIcon('dark'),
  'tactora-app-icon-light.svg': appIcon('light'),
  'tactora-app-icon-square.svg': appIcon('square'),
  'tactora-app-icon-maskable.svg': appIcon('maskable'),
}

const xFiles: Record<string, string> = {
  'tactora-x-avatar.svg': xAvatar('dark'),
  'tactora-x-avatar-light.svg': xAvatar('light'),
  'tactora-x-cover.svg': xCover(),
}
const X_OUT = join(ROOT, 'public', 'brand', 'x')
mkdirSync(X_OUT, { recursive: true })

for (const [name, body] of Object.entries(files)) writeFileSync(join(OUT, name), body)
for (const [name, body] of Object.entries(xFiles)) writeFileSync(join(X_OUT, name), body)

// ---------------------------------------------------------------- paths for the React logo
const tsDir = join(ROOT, 'src', 'brand')
mkdirSync(tsDir, { recursive: true })
const ts = `// Generated by scripts/brand/build-logo.ts. Do not edit by hand: change scripts/brand/logo-geometry.ts and run the script.
export const SYMBOL_BOX = ${JSON.stringify(SYMBOL.box)} as const
export const SYMBOL_PATHS = {
  bar: ${JSON.stringify(SYMBOL.bar)},
  stem: ${JSON.stringify(SYMBOL.stem)},
  facet: ${JSON.stringify(SYMBOL.facet)},
  shard: ${JSON.stringify(SYMBOL.shard)},
  all: ${JSON.stringify(SYMBOL.all)},
} as const
export const SYMBOL_GRADIENTS = ${JSON.stringify(GRADIENT_DEFS)} as const
export const WORDMARK_WIDTH = ${r(WM.width)}
export const WORDMARK_CAP = ${WORDMARK_METRICS.cap}
export const WORDMARK_PATHS: readonly { d: string; evenodd: boolean }[] = ${JSON.stringify(WM.paths.map((p) => ({ d: p.d, evenodd: !!p.evenodd })))}
export const LOCKUP = { markScale: ${r(SM)}, markWidth: ${r(MARK_W)}, markHeight: ${r(MARK_H)}, gap: ${r(GAP)}, width: ${r(MARK_W + GAP + WM.width)} } as const
`
writeFileSync(join(tsDir, 'logoPaths.ts'), ts)
console.log(`wrote ${Object.keys(files).length} svg files to public/brand/logo and src/brand/logoPaths.ts`)
