/**
 * A small MP4 writer for one H.264 video track, no packages. The index (moov) comes before the picture data (mdat), so the file
 * starts playing before it has finished loading. Frames must come out of the encoder in display order (no B-frames), which
 * the build script checks.
 */
export interface Sample {
  data: Uint8Array
  key: boolean
}

const u32 = (n: number): Uint8Array => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
const u16 = (n: number): Uint8Array => new Uint8Array([(n >>> 8) & 255, n & 255])
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
const ascii = (s: string) => new TextEncoder().encode(s)
const box = (type: string, ...parts: Uint8Array[]) => {
  const body = cat(...parts)
  return cat(u32(8 + body.length), ascii(type), body)
}
const full = (type: string, version: number, flags: number, ...parts: Uint8Array[]) => box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts)
const MATRIX = cat(...[0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32))
const zeros = (n: number) => new Uint8Array(n)

export function muxMp4(opts: { width: number; height: number; fps: number; avcC: Uint8Array; samples: Sample[] }): Uint8Array {
  const { width, height, fps, avcC, samples } = opts
  const TS = fps * 1000 // timescale: one frame lasts 1000 ticks
  const count = samples.length
  const durMs = Math.round((count * 1000 * 1000) / TS)
  const sync = samples.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean)

  const avc1 = box(
    'avc1',
    zeros(6),
    u16(1),
    zeros(16),
    u16(width),
    u16(height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    zeros(32),
    u16(0x18),
    u16(0xffff),
    box('avcC', avcC),
  )
  const mdatBytes = cat(...samples.map((s) => s.data))

  const moov = (offset: number) =>
    box(
      'moov',
      full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(durMs), u32(0x00010000), u16(0x0100), u16(0), u32(0), u32(0), MATRIX, zeros(24), u32(2)),
      box(
        'trak',
        full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(durMs), u32(0), u32(0), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16)),
        box(
          'mdia',
          full('mdhd', 0, 0, u32(0), u32(0), u32(TS), u32(count * 1000), u16(0x55c4), u16(0)),
          full('hdlr', 0, 0, u32(0), ascii('vide'), u32(0), u32(0), u32(0), ascii('VideoHandler\0')),
          box(
            'minf',
            full('vmhd', 0, 1, zeros(8)),
            box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
            box(
              'stbl',
              full('stsd', 0, 0, u32(1), avc1),
              full('stts', 0, 0, u32(1), u32(count), u32(1000)),
              full('stss', 0, 0, u32(sync.length), ...sync.map(u32)),
              full('stsc', 0, 0, u32(1), u32(1), u32(count), u32(1)),
              full('stsz', 0, 0, u32(0), u32(count), ...samples.map((s) => u32(s.data.length))),
              full('stco', 0, 0, u32(1), u32(offset)),
            ),
          ),
        ),
      ),
    )

  const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'))
  const dataStart = ftyp.length + moov(0).length + 8
  return cat(ftyp, moov(dataStart), u32(8 + mdatBytes.length), ascii('mdat'), mdatBytes)
}
