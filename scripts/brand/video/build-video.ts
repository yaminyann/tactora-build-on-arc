/**
 * Builds the brand films (WebM and MP4, plus a poster for each) into public/brand/video/ and the list in src/brand/videos.json.
 *
 *   bun scripts/brand/video/build-video.ts
 *
 * No ffmpeg and no downloads: the pictures are drawn by page.ts (bundled with Bun, served on localhost) inside headless Chrome or
 * Edge, encoded there with Chrome's own WebCodecs (VP9 for WebM, H.264 for MP4) and written to files here by two small muxers.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openBrowser, sleep } from '../cdp'
import { muxMp4 } from './mux-mp4'
import { muxWebm } from './mux-webm'

const ROOT = join(import.meta.dir, '..', '..', '..')
const OUT = join(ROOT, 'public', 'brand', 'video')
mkdirSync(OUT, { recursive: true })
for (const f of readdirSync(OUT)) rmSync(join(OUT, f))

interface Encoded {
  codec: string
  description: string | null
  chunks: { ts: number; key: boolean; size: number }[]
  data: string
}
interface FilmInfo {
  id: string
  name: string
  note: string
  w: number
  h: number
  fps: number
  seconds: number
  surface: 'dark' | 'light'
}

const built = await Bun.build({ entrypoints: [join(import.meta.dir, 'page.ts')], target: 'browser' })
if (!built.success) throw new Error(built.logs.map(String).join('\n'))
const js = await built.outputs[0].text()

// Chrome treats 127.0.0.1 as a secure context, which WebCodecs needs.
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/page.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } })
    return new Response('<!doctype html><meta charset="utf-8"><title>films</title><script>window.addEventListener("error", (e) => { window.pageError = e.message + " " + e.filename + ":" + e.lineno })</script><script src="/page.js"></script>', { headers: { 'content-type': 'text/html' } })
  },
})

const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`

const b = await openBrowser(9345)
const manifest: unknown[] = []
try {
  await b.send('Page.enable')
  await b.send('Page.navigate', { url: `http://127.0.0.1:${server.port}/` })
  for (let i = 0; i < 40 && !(await b.evaluate('typeof window.films === "object"')); i++) await sleep(250)
  if (!(await b.evaluate('typeof window.films === "object"'))) throw new Error(`the film page did not start: ${String(await b.evaluate('window.pageError'))}`)
  const films = JSON.parse(String(await b.evaluate('JSON.stringify(window.films.films())'))) as FilmInfo[]

  for (const film of films) {
    const frameUs = 1e6 / film.fps
    const frames = Math.round(film.seconds * film.fps)
    const files: Record<string, number> = {}

    const vp9 = (await b.evaluate(`window.films.encode(${JSON.stringify(film.id)}, 'vp9')`)) as Encoded
    const vp9Data = bytes(vp9.data)
    let off = 0
    const webm = muxWebm({
      width: film.w,
      height: film.h,
      codecId: 'V_VP9',
      frameUs,
      chunks: vp9.chunks.map((c) => {
        const data = vp9Data.subarray(off, off + c.size)
        off += c.size
        return { ts: c.ts, key: c.key, data }
      }),
    })
    writeFileSync(join(OUT, `tactora-${film.id}.webm`), webm)
    files.webm = webm.length

    const avc = (await b.evaluate(`window.films.encode(${JSON.stringify(film.id)}, 'h264')`)) as Encoded
    if (!avc.description) throw new Error(`${film.id}: the H.264 encoder gave no avcC`)
    for (let i = 1; i < avc.chunks.length; i++) if (avc.chunks[i].ts <= avc.chunks[i - 1].ts) throw new Error(`${film.id}: H.264 frames are not in display order`)
    if (avc.chunks.length !== frames) throw new Error(`${film.id}: expected ${frames} H.264 frames, got ${avc.chunks.length}`)
    const avcData = bytes(avc.data)
    off = 0
    const mp4 = muxMp4({
      width: film.w,
      height: film.h,
      fps: film.fps,
      avcC: bytes(avc.description),
      samples: avc.chunks.map((c) => {
        const data = avcData.subarray(off, off + c.size)
        off += c.size
        return { data, key: c.key }
      }),
    })
    writeFileSync(join(OUT, `tactora-${film.id}.mp4`), mp4)
    files.mp4 = mp4.length

    const posterB64 = (await b.evaluate(`window.films.poster(${JSON.stringify(film.id)})`)) as string
    const poster = bytes(posterB64)
    writeFileSync(join(OUT, `tactora-${film.id}-poster.webp`), poster)
    files.poster = poster.length

    console.log(`${film.id}: ${film.w}x${film.h}, ${film.seconds} s, ${frames} frames, webm ${kb(files.webm)}, mp4 ${kb(files.mp4)}, poster ${kb(files.poster)}`)
    manifest.push({ ...film, file: `video/tactora-${film.id}`, bytes: files })
  }
} finally {
  await b.close()
  void server.stop(true)
}
writeFileSync(join(ROOT, 'src', 'brand', 'videos.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(`wrote ${manifest.length} films to public/brand/video and src/brand/videos.json`)
