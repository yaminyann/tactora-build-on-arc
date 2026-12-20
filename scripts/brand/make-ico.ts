/**
 * Writes public/favicon.ico (16, 32 and 48 px, PNG inside) from the app icon.
 *
 *   bun scripts/brand/make-ico.ts      (after build-logo)
 *
 * Needs Chrome or Edge, like export-png.ts. No packages.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { findChrome } from './cdp'

const ROOT = join(import.meta.dir, '..', '..')
const SRC = join(ROOT, 'public', 'brand', 'logo', 'tactora-app-icon.svg')
const SIZES = [16, 32, 48]

const chrome = findChrome()
const work = mkdtempSync(join(tmpdir(), 'tactora-ico-'))
const pngs: Buffer[] = []
for (const size of SIZES) {
  const html = join(work, 'page.html')
  const shot = join(work, `shot-${size}.png`)
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="file:///${SRC.replace(/\\/g, '/')}">`)
  spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--default-background-color=00000000', `--window-size=${size},${size}`, `--screenshot=${shot}`, 'file:///' + html.replace(/\\/g, '/')], { encoding: 'utf8', timeout: 60_000 })
  if (!existsSync(shot)) throw new Error(`render failed for ${size}px`)
  pngs.push(readFileSync(shot))
}
rmSync(work, { recursive: true, force: true })

// ICONDIR (6 bytes) + one ICONDIRENTRY (16 bytes) per image, then the PNG data.
const head = Buffer.alloc(6)
head.writeUInt16LE(1, 2) // type: icon
head.writeUInt16LE(SIZES.length, 4)
let offset = 6 + 16 * SIZES.length
const entries = SIZES.map((size, i) => {
  const e = Buffer.alloc(16)
  e[0] = size
  e[1] = size
  e.writeUInt16LE(1, 4) // planes
  e.writeUInt16LE(32, 6) // bits per pixel
  e.writeUInt32LE(pngs[i].length, 8)
  e.writeUInt32LE(offset, 12)
  offset += pngs[i].length
  return e
})
const out = join(ROOT, 'public', 'favicon.ico')
writeFileSync(out, Buffer.concat([head, ...entries, ...pngs]))
console.log(`wrote public/favicon.ico (${SIZES.join(', ')} px, ${offset} bytes)`)
