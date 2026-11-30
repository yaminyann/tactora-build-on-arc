/**
 * Renders the post images (1600 x 900) from posts.ts and post.html with headless Chrome.
 *   ~/.bun/bin/bun run scripts/social/render-posts.ts            # all posts
 *   ~/.bun/bin/bun run scripts/social/render-posts.ts 1 7 12     # only these days
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './chrome'
import { POSTS } from './posts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const OUT = path.join(ROOT, 'brand', 'social', 'posts')
fs.mkdirSync(OUT, { recursive: true })
const only = new Set(process.argv.slice(2).map(Number))
const MIME: Record<string, string> = { '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }

/** Static server for the repository root, so post.html can load the screenshots and the logo. */
const server = http.createServer((req, res) => {
  const p = decodeURIComponent((req.url ?? '/').split('?')[0])
  const f = path.join(ROOT, p)
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.statusCode = 404
    res.end('not found')
    return
  }
  res.setHeader('content-type', MIME[path.extname(f)] ?? 'application/octet-stream')
  res.setHeader('cache-control', 'no-store')
  fs.createReadStream(f).pipe(res)
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

const c = await launch({ width: 1600, height: 900, dsf: 1, extra: ['--disable-gpu'] })
await c.goto(`${base}/scripts/social/post.html`)
for (let i = 0; i < 100; i++) {
  if ((await c.eval('window.READY === true').catch(() => false)) === true) break
  await new Promise((r) => setTimeout(r, 200))
}

const shotDir = path.join(ROOT, 'brand', 'social', 'shots')
let made = 0
for (const p of POSTS) {
  if (only.size && !only.has(p.day)) continue
  const needs = [p.img, ...(p.phones ?? [])].filter((n): n is string => Boolean(n))
  const missing = needs.filter((n) => !fs.existsSync(path.join(shotDir, n + '.png')))
  if (missing.length) {
    console.log(`SKIP day ${p.day}${p.slot}: missing shots ${missing.join(', ')}`)
    continue
  }
  await c.eval(`window.draw(${JSON.stringify(p)})`)
  const file = path.join(OUT, `day-${String(p.day).padStart(2, '0')}-${p.slot}.png`)
  await c.shot(file, { type: 'png' })
  made++
}
await c.close()
server.close()
console.log(`rendered ${made} images into brand/social/posts`)
