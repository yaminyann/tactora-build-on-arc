/**
 * Tactora logo geometry: the symbol (three slanted blades) and a custom geometric wordmark, drawn as plain paths.
 * Everything is data: scripts/brand/build-logo.mjs turns it into the SVG files in public/brand/logo/.
 *
 * Symbol rules (they are what keeps the mark clean at 16 px and on a billboard):
 *   - Two angles only: 64 degrees for the "stems" and 35 degrees for the cuts. The top bar is the 45 degree exception that sets the slant.
 *   - Acute corners stay sharp (they are the speed of the mark), obtuse corners get one radius (CORNER).
 *   - The gaps between the three pieces are equal in feel (about 36 units) so they survive at small sizes.
 *
 * Wordmark rules: one stroke (STEM), one ring thickness (RING, a little heavier than the stem so round and straight strokes look equal),
 * one circle for a, c and o, x-height 100 and cap height 140. No font is used, so there is no licence to carry.
 */

export const CORNER = 18

type Pt = [number, number]

const f = (n: number) => String(Math.round(n * 100) / 100)

/** A polygon as one path with the given corner radii (0 = sharp). Corners must be convex on screen. */
export function roundedPoly(points: Pt[], radii: number[]): string {
  const n = points.length
  let d = ''
  for (let i = 0; i < n; i++) {
    const p0 = points[(i + n - 1) % n]
    const p1 = points[i]
    const p2 = points[(i + 1) % n]
    const r = radii[i] ?? 0
    const l1 = Math.hypot(p0[0] - p1[0], p0[1] - p1[1])
    const l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1])
    const u1: Pt = [(p0[0] - p1[0]) / l1, (p0[1] - p1[1]) / l1]
    const u2: Pt = [(p2[0] - p1[0]) / l2, (p2[1] - p1[1]) / l2]
    if (r <= 0) {
      d += (i === 0 ? 'M' : 'L') + f(p1[0]) + ' ' + f(p1[1])
      continue
    }
    const theta = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])))
    const k = r / Math.tan(theta / 2)
    const a: Pt = [p1[0] + u1[0] * k, p1[1] + u1[1] * k]
    const b: Pt = [p1[0] + u2[0] * k, p1[1] + u2[1] * k]
    const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0])
    d += (i === 0 ? 'M' : 'L') + f(a[0]) + ' ' + f(a[1]) + 'A' + f(r) + ' ' + f(r) + ' 0 0 ' + (cross > 0 ? 1 : 0) + ' ' + f(b[0]) + ' ' + f(b[1])
  }
  return d + 'Z'
}

// ---------------------------------------------------------------- symbol (coordinates in a 656 x 480 box, like the original artwork)

const TAN64 = Math.tan((64 * Math.PI) / 180)
const TAN35 = Math.tan((35 * Math.PI) / 180)
const TAN19 = Math.tan((19 * Math.PI) / 180)

/** Top bar: a 45 degree parallelogram. */
const BAR: Pt[] = [[0, 132], [128, 4], [650, 4], [522, 132]]

// Stem: left and right edges at 64 degrees, bottom cut at 19 degrees, a fold along a 35 degree line from the tip.
const TIP: Pt = [80, 477]
const STEM_TOP = 168
const stemLeftTop: Pt = [TIP[0] + (TIP[1] - STEM_TOP) / TAN64, STEM_TOP]
const stemRightTop: Pt = [405, STEM_TOP]
// right edge: x = 405 - (y - 168) / TAN64 ; bottom edge: from the tip up and right at 19 degrees
const sBottom = (stemRightTop[0] - TIP[0] - (TIP[1] - STEM_TOP) / TAN64) / (1 - TAN19 / TAN64)
const stemBottomRight: Pt = [TIP[0] + sBottom, TIP[1] - TAN19 * sBottom]
const uFold = (stemRightTop[0] - TIP[0] - (TIP[1] - STEM_TOP) / TAN64) / (1 - TAN35 / TAN64)
const FOLD: Pt = [TIP[0] + uFold, TIP[1] - TAN35 * uFold]

const STEM: Pt[] = [TIP, stemLeftTop, stemRightTop, stemBottomRight]
const FACET: Pt[] = [TIP, FOLD, stemBottomRight]

/** The shard: a parallelogram with edges at 66 and 34 degrees. */
const SHARD_BL: Pt = [355, 397]
const SHARD_U: Pt = [75, -167]
const SHARD_V: Pt = [195, -131.5]
const SHARD: Pt[] = [
  SHARD_BL,
  [SHARD_BL[0] + SHARD_U[0], SHARD_BL[1] + SHARD_U[1]],
  [SHARD_BL[0] + SHARD_U[0] + SHARD_V[0], SHARD_BL[1] + SHARD_U[1] + SHARD_V[1]],
  [SHARD_BL[0] + SHARD_V[0], SHARD_BL[1] + SHARD_V[1]],
]

export const SYMBOL = {
  /** Tight box of the artwork: x 0 to 650, y 4 to 477. */
  box: { x: 0, y: 4, w: 650, h: 473 },
  bar: roundedPoly(BAR, [0, CORNER, 0, CORNER]),
  stem: roundedPoly(STEM, [0, CORNER, 0, CORNER]),
  facet: roundedPoly(FACET, [0, 0, CORNER]),
  shard: roundedPoly(SHARD, [0, CORNER, 0, CORNER]),
  /** The whole mark as one path (the one-colour version): bar, stem with its fold merged, shard. */
  all: '',
}
SYMBOL.all = SYMBOL.bar + SYMBOL.stem + SYMBOL.shard

// ---------------------------------------------------------------- wordmark (baseline at y = 0, up is negative)

const X = 100 // x-height
const CAP = 140
const STEM_W = 20
const RING = 21.5
const R_OUT = 52 // circle radius with 2 units of overshoot over the x-height
const R_IN = R_OUT - RING

const ring = (cx: number, cy: number) =>
  `M${f(cx - R_OUT)} ${f(cy)}a${R_OUT} ${R_OUT} 0 1 0 ${2 * R_OUT} 0a${R_OUT} ${R_OUT} 0 1 0 ${-2 * R_OUT} 0ZM${f(cx - R_IN)} ${f(cy)}a${R_IN} ${R_IN} 0 1 1 ${2 * R_IN} 0a${R_IN} ${R_IN} 0 1 1 ${-2 * R_IN} 0Z`
const rect = (x: number, y: number, w: number, h: number) => `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`

interface Glyph {
  /** Width of the bounding box. */
  w: number
  /** Filled paths. `evenodd` ones have holes. */
  paths: { d: string; evenodd?: boolean }[]
}

const CY = -X / 2

export const GLYPHS: Record<string, (x: number) => Glyph> = {
  T: (x) => ({
    w: 112,
    paths: [{ d: `M${x} ${-CAP}h112v${STEM_W}h-${f((112 - STEM_W) / 2)}V0h-${STEM_W}V${-CAP + STEM_W}H${x}Z` }],
  }),
  a: (x) => ({
    w: 2 * R_OUT,
    paths: [{ d: ring(x + R_OUT, CY), evenodd: true }, { d: rect(x + 2 * R_OUT - STEM_W, -X, STEM_W, X) }],
  }),
  c: (x) => {
    const cx = x + R_OUT
    const a = (40 * Math.PI) / 180
    const [co, si] = [Math.cos(a), Math.sin(a)]
    const oU: Pt = [cx + R_OUT * co, CY - R_OUT * si]
    const oL: Pt = [cx + R_OUT * co, CY + R_OUT * si]
    const iU: Pt = [cx + R_IN * co, CY - R_IN * si]
    const iL: Pt = [cx + R_IN * co, CY + R_IN * si]
    return {
      w: R_OUT + R_OUT * co,
      paths: [{ d: `M${f(oU[0])} ${f(oU[1])}A${R_OUT} ${R_OUT} 0 1 0 ${f(oL[0])} ${f(oL[1])}L${f(iL[0])} ${f(iL[1])}A${R_IN} ${R_IN} 0 1 1 ${f(iU[0])} ${f(iU[1])}Z` }],
    }
  },
  t: (x) => ({
    w: 50,
    paths: [{ d: `M${x + 14} ${-124}h${STEM_W}V${-X}h16v${STEM_W}h-16V0h-${STEM_W}V${-X + STEM_W}h-14v-${STEM_W}h14Z` }],
  }),
  o: (x) => ({ w: 2 * R_OUT, paths: [{ d: ring(x + R_OUT, CY), evenodd: true }] }),
  r: (x) => {
    const cx = x + STEM_W
    const cy = -(X - R_OUT) // arc top lands exactly on the x-height
    const a = (22 * Math.PI) / 180
    const oE: Pt = [cx + R_OUT * Math.cos(a), cy - R_OUT * Math.sin(a)]
    const iE: Pt = [cx + R_IN * Math.cos(a), cy - R_IN * Math.sin(a)]
    return {
      w: STEM_W + R_OUT * Math.cos(a),
      paths: [
        { d: rect(x, -X, STEM_W, X) },
        { d: `M${f(cx - 2)} ${-X}H${f(cx)}A${R_OUT} ${R_OUT} 0 0 1 ${f(oE[0])} ${f(oE[1])}L${f(iE[0])} ${f(iE[1])}A${R_IN} ${R_IN} 0 0 0 ${f(cx)} ${f(cy - R_IN)}H${f(cx - 2)}Z` },
      ],
    }
  },
}

/** Gaps between glyph boxes, in units. Round to stem is tighter than stem to stem would be at this weight, T to a tucks under the bar. */
const WORD = 'Tactora'
const KEY: Record<string, string> = { T: 'T', a: 'a', c: 'c', t: 't', o: 'o', r: 'r' }
const GAPS = [-30, 11, 10, 9, 11, 9] // after T, a, c, t, o, r

/** The wordmark letter by letter: each letter's paths and the x of its left edge, for animations that move one letter at a time. */
export function wordmarkLetters(): { letter: string; x: number; w: number; paths: { d: string; evenodd?: boolean }[] }[] {
  const letters: { letter: string; x: number; w: number; paths: { d: string; evenodd?: boolean }[] }[] = []
  let x = 0
  for (let i = 0; i < WORD.length; i++) {
    const g = GLYPHS[KEY[WORD[i]]](x)
    letters.push({ letter: WORD[i], x, w: g.w, paths: g.paths })
    x += g.w + (GAPS[i] ?? 0)
  }
  return letters
}

export function wordmark(): { paths: { d: string; evenodd?: boolean }[]; width: number } {
  const letters = wordmarkLetters()
  const last = letters[letters.length - 1]
  return { paths: letters.flatMap((l) => l.paths), width: last.x + last.w }
}

export const WORDMARK_METRICS = { cap: CAP, xHeight: X, descent: 0 }
