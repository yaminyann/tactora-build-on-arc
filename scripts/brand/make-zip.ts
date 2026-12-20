/**
 * Packs the brand kit into public/brand/tactora-brand-kit.zip (the "Download brand assets" button).
 *
 *   bun scripts/brand/make-zip.ts      (after build-logo, build-assets and export-png)
 *
 * No packages: a small zip writer on node:zlib (deflate, UTF-8 names, fixed timestamp so the file only changes when its content does).
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { BRAND_COLORS, INDIGO_SCALE, hexToRgb } from '../../src/brand/palette.ts'

const ROOT = join(import.meta.dir, '..', '..')
const B = join(ROOT, 'public', 'brand')

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const files: { name: string; data: Buffer }[] = []
const add = (name: string, data: Buffer | string) => files.push({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8') })
const list = (dir: string, re: RegExp) => readdirSync(dir).filter((f) => re.test(f)).sort()
const addDir = (zipDir: string, dir: string, re: RegExp) => {
  for (const f of list(dir, re)) add(`${zipDir}/${f}`, readFileSync(join(dir, f)))
}

addDir('logo', join(B, 'logo'), /\.svg$/)
addDir('logo/png', join(B, 'png'), /^tactora-(logo|symbol|wordmark|app-icon)[\w-]*\.png$/)
addDir('x', join(B, 'x'), /\.svg$/)
addDir('x', join(B, 'png'), /^tactora-x-.*\.png$/)
addDir('motion', join(B, 'motion'), /\.svg$/)
addDir('motion/posters', join(B, 'motion'), /-poster\.png$/)
addDir('video', join(B, 'video'), /\.(webm|mp4|webp)$/)
addDir('images', join(B, 'images'), /\.(svg|png)$/)
addDir('avatars', join(B, 'avatars'), /\.(svg|png)$/)
addDir('partners', join(B, 'partners'), /\.(svg|png)$/)
addDir('mobile', join(B, 'mobile'), /\.png$/)
addDir('mobile/screens', join(B, 'mobile', 'screens'), /\.png$/)
addDir('desktop', join(B, 'desktop'), /\.png$/)
addDir('desktop/screens', join(B, 'desktop', 'screens'), /\.png$/)

add(
  'colors.json',
  JSON.stringify(
    {
      brand: BRAND_COLORS.map((c) => ({ name: c.name, hex: c.hex, rgb: hexToRgb(c.hex), tailwind: c.token })),
      indigoScale: INDIGO_SCALE,
      fonts: { sans: 'Geist', mono: 'Geist Mono', source: 'https://fonts.google.com/specimen/Geist' },
    },
    null,
    2,
  ) + '\n',
)
add(
  'README.txt',
  [
    'Tactora brand kit',
    '',
    'logo/        the symbol, the wordmark and the lockups as SVG (colour, black, white, one brand colour); logo/png has the same as PNG',
    'x/           the X (Twitter) profile picture (1000 x 1000) and cover (3000 x 1000, shown at 1500 x 500)',
    'motion/      animated SVG clips (a reveal, a shine and two 5 second intros) and a still of each (posters/). Drop them into an <img> tag',
    'video/       four silent looping films (a hero loop, a lockup reveal, light blades, an indigo mark) as WebM and MP4, with a still poster of each',
    'images/      still brand images (hero dark and light, share card)',
    'avatars/     six square avatars',
    'partners/    partner banner templates (Arc and Circle are plain text; use their official marks only with their approval)',
    'mobile/      two showcase images (light, dark) and, in screens/, real phone screenshots of the app on Arc Testnet (390 x 844 at 2x)',
    'desktop/     two showcase images (light, dark) and, in screens/, real desktop screenshots of the app (1440 x 900 at 1.5x; Trade is on Arc Mainnet, the rest on Arc Testnet)',
    'colors.json  the palette',
    '',
    'Fonts: Geist and Geist Mono (SIL Open Font License) from Google Fonts. The wordmark is drawn as shapes and needs no font.',
    'Rules and the live version: https://tactora.xyz/brand-kit',
    '',
  ].join('\n'),
)

// ---- zip writer
const DATE = ((2026 - 1980) << 9) | (12 << 5) | 20
const parts: Buffer[] = []
const central: Buffer[] = []
let offset = 0
for (const f of files) {
  const name = Buffer.from(f.name, 'utf8')
  const packed = deflateRawSync(f.data, { level: 9 })
  const useDeflate = packed.length < f.data.length
  const body = useDeflate ? packed : f.data
  const crc = crc32(f.data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x0800, 6)
  local.writeUInt16LE(useDeflate ? 8 : 0, 8)
  local.writeUInt16LE(0, 10)
  local.writeUInt16LE(DATE, 12)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(f.data.length, 22)
  local.writeUInt16LE(name.length, 26)
  local.writeUInt16LE(0, 28)
  parts.push(local, name, body)
  const cd = Buffer.alloc(46)
  cd.writeUInt32LE(0x02014b50, 0)
  cd.writeUInt16LE(20, 4)
  cd.writeUInt16LE(20, 6)
  cd.writeUInt16LE(0x0800, 8)
  cd.writeUInt16LE(useDeflate ? 8 : 0, 10)
  cd.writeUInt16LE(0, 12)
  cd.writeUInt16LE(DATE, 14)
  cd.writeUInt32LE(crc, 16)
  cd.writeUInt32LE(body.length, 20)
  cd.writeUInt32LE(f.data.length, 24)
  cd.writeUInt16LE(name.length, 28)
  cd.writeUInt32LE(offset, 42)
  central.push(cd, name)
  offset += local.length + name.length + body.length
}
const cdBuf = Buffer.concat(central)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(files.length, 8)
end.writeUInt16LE(files.length, 10)
end.writeUInt32LE(cdBuf.length, 12)
end.writeUInt32LE(offset, 16)
const zip = Buffer.concat([...parts, cdBuf, end])
writeFileSync(join(B, 'tactora-brand-kit.zip'), zip)
console.log(`${files.length} files, ${(zip.length / 1024 / 1024).toFixed(2)} MB`)
