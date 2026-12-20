/**
 * A small WebM (Matroska) writer for one video track, no packages. The file has a SeekHead, a Cues index and one Cluster per
 * key frame, so a browser can seek in it and read its length (a recording from MediaRecorder has neither).
 */
export interface Chunk {
  /** Presentation time in microseconds. */
  ts: number
  key: boolean
  data: Uint8Array
}

const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

const idBytes = (id: number): Uint8Array => {
  const b: number[] = []
  for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v % 256)
  return new Uint8Array(b)
}

/** An EBML size: the shortest vint that holds `n`. */
const size = (n: number): Uint8Array => {
  for (let len = 1; len <= 8; len++) {
    if (n < 2 ** (7 * len) - 1) {
      const b = new Uint8Array(len)
      let v = n
      for (let i = len - 1; i >= 0; i--) {
        b[i] = v % 256
        v = Math.floor(v / 256)
      }
      b[0] |= 1 << (8 - len)
      return b
    }
  }
  throw new Error('element too large')
}

const el = (id: number, payload: Uint8Array): Uint8Array => cat(idBytes(id), size(payload.length), payload)
const uint = (id: number, v: number, width = 0): Uint8Array => {
  let len = width
  if (!len) {
    len = 1
    while (v >= 2 ** (8 * len)) len++
  }
  const b = new Uint8Array(len)
  let x = v
  for (let i = len - 1; i >= 0; i--) {
    b[i] = x % 256
    x = Math.floor(x / 256)
  }
  return el(id, b)
}
const float64 = (id: number, v: number): Uint8Array => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setFloat64(0, v)
  return el(id, b)
}
const text = (id: number, s: string): Uint8Array => el(id, new TextEncoder().encode(s))

export function muxWebm(opts: { width: number; height: number; codecId: string; chunks: Chunk[]; frameUs: number }): Uint8Array {
  const { width, height, codecId, frameUs } = opts
  const chunks = [...opts.chunks].sort((a, b) => a.ts - b.ts)
  const durationMs = (chunks[chunks.length - 1].ts + frameUs) / 1000

  const header = el(
    0x1a45dfa3,
    cat(uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), text(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2)),
  )

  const info = el(0x1549a966, cat(uint(0x2ad7b1, 1_000_000), float64(0x4489, durationMs), text(0x4d80, 'tactora brand video'), text(0x5741, 'tactora brand video')))
  const tracks = el(
    0x1654ae6b,
    el(0xae, cat(uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), uint(0x9c, 0), text(0x86, codecId), uint(0x23e383, Math.round(frameUs * 1000)), el(0xe0, cat(uint(0xb0, width), uint(0xba, height))))),
  )

  // One cluster per key frame. Block times are relative to the cluster, in milliseconds.
  const clusters: { startMs: number; bytes: Uint8Array }[] = []
  let current: Chunk[] = []
  const flush = () => {
    if (!current.length) return
    const startMs = Math.round(current[0].ts / 1000)
    const blocks = current.map((c) => {
      const rel = Math.round(c.ts / 1000) - startMs
      const head = new Uint8Array(4)
      head[0] = 0x81 // track 1
      head[1] = (rel >> 8) & 255
      head[2] = rel & 255
      head[3] = c.key ? 0x80 : 0
      return el(0xa3, cat(head, c.data))
    })
    clusters.push({ startMs, bytes: el(0x1f43b675, cat(uint(0xe7, startMs), ...blocks)) })
    current = []
  }
  for (const c of chunks) {
    if (c.key) flush()
    current.push(c)
  }
  flush()

  // SeekHead and Cues carry positions, written at a fixed width so their own size does not depend on the numbers.
  const seekEntry = (id: number, pos: number) => el(0x4dbb, cat(el(0x53ab, idBytes(id)), uint(0x53ac, pos, 4)))
  const seekHead = (infoPos: number, tracksPos: number, cuesPos: number) => el(0x114d9b74, cat(seekEntry(0x1549a966, infoPos), seekEntry(0x1654ae6b, tracksPos), seekEntry(0x1c53bb6b, cuesPos)))
  const cues = (firstClusterPos: number) => {
    let pos = firstClusterPos
    const points = clusters.map((c) => {
      const p = el(0xbb, cat(uint(0xb3, c.startMs, 4), el(0xb7, cat(uint(0xf7, 1), uint(0xf1, pos, 4)))))
      pos += c.bytes.length
      return p
    })
    return el(0x1c53bb6b, cat(...points))
  }

  const headLen = seekHead(0, 0, 0).length
  const cuesLen = cues(0).length
  const infoPos = headLen
  const tracksPos = infoPos + info.length
  const cuesPos = tracksPos + tracks.length
  const firstCluster = cuesPos + cuesLen
  const segmentBody = cat(seekHead(infoPos, tracksPos, cuesPos), info, tracks, cues(firstCluster), ...clusters.map((c) => c.bytes))
  return cat(header, idBytes(0x18538067), size(segmentBody.length), segmentBody)
}
