import { clsx } from 'clsx'
import { SYMBOL_PATHS } from '@/brand/logoPaths'

/*
 * The picture on an announcement: the blades of the mark, large and cropped, in the brand tones. Drawn from the same
 * geometry as the logo, chosen by the category and the entry's id, so there are no image files to keep or upload.
 */

interface Tones {
  bg: string
  bar: string
  stem: string
  facet: string
  shard: string
}

const TONES: Record<string, Tones> = {
  Product: { bg: '#5131FA', bar: '#FFFFFF', stem: '#C2C4FE', facet: '#9696FD', shard: '#A9BDFF' },
  Agent: { bg: '#0A0A29', bar: '#6C65FB', stem: '#4C35E6', facet: '#2C1B90', shard: '#93AEFF' },
  Developers: { bg: '#E0E2FF', bar: '#5131FA', stem: '#3B1BDA', facet: '#261575', shard: '#7FA0FA' },
  Brand: { bg: '#F0F1FF', bar: '#6C65FB', stem: '#3B1BDA', facet: '#261575', shard: '#7FA0FA' },
  Security: { bg: '#18171A', bar: '#FFFFFF', stem: '#9696FD', facet: '#5131FA', shard: '#7FA0FA' },
}

/** Where the mark sits in the 640 by 280 frame: each layout is a list of [x, y, scale, opacity]. */
const LAYOUTS: [number, number, number, number][][] = [
  [[250, -46, 0.78, 1]],
  [
    [44, 138, 0.2, 0.35],
    [190, 84, 0.33, 0.6],
    [396, 12, 0.5, 1],
  ],
  [
    [-150, 20, 0.62, 0.22],
    [360, 66, 0.36, 1],
  ],
]

const hash = (text: string) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7)

export function NewsCover({ id, category, className }: { id: string; category: string; className?: string }) {
  const tones = TONES[category] ?? TONES.Product
  const layout = LAYOUTS[hash(id) % LAYOUTS.length]
  return (
    <svg viewBox="0 0 640 280" preserveAspectRatio="xMidYMid slice" className={clsx('block w-full', className)} aria-hidden="true" focusable="false">
      <rect width="640" height="280" fill={tones.bg} />
      {layout.map(([x, y, scale, opacity]) => (
        <g key={`${x}:${y}`} transform={`translate(${x} ${y}) scale(${scale})`} opacity={opacity}>
          <path d={SYMBOL_PATHS.bar} fill={tones.bar} />
          <path d={SYMBOL_PATHS.stem} fill={tones.stem} />
          <path d={SYMBOL_PATHS.facet} fill={tones.facet} />
          <path d={SYMBOL_PATHS.shard} fill={tones.shard} />
        </g>
      ))}
    </svg>
  )
}
