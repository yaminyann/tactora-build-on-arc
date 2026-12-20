/**
 * Renders the brand SVGs to PNG with headless Chrome or Edge (no packages).
 *
 *   bun scripts/brand/export-png.ts            # everything
 *   bun scripts/brand/export-png.ts x          # only entries whose output name contains "x"
 *
 * Needs Chrome, Edge or Chromium. Set CHROME_PATH if it is not in a usual place.
 * Output: public/brand/png/*.png (transparent unless the SVG paints its own background), favicons and app icons in public/.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = join(import.meta.dir, '..', '..')
const LOGO = join(ROOT, 'public', 'brand', 'logo')
const XDIR = join(ROOT, 'public', 'brand', 'x')
const PNG = join(ROOT, 'public', 'brand', 'png')
mkdirSync(PNG, { recursive: true })

function findChrome(): string {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  for (const c of candidates) if (c && existsSync(c)) return c
  throw new Error('No Chrome or Edge found. Set CHROME_PATH.')
}

interface Target {
  /** Source svg, absolute. */
  src: string
  /** Output file, absolute. */
  out: string
  w: number
  h: number
  /** The svg has text: render it inline with the Geist font from Google Fonts (needs a network). */
  fonts?: boolean
}

const logo = (n: string) => join(LOGO, n)
const png = (n: string) => join(PNG, n)
const pub = (n: string) => join(ROOT, 'public', n)

const targets: Target[] = [
  // symbol
  { src: logo('tactora-symbol.svg'), out: png('tactora-symbol.png'), w: 1300, h: 946 },
  { src: logo('tactora-symbol-black.svg'), out: png('tactora-symbol-black.png'), w: 1300, h: 946 },
  { src: logo('tactora-symbol-white.svg'), out: png('tactora-symbol-white.png'), w: 1300, h: 946 },
  // wordmark
  { src: logo('tactora-wordmark.svg'), out: png('tactora-wordmark.png'), w: 2000, h: 280 },
  { src: logo('tactora-wordmark-white.svg'), out: png('tactora-wordmark-white.png'), w: 2000, h: 280 },
  // lockups (the viewBox sets the ratio: width / height ~ 4.3)
  ...['', '-dark', '-black', '-white', '-brand'].map((s) => ({ src: logo(`tactora-logo${s}.svg`), out: png(`tactora-logo${s}.png`), w: 2400, h: 556 })),
  ...['', '-dark', '-black', '-white'].map((s) => ({ src: logo(`tactora-logo-stacked${s}.svg`), out: png(`tactora-logo-stacked${s}.png`), w: 1600, h: 0 })),
  // app icons
  { src: logo('tactora-app-icon.svg'), out: png('tactora-app-icon-1024.png'), w: 1024, h: 1024 },
  { src: logo('tactora-app-icon.svg'), out: png('tactora-app-icon-512.png'), w: 512, h: 512 },
  { src: logo('tactora-app-icon-light.svg'), out: png('tactora-app-icon-light-1024.png'), w: 1024, h: 1024 },
  // site icons
  { src: logo('tactora-app-icon.svg'), out: pub('icon-512.png'), w: 512, h: 512 },
  { src: logo('tactora-app-icon.svg'), out: pub('icon-192.png'), w: 192, h: 192 },
  { src: logo('tactora-app-icon-maskable.svg'), out: pub('icon-maskable-512.png'), w: 512, h: 512 },
  { src: logo('tactora-app-icon-square.svg'), out: pub('apple-touch-icon.png'), w: 180, h: 180 },
  { src: logo('tactora-app-icon.svg'), out: pub('favicon-32.png'), w: 32, h: 32 },
  { src: logo('tactora-app-icon.svg'), out: pub('favicon-64.png'), w: 64, h: 64 },
  // the mark on transparent, for places that still want a PNG (share cards, the old file names)
  { src: logo('tactora-symbol-square.svg'), out: pub('tactora-mark.png'), w: 512, h: 512 },
  { src: logo('tactora-symbol.svg'), out: pub('tactora-mark-wide.png'), w: 820, h: 0 },
  // X
  { src: join(XDIR, 'tactora-x-avatar.svg'), out: png('tactora-x-avatar.png'), w: 1000, h: 1000 },
  { src: join(XDIR, 'tactora-x-avatar-light.svg'), out: png('tactora-x-avatar-light.png'), w: 1000, h: 1000 },
  { src: join(XDIR, 'tactora-x-cover.svg'), out: png('tactora-x-cover.png'), w: 3000, h: 1000 },
]

// The brand-kit library (motion posters, images, avatars, partner banners) comes from src/brand/assets.json.
interface LibraryAsset { kind: string; file: string; w: number; h: number; text?: boolean }
const assetsPath = join(ROOT, 'src', 'brand', 'assets.json')
if (existsSync(assetsPath)) {
  for (const a of JSON.parse(readFileSync(assetsPath, 'utf8')) as LibraryAsset[]) {
    const base = join(ROOT, 'public', 'brand', a.file)
    targets.push(
      a.kind === 'motion'
        ? { src: base + '-poster.svg', out: base + '-poster.png', w: a.w, h: a.h }
        : { src: base + '.svg', out: base + '.png', w: a.w, h: a.h, fonts: !!a.text },
    )
  }
}

function viewBoxRatio(src: string): number {
  const m = /viewBox="([-\d.\s]+)"/.exec(readFileSync(src, 'utf8'))
  if (!m) throw new Error('no viewBox in ' + src)
  const [, , w, h] = m[1]!.trim().split(/\s+/).map(Number)
  return h! / w!
}

const filter = process.argv[2]
const chrome = findChrome()
const work = mkdtempSync(join(tmpdir(), 'tactora-png-'))
let count = 0
for (const t of targets) {
  if (filter && !t.out.includes(filter)) continue
  const h = t.h || Math.round(t.w * viewBoxRatio(t.src))
  const html = join(work, 'page.html')
  const svgUrl = 'file:///' + t.src.replace(/\\/g, '/')
  if (t.fonts) {
    // Text needs the page's fonts, which an <img> cannot load, so the svg goes inline.
    const inline = readFileSync(t.src, 'utf8').replace(/^<svg /, `<svg style="display:block;width:${t.w}px;height:${h}px" `)
    writeFileSync(html, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@500;600&display=block"><style>html,body{margin:0;background:transparent}</style>${inline}`)
  } else {
    writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}img{display:block;width:${t.w}px;height:${h}px}</style><img src="${svgUrl}">`)
  }
  const shot = join(work, 'shot.png')
  const res = spawnSync(
    chrome,
    ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--default-background-color=00000000', ...(t.fonts ? ['--virtual-time-budget=9000'] : []), `--window-size=${t.w},${h}`, `--screenshot=${shot}`, 'file:///' + html.replace(/\\/g, '/')],
    { encoding: 'utf8', timeout: 60_000 },
  )
  if (!existsSync(shot)) throw new Error(`render failed for ${t.out}: ${res.stderr || res.stdout}`)
  copyFileSync(shot, t.out)
  rmSync(shot)
  count++
}
rmSync(work, { recursive: true, force: true })
console.log(`exported ${count} png files`)
