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

export const BRAND_COLORS: Swatch[] = [
  { name: 'Indigo', hex: '#5131FA', token: 'tactora-indigo', role: 'The brand colour. Actions on dark, links, selected states, the left end of the mark.' },
  { name: 'Violet', hex: '#7233FA', token: 'tactora-violet', role: 'The stem of the mark and the middle of the gradient.' },
  { name: 'Orchid', hex: '#A04FFA', token: 'tactora-orchid', role: 'Highlights and the warm end of the gradient.' },
  { name: 'Lilac', hex: '#E0A3FF', token: 'tactora-lilac', role: 'The tip of the top blade. Soft fills and glows.' },
  { name: 'Periwinkle', hex: '#7FA0FA', token: 'tactora-periwinkle', role: 'The shard. A cool counterpoint to the violets.' },
  { name: 'Deep', hex: '#0D0828', token: 'tactora-deep', role: 'The dark field behind the logo, covers and app icons.' },
  { name: 'Ink', hex: '#18171A', token: 'tactora-ink', role: 'Text and the wordmark on light backgrounds.' },
  { name: 'Mist', hex: '#DDE0F0', token: 'tactora-mist', role: 'The lavender wash behind the app. Quiet surfaces.' },
]

/** The mark's top blade, left to right. */
export const BRAND_GRADIENT = {
  css: 'linear-gradient(90deg, #4F2DFA 0%, #6B33FB 42%, #A04FFA 72%, #E0A3FF 100%)',
  tailwind: 'bg-gradient-to-r from-[#4F2DFA] via-[#A04FFA] to-[#E0A3FF]',
  stops: ['#4F2DFA', '#6B33FB', '#A04FFA', '#E0A3FF'],
}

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
