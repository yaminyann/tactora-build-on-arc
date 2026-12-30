/**
 * The landing page's artwork slots. The files in public/art are engravings drawn by code (scripts/brand/art/build.ts): one
 * white ink with its coverage in alpha, so the text colour around a frame tints them.
 *
 * To drop in a picture from somewhere else (the prompts are in scripts/brand/art/PROMPTS.md): save it in public/art, point
 * `src` at it, set `treatment` to 'image' and keep `width` and `height` in its proportions. A file that is missing or does not
 * decode shows a quiet stand-in, never a broken picture.
 */
export interface ArtSlot {
  src: string
  width: number
  height: number
  /** 'ink': tinted by the text colour. 'image': shown as it is. */
  treatment: 'ink' | 'image'
  alt: string
}

export const ART = {
  phonograph: { src: '/art/editorial-phonograph.webp', width: 1200, height: 1200, treatment: 'ink', alt: 'Engraving of a phonograph, its wide horn open to sound' },
  bridge: { src: '/art/editorial-bridge.webp', width: 1400, height: 875, treatment: 'ink', alt: 'Engraving of a stone bridge at sunrise, with coins crossing above it' },
  key: { src: '/art/editorial-key.webp', width: 1000, height: 1000, treatment: 'ink', alt: 'Engraving of an antique key with the Tactora mark set in its bow' },
  hourglass: { src: '/art/editorial-hourglass.webp', width: 800, height: 1000, treatment: 'ink', alt: 'Engraving of an hourglass, sand running into the lower glass' },
  monolith: { src: '/art/editorial-monolith.webp', width: 1200, height: 750, treatment: 'ink', alt: 'Engraving of the Tactora mark standing as a monument, light rising behind it' },
} as const satisfies Record<string, ArtSlot>

export type ArtName = keyof typeof ART
