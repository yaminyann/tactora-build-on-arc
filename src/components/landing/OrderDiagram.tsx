/*
 * How each order type works, drawn as a price line meeting its levels. Schematic, not data: no prices or times on the axes,
 * and the words under each picture say the same thing.
 */

export const ORDER_KINDS = ['Market', 'Limit', 'Stop-loss', 'Take-profit', 'Stop-limit', 'Trailing stop', 'OCO', 'DCA'] as const
export type OrderKind = (typeof ORDER_KINDS)[number]

type Point = [number, number]
interface Level {
  y: number
  label: string
  /** Where the level starts and ends; the whole width when left out. */
  from?: number
  to?: number
  faded?: boolean
}
interface Mark {
  at: Point
  label: string
  /** Where the words sit from the dot. */
  side: 'above' | 'below'
  /** Words anchored to the dot's right edge instead of centred, so they stay inside the picture. */
  anchor?: 'start' | 'end'
}
interface Picture {
  /** What happens, in one sentence. */
  body: string
  path: Point[]
  levels: Level[]
  marks: Mark[]
  /** A second line, drawn stepped: the trailing stop. */
  steps?: Point[]
}

export const PICTURES: Record<OrderKind, Picture> = {
  Market: {
    body: 'Swapped at the best quote on offer, as soon as you sign.',
    path: [[8, 92], [50, 80], [90, 98], [130, 86], [170, 74], [210, 92], [250, 82], [312, 70]],
    levels: [],
    marks: [{ at: [170, 74], label: 'You sign, it swaps', side: 'above' }],
  },
  Limit: {
    body: 'Waits, then buys or sells only at your price or better.',
    path: [[8, 60], [46, 74], [80, 62], [118, 90], [150, 84], [186, 118], [220, 132], [262, 100], [312, 84]],
    levels: [{ y: 118, label: 'Your limit' }],
    marks: [{ at: [186, 118], label: 'Bought', side: 'below' }],
  },
  'Stop-loss': {
    body: 'Sells if the price falls to your stop, to cap a loss. A fast fall can pass it.',
    path: [[8, 66], [44, 52], [84, 72], [122, 62], [160, 92], [196, 116], [236, 134], [272, 124], [312, 146]],
    levels: [{ y: 116, label: 'Your stop' }],
    marks: [{ at: [196, 116], label: 'Sold', side: 'below' }],
  },
  'Take-profit': {
    body: 'Sells when the price rises to your target.',
    path: [[8, 120], [44, 104], [82, 112], [120, 86], [160, 92], [200, 46], [240, 34], [272, 58], [312, 50]],
    levels: [{ y: 46, label: 'Your target' }],
    marks: [{ at: [200, 46], label: 'Sold', side: 'above' }],
  },
  'Stop-limit': {
    body: 'At your stop, a limit order goes live, so it never sells below your limit.',
    path: [[8, 56], [44, 68], [80, 54], [118, 84], [150, 96], [176, 108], [216, 134], [260, 146], [312, 138]],
    levels: [
      { y: 96, label: 'Stop' },
      { y: 118, label: 'Limit' },
    ],
    marks: [
      { at: [150, 96], label: 'Goes live', side: 'above' },
      { at: [176, 108], label: 'Sold', side: 'below', anchor: 'start' },
    ],
  },
  'Trailing stop': {
    body: 'The stop climbs with the price and stays a set distance below its highest point.',
    path: [[8, 120], [44, 100], [82, 108], [118, 72], [156, 56], [196, 34], [226, 48], [256, 66], [312, 98]],
    steps: [[8, 150], [44, 150], [44, 130], [118, 130], [118, 102], [156, 102], [156, 86], [196, 86], [196, 64], [252, 64]],
    levels: [],
    marks: [
      { at: [196, 34], label: 'Highest', side: 'above' },
      { at: [252, 64], label: 'Sold', side: 'above', anchor: 'start' },
    ],
  },
  OCO: {
    body: 'A target and a stop together: when one fills, the other is cancelled.',
    path: [[8, 92], [44, 80], [82, 100], [120, 82], [160, 68], [198, 42], [232, 30], [270, 52], [312, 40]],
    levels: [
      { y: 42, label: 'Take-profit' },
      { y: 128, label: 'Stop-loss', to: 198 },
      { y: 128, label: 'Cancelled', from: 204, faded: true },
    ],
    marks: [{ at: [198, 42], label: 'Sold', side: 'above' }],
  },
  DCA: {
    body: 'One amount split into equal buys on a schedule you choose.',
    path: [[8, 84], [40, 70], [70, 96], [104, 80], [136, 108], [170, 90], [204, 116], [238, 84], [270, 94], [312, 72]],
    levels: [],
    marks: [
      { at: [40, 70], label: '1st buy', side: 'above' },
      { at: [104, 80], label: '2nd', side: 'above' },
      { at: [170, 90], label: '3rd', side: 'above' },
      { at: [238, 84], label: '4th', side: 'above' },
    ],
  },
}

const line = (points: Point[]) => points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')

export function OrderDiagram({ kind, className }: { kind: OrderKind; className?: string }) {
  const p = PICTURES[kind]
  return (
    <svg viewBox="0 0 320 170" className={className} role="img" aria-label={`${kind}: ${p.body}`}>
      {p.levels.map((l) => (
        <g key={`${l.label}-${l.from ?? 0}`}>
          <line x1={l.from ?? 0} x2={l.to ?? 320} y1={l.y} y2={l.y} className={l.faded ? 'stroke-ink/30' : 'stroke-brand'} strokeWidth="1.5" strokeDasharray="6 5" vectorEffect="non-scaling-stroke" />
          <text x={l.from ? 318 : 2} y={l.y - 6} textAnchor={l.from ? 'end' : 'start'} className={`text-[11px] font-semibold sm:text-[9px] ${l.faded ? 'fill-mute' : 'fill-brand'}`}>
            {l.label}
          </text>
        </g>
      ))}
      {p.steps && <path d={line(p.steps)} fill="none" className="stroke-brand" strokeWidth="1.5" strokeDasharray="6 5" vectorEffect="non-scaling-stroke" />}
      {p.steps && (
        <text x={2} y={164} className="fill-brand text-[11px] font-semibold sm:text-[9px]">
          Trailing stop
        </text>
      )}
      <path d={line(p.path)} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {p.marks.map((m) => (
        <g key={m.label}>
          <circle cx={m.at[0]} cy={m.at[1]} r="5.5" className="fill-brand stroke-panel" strokeWidth="2.5" />
          <text x={m.anchor === 'start' ? m.at[0] + 6 : m.at[0]} y={m.side === 'above' ? m.at[1] - 12 : m.at[1] + 20} textAnchor={m.anchor ?? 'middle'} fill="currentColor" className="text-[11px] font-semibold sm:text-[9px]">
            {m.label}
          </text>
        </g>
      ))}
    </svg>
  )
}
