/**
 * Builds the Brand kit's desktop showcase images from the screenshots that capture-desktop.ts took.
 *
 *   bun scripts/brand/build-desktop.ts      (after capture-desktop.ts)
 *
 * Output: public/brand/desktop/tactora-desktop-showcase-{light,dark}.png (2400x1350, two browser windows on the brand field).
 * The windows carry the real screenshots under a plain address bar: no traffic-light dots or other decoration.
 * Rendered by headless Chrome or Edge; the headline uses Geist from Google Fonts, so this needs a network.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { findChrome } from './cdp'

const ROOT = join(import.meta.dir, '..', '..')
const DESKTOP = join(ROOT, 'public', 'brand', 'desktop')
const SCREENS = join(DESKTOP, 'screens')
const LOGO = join(ROOT, 'public', 'brand', 'logo')

const fileUrl = (p: string) => 'file:///' + p.replace(/\\/g, '/')

const W = 2400
const H = 1350
const BAR = 54
// The back window first, so the front one paints over it.
const SHOW = [
  { name: 'markets', path: 'tactora.xyz/#/markets', x: 1090, y: 100, w: 1180 },
  { name: 'trade', path: 'tactora.xyz/#/trade', x: 890, y: 400, w: 1280 },
]

function page(theme: 'light' | 'dark'): string {
  const dark = theme === 'dark'
  const bg = dark
    ? 'radial-gradient(1300px 900px at 85% -10%, rgba(81,49,250,0.55), transparent 70%), radial-gradient(900px 700px at 0% 110%, rgba(160,79,250,0.28), transparent 70%), #0D0828'
    : 'radial-gradient(1300px 900px at 85% -10%, rgba(160,79,250,0.30), transparent 70%), radial-gradient(900px 700px at 0% 110%, rgba(127,160,250,0.30), transparent 70%), #EEF0FB'
  const ink = dark ? '#FFFFFF' : '#18171A'
  const mute = dark ? 'rgba(255,255,255,0.68)' : 'rgba(24,23,26,0.66)'
  const logo = fileUrl(join(LOGO, dark ? 'tactora-logo-dark.svg' : 'tactora-logo.svg'))
  const wins = SHOW.map((s) => {
    const h = Math.round((s.w * 900) / 1440)
    return `<div class="win" style="left:${s.x}px;top:${s.y}px;width:${s.w}px;height:${h + BAR}px">
      <div class="bar"><div class="addr">${s.path}</div></div>
      <img src="${fileUrl(join(SCREENS, `${theme}-${s.name}.png`))}" alt="" style="width:${s.w}px;height:${h}px">
    </div>`
  }).join('')
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&display=swap">
<style>
  html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#0D0828}
  .stage{position:relative;width:${W}px;height:${H}px;background:${bg};font-family:'Geist',system-ui,sans-serif;color:${ink}}
  .logo{position:absolute;left:150px;top:150px;height:76px}
  h1{position:absolute;left:150px;top:420px;width:700px;margin:0;font-size:100px;line-height:1.02;font-weight:600;letter-spacing:-0.025em}
  p{position:absolute;left:150px;top:760px;width:600px;margin:0;font-size:36px;line-height:1.4;font-weight:400;color:${mute}}
  .note{position:absolute;left:150px;bottom:130px;width:620px;font-size:26px;line-height:1.4;color:${mute}}
  .win{position:absolute;border-radius:30px;overflow:hidden;background:${dark ? '#14112B' : '#FFFFFF'};box-shadow:0 0 0 2px rgba(255,255,255,${dark ? '0.14' : '0.55'}),0 70px 120px -30px rgba(13,8,40,${dark ? '0.9' : '0.45'})}
  .bar{height:${BAR}px;display:flex;align-items:center;justify-content:center;background:${dark ? '#1D1940' : '#F3F4FC'}}
  .addr{padding:6px 30px;border-radius:999px;font-size:22px;color:${mute};background:${dark ? 'rgba(255,255,255,0.08)' : 'rgba(24,23,26,0.06)'}}
  .win img{display:block}
</style></head><body><div class="stage">
  <img class="logo" src="${logo}" alt="">
  <h1>Trade on Arc from your desktop.</h1>
  <p>Markets, the terminal and the Agent on one wide screen, with a live price tape along the bottom.</p>
  <div class="note">Screens from the running app, no wallet connected. Markets is on Arc Testnet, Trade on Arc Mainnet. Prices were live when the screens were taken.</div>
  ${wins}
</div></body></html>`
}

function main() {
  for (const t of ['light', 'dark'] as const) {
    for (const s of SHOW) if (!existsSync(join(SCREENS, `${t}-${s.name}.png`))) throw new Error(`Missing screenshot ${t}-${s.name}.png: run capture-desktop.ts first.`)
  }
  mkdirSync(DESKTOP, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'tactora-desktop-'))
  const chrome = findChrome()
  try {
    for (const t of ['light', 'dark'] as const) {
      const html = join(tmp, `${t}.html`)
      writeFileSync(html, page(t))
      const out = join(DESKTOP, `tactora-desktop-showcase-${t}.png`)
      const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--allow-file-access-from-files', '--virtual-time-budget=9000', `--window-size=${W},${H}`, `--screenshot=${out}`, fileUrl(html)], { stdio: 'ignore' })
      if (r.status !== 0 || !existsSync(out)) throw new Error(`Chrome failed for ${t}`)
      console.log(`  tactora-desktop-showcase-${t}.png`)
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

main()
