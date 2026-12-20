/**
 * Builds the Brand kit's mobile showcase images from the screenshots that capture-mobile.ts took.
 *
 *   bun scripts/brand/build-mobile.ts      (after capture-mobile.ts)
 *
 * Output: public/brand/mobile/tactora-mobile-showcase-{light,dark}.png (2400x1350, three phones on the brand field).
 * The phones carry the real screenshots in a plain frame: no notch, because the app draws its own header at the very top.
 * Rendered by headless Chrome or Edge; the headline uses Geist from Google Fonts, so this needs a network.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = join(import.meta.dir, '..', '..')
const MOBILE = join(ROOT, 'public', 'brand', 'mobile')
const SCREENS = join(MOBILE, 'screens')
const LOGO = join(ROOT, 'public', 'brand', 'logo')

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
  ]
  for (const c of candidates) if (c && existsSync(c)) return c
  throw new Error('No Chrome or Edge found. Set CHROME_PATH.')
}

const fileUrl = (p: string) => 'file:///' + p.replace(/\\/g, '/')

const W = 2400
const H = 1350
const SHOW = [
  { name: 'markets', x: 880, y: 300 },
  { name: 'trade', x: 1310, y: 150 },
  { name: 'agent', x: 1740, y: 300 },
]

function page(theme: 'light' | 'dark'): string {
  const dark = theme === 'dark'
  const bg = dark
    ? 'radial-gradient(1300px 900px at 85% -10%, rgba(81,49,250,0.55), transparent 70%), radial-gradient(900px 700px at 0% 110%, rgba(160,79,250,0.28), transparent 70%), #0D0828'
    : 'radial-gradient(1300px 900px at 85% -10%, rgba(160,79,250,0.30), transparent 70%), radial-gradient(900px 700px at 0% 110%, rgba(127,160,250,0.30), transparent 70%), #EEF0FB'
  const ink = dark ? '#FFFFFF' : '#18171A'
  const mute = dark ? 'rgba(255,255,255,0.68)' : 'rgba(24,23,26,0.66)'
  const logo = fileUrl(join(LOGO, dark ? 'tactora-logo-dark.svg' : 'tactora-logo.svg'))
  const phones = SHOW.map(
    (p) => `<div class="phone" style="left:${p.x}px;top:${p.y}px"><img src="${fileUrl(join(SCREENS, `${theme}-${p.name}.png`))}" alt=""></div>`,
  ).join('')
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&display=swap">
<style>
  html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#0D0828}
  .stage{position:relative;width:${W}px;height:${H}px;background:${bg};font-family:'Geist',system-ui,sans-serif;color:${ink}}
  .logo{position:absolute;left:150px;top:150px;height:76px}
  h1{position:absolute;left:150px;top:420px;width:760px;margin:0;font-size:104px;line-height:1.02;font-weight:600;letter-spacing:-0.025em}
  p{position:absolute;left:150px;top:760px;width:640px;margin:0;font-size:36px;line-height:1.4;font-weight:400;color:${mute}}
  .note{position:absolute;left:150px;bottom:130px;width:640px;font-size:26px;line-height:1.4;color:${mute}}
  .phone{position:absolute;width:420px;height:909px;padding:10px;border-radius:68px;background:#18171A;box-shadow:0 0 0 2px rgba(255,255,255,${dark ? '0.14' : '0.5'}),0 60px 100px -30px rgba(13,8,40,${dark ? '0.9' : '0.45'})}
  .phone img{display:block;width:420px;height:909px;border-radius:58px;object-fit:cover}
</style></head><body><div class="stage">
  <img class="logo" src="${logo}" alt="">
  <h1>Trade on Arc from your phone.</h1>
  <p>Markets, the terminal and the Agent in one app shell, with the page you are on shown by name.</p>
  <div class="note">Screens from the live app on Arc Testnet, no wallet connected. Prices were live when the screens were taken.</div>
  ${phones}
</div></body></html>`
}

function main() {
  for (const t of ['light', 'dark'] as const) {
    for (const p of SHOW) if (!existsSync(join(SCREENS, `${t}-${p.name}.png`))) throw new Error(`Missing screenshot ${t}-${p.name}.png: run capture-mobile.ts first.`)
  }
  mkdirSync(MOBILE, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'tactora-mobile-'))
  const chrome = findChrome()
  try {
    for (const t of ['light', 'dark'] as const) {
      const html = join(tmp, `${t}.html`)
      writeFileSync(html, page(t))
      const out = join(MOBILE, `tactora-mobile-showcase-${t}.png`)
      const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--allow-file-access-from-files', '--virtual-time-budget=9000', `--window-size=${W},${H}`, `--screenshot=${out}`, fileUrl(html)], { stdio: 'ignore' })
      if (r.status !== 0 || !existsSync(out)) throw new Error(`Chrome failed for ${t}`)
      console.log(`  tactora-mobile-showcase-${t}.png`)
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

main()
