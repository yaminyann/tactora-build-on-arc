/**
 * Shared drawing helpers for the brand build scripts: the symbol with its tones, the wordmark, the lockups.
 * Everything here returns SVG strings; the build scripts decide which files to write.
 */
import { SYMBOL, WORDMARK_METRICS, wordmark } from './logo-geometry.ts'

export const COLORS = {
  ink: '#18171A',
  white: '#FFFFFF',
  brand: '#5131FA',
  /** Indigo 950: the dark field behind the logo, covers and app icons. */
  deep: '#0A0A29',
  /** The pale field behind the mark on light tiles. */
  pale: '#F0F1FF',
}

/*
 * The colour mark is one hue (indigo) in four tones: the top blade is the brand colour, the stem a shade darker, the fold
 * in the stem the darkest, and the shard a cool light blue. No second hue and no purple: depth comes from tone alone.
 * `light` is for white, mist and pale backgrounds; `dark` lifts each tone so the mark keeps its contrast on the deep field.
 */
export type Tone = 'light' | 'dark'

interface Gradient {
  x1: number
  y1: number
  x2: number
  y2: number
  stops: readonly (readonly [number, string])[]
}

const GRADIENTS_BY_TONE: Record<Tone, Record<'bar' | 'stem' | 'facet' | 'shard', Gradient>> = {
  light: {
    bar: { x1: 0, y1: 0, x2: 650, y2: 0, stops: [[0, '#5131FA'], [1, '#6C65FB']] },
    stem: { x1: 150, y1: 168, x2: 290, y2: 477, stops: [[0, '#4A2BEE'], [1, '#3B1BDA']] },
    facet: { x1: 80, y1: 477, x2: 290, y2: 400, stops: [[0, '#2B169A'], [1, '#261575']] },
    shard: { x1: 355, y1: 397, x2: 625, y2: 99, stops: [[0, '#7FA0FA'], [1, '#A9BDFF']] },
  },
  dark: {
    bar: { x1: 0, y1: 0, x2: 650, y2: 0, stops: [[0, '#6C65FB'], [1, '#9AA3FF']] },
    stem: { x1: 150, y1: 168, x2: 290, y2: 477, stops: [[0, '#5E4AFB'], [1, '#4C35E6']] },
    facet: { x1: 80, y1: 477, x2: 290, y2: 400, stops: [[0, '#3A25B8'], [1, '#2C1B90']] },
    shard: { x1: 355, y1: 397, x2: 625, y2: 99, stops: [[0, '#93AEFF'], [1, '#C5D2FF']] },
  },
}

/** Gradients of the symbol, in symbol space (userSpaceOnUse, so they follow the shapes under any scale). One source for the svg files and for the React logo. */
export const GRADIENT_DEFS = GRADIENTS_BY_TONE.light
export const GRADIENT_DEFS_ON_DARK = GRADIENTS_BY_TONE.dark

export const GRADIENTS = (id: string, tone: Tone = 'light') =>
  '<defs>' +
  Object.entries(GRADIENTS_BY_TONE[tone])
    .map(([k, g]) => `<linearGradient id="${id}-${k}" gradientUnits="userSpaceOnUse" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}">${g.stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`)
    .join('') +
  '</defs>'

export const colorPaths = (id: string) =>
  `<path d="${SYMBOL.bar}" fill="url(#${id}-bar)"/><path d="${SYMBOL.stem}" fill="url(#${id}-stem)"/><path d="${SYMBOL.facet}" fill="url(#${id}-facet)"/><path d="${SYMBOL.shard}" fill="url(#${id}-shard)"/>`
export const monoPaths = (fill: string) => `<path d="${SYMBOL.all}" fill="${fill}"/>`

/** 'color' = the tonal indigo mark for light backgrounds, 'color-dark' = the lifted version for dark ones, anything else is a flat colour. */
export type SymbolFill = string

export const toneOf = (fill: SymbolFill): Tone | null => (fill === 'color' ? 'light' : fill === 'color-dark' ? 'dark' : null)

export const symbolGroup = (id: string, fill: SymbolFill, transform: string) => {
  const tone = toneOf(fill)
  return tone ? `${GRADIENTS(id, tone)}<g transform="${transform}">${colorPaths(id)}</g>` : `<g transform="${transform}">${monoPaths(fill)}</g>`
}

export const WM = wordmark()
export const wordPaths = (fill: string) => WM.paths.map((p) => `<path d="${p.d}"${p.evenodd ? ' fill-rule="evenodd"' : ''} fill="${fill}"/>`).join('')

export const svg = (w: number, h: number, vb: string, inner: string, title: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${Math.round(w)}" height="${Math.round(h)}" role="img" aria-label="${title}"><title>${title}</title>${inner}</svg>\n`

export const r = (n: number) => Math.round(n * 100) / 100

// ---------------------------------------------------------------- lockups
export const MARK_H = 1.7 * WORDMARK_METRICS.cap // mark height in wordmark units
export const SM = MARK_H / SYMBOL.box.h // mark scale
export const MARK_W = SYMBOL.box.w * SM
export const GAP = 0.2 * MARK_H

export function horizontal(symFill: SymbolFill, wordFill: string, id: string, title: string) {
  const capCenter = -WORDMARK_METRICS.cap / 2
  const top = capCenter - MARK_H / 2
  const bottom = capCenter + MARK_H / 2
  const w = MARK_W + GAP + WM.width
  const tx = 0
  const ty = top - SYMBOL.box.y * SM
  const inner =
    symbolGroup(id, symFill, `translate(${r(tx)} ${r(ty)}) scale(${r(SM)})`) +
    `<g transform="translate(${r(MARK_W + GAP)} 0)">${wordPaths(wordFill)}</g>`
  return svg(Math.ceil(w), Math.ceil(bottom - top), `0 ${Math.floor(top)} ${Math.ceil(w)} ${Math.ceil(bottom - top) + 1}`, inner, title)
}

export const ST_MARK_H = 2.3 * WORDMARK_METRICS.cap
export const ST_SM = ST_MARK_H / SYMBOL.box.h
export const ST_MARK_W = SYMBOL.box.w * ST_SM
export const ST_GAP = 0.5 * WORDMARK_METRICS.cap

export function stacked(symFill: SymbolFill, wordFill: string, id: string, title: string) {
  const w = Math.max(ST_MARK_W, WM.width)
  const mx = (w - ST_MARK_W) / 2
  const wx = (w - WM.width) / 2
  const top = 0
  const wordTop = ST_MARK_H + ST_GAP
  const h = wordTop + WORDMARK_METRICS.cap
  const inner =
    symbolGroup(id, symFill, `translate(${r(mx)} ${r(top - SYMBOL.box.y * ST_SM)}) scale(${r(ST_SM)})`) +
    `<g transform="translate(${r(wx)} ${r(wordTop + WORDMARK_METRICS.cap)})">${wordPaths(wordFill)}</g>`
  return svg(w, h, `0 0 ${r(w)} ${r(h)}`, inner, title)
}
