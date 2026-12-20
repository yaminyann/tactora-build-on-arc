/*
 * The Tactora palette, as data. The Brand Kit page draws from it, and tailwind.config.js carries the same hex values under
 * `tactora-*`, so a token shown on the page is a class that works.
 */

export interface Swatch {
  name: string
  hex: string
  /** Tailwind class suffix, used as `bg-tactora-indigo`, `text-tactora-indigo`. */
  token: string
  role: string
}

/*
 * One hue. Indigo is the brand colour; everything else is a tone of it, a cool light blue beside it, or a neutral.
 * There is no purple, orchid or lilac in the system, and no gradient between hues.
 */
export const BRAND_COLORS: Swatch[] = [
  { name: 'Indigo', hex: '#5131FA', token: 'tactora-indigo', role: 'The brand colour. Actions, links, selected states and the top blade of the mark.' },
  { name: 'Indigo dark', hex: '#3B1BDA', token: 'tactora-indigo-600', role: 'Pressed states and the stem of the mark.' },
  { name: 'Periwinkle', hex: '#7FA0FA', token: 'tactora-periwinkle', role: 'The brand colour on dark surfaces, and the shard of the mark.' },
  { name: 'Deep', hex: '#0A0A29', token: 'tactora-deep', role: 'The dark field behind the logo, covers and app icons.' },
  { name: 'Ink', hex: '#18171A', token: 'tactora-ink', role: 'Text and the wordmark on light backgrounds.' },
  { name: 'Mist', hex: '#DDE0F0', token: 'tactora-mist', role: 'The pale wash behind the app. Quiet surfaces.' },
]

/** Indigo from light to dark, for tints, borders and states. 500 is the brand colour. */
export const INDIGO_SCALE: { step: number; hex: string }[] = [
  { step: 50, hex: '#F0F1FF' },
  { step: 100, hex: '#E0E2FF' },
  { step: 200, hex: '#C2C4FE' },
  { step: 300, hex: '#9696FD' },
  { step: 400, hex: '#6C65FB' },
  { step: 500, hex: '#5131FA' },
  { step: 600, hex: '#3B1BDA' },
  { step: 700, hex: '#351BA7' },
  { step: 800, hex: '#261575' },
  { step: 900, hex: '#140F48' },
  { step: 950, hex: '#0A0A29' },
]

export interface UiSwatch {
  name: string
  light: string
  dark: string
  /** Tailwind class that paints it. */
  cls: string
  role: string
}

/** The interface tokens from src/index.css, in both themes. */
export const UI_COLORS: UiSwatch[] = [
  { name: 'Canvas', light: '#DDE0F0', dark: '#08090C', cls: 'bg-canvas', role: 'The page wash.' },
  { name: 'Panel', light: '#FFFFFF', dark: '#101217', cls: 'bg-panel', role: 'Cards.' },
  { name: 'Raised', light: '#F2F2F7', dark: '#1A1D24', cls: 'bg-raised', role: 'Chips, inputs, hover.' },
  { name: 'Ink', light: '#18171A', dark: '#EDF0F6', cls: 'text-ink', role: 'Text.' },
  { name: 'Mute', light: '#686876', dark: '#949DAD', cls: 'text-mute', role: 'Secondary text.' },
  { name: 'Brand', light: '#5131FA', dark: '#7FA0FA', cls: 'text-brand', role: 'Small links and marks.' },
  { name: 'Up', light: '#148068', dark: '#34D399', cls: 'text-up', role: 'Gains, buy, success.' },
  { name: 'Down', light: '#C83742', dark: '#F87181', cls: 'text-down', role: 'Losses, sell, errors.' },
  { name: 'Warn', light: '#966400', dark: '#F5B942', cls: 'text-warn', role: 'Cautions.' },
  { name: 'Candle up', light: '#3EC7A5', dark: '#3EC7A5', cls: 'text-[#3EC7A5]', role: 'Rising candles (mint).' },
  { name: 'Candle down', light: '#F7D167', dark: '#F7D167', cls: 'text-[#F7D167]', role: 'Falling candles (butter).' },
]

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

export const rgbText = (hex: string) => hexToRgb(hex).join(' ')

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio of two hex colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

/** Black or white, whichever reads better on the colour. */
export const readableOn = (hex: string) => (contrast(hex, '#FFFFFF') >= contrast(hex, '#18171A') ? '#FFFFFF' : '#18171A')
