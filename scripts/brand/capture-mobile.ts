/**
 * Takes real phone-sized screenshots of the running app for the Brand kit's "Mobile" section.
 *
 *   1. bun run server            (the API, so quotes and markets are live, not "offline")
 *   2. bunx vite --port 5173     (or any URL, see BASE)
 *   3. bun scripts/brand/capture-mobile.ts
 *
 * Output: public/brand/mobile/screens/<theme>-<name>.png (390x844 at 2x). No wallet is connected, nothing is faked: what you see
 * is the app on Arc Testnet as a visitor sees it, with live prices. Needs Chrome, Edge or Chromium (set CHROME_PATH if needed).
 * It drives the browser over the DevTools protocol with no packages.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'public', 'brand', 'mobile', 'screens')
const BASE = process.env.CAPTURE_BASE ?? 'http://localhost:5173'
const PORT = 9333
const W = 390
const H = 844
const DPR = 2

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Step = { click?: string; wait?: number }
const SCREENS: { name: string; hash: string; steps?: Step[] }[] = [
  { name: 'home', hash: '#/home', steps: [{ wait: 3500 }] },
  { name: 'markets', hash: '#/markets', steps: [{ wait: 6000 }] },
  { name: 'trade', hash: '#/trade', steps: [{ wait: 3500 }, { click: 'Limit', wait: 800 }] },
  { name: 'agent', hash: '#/agent', steps: [{ wait: 2500 }] },
  { name: 'more', hash: '#/markets', steps: [{ wait: 5000 }, { click: 'More', wait: 900 }] },
]

async function main() {
  mkdirSync(OUT, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'tactora-capture-'))
  const chrome = spawn(findChrome(), [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-gpu', 'about:blank'], { stdio: 'ignore' })
  try {
    let wsUrl = ''
    for (let i = 0; i < 40 && !wsUrl; i++) {
      await sleep(250)
      try {
        const list = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
        wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? ''
      } catch {}
    }
    if (!wsUrl) throw new Error('Chrome did not start')
    const ws = new WebSocket(wsUrl)
    await new Promise((res, rej) => {
      ws.onopen = res
      ws.onerror = rej
    })
    // The few fields of a DevTools reply this script reads.
    type Reply = { id?: number; error?: { message: string }; result?: { data?: string; result?: { value?: unknown } } }
    let id = 0
    const pending = new Map<number, (v: Reply) => void>()
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data)) as Reply
      if (msg.id && pending.has(msg.id)) pending.get(msg.id)!(msg)
    }
    const send = (method: string, params: object = {}) =>
      new Promise<NonNullable<Reply['result']>>((resolve, reject) => {
        const n = ++id
        pending.set(n, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result ?? {})))
        ws.send(JSON.stringify({ id: n, method, params }))
      })
    const evaluate = async (expr: string) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.value

    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: true })
    await send('Emulation.setTouchEmulationEnabled', { enabled: true })
    // Final states only: no entrance animations or marquee mid-slide in a screenshot.
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })

    for (const theme of ['light', 'dark'] as const) {
      for (const s of SCREENS) {
        await send('Page.navigate', { url: `${BASE}/#/home` })
        await sleep(1200)
        // Fixed starting state: this theme, Arc Testnet, nothing dismissed. The real Settings key, so the app reads it like a user's choice.
        await evaluate(`localStorage.clear(); localStorage.setItem('lumarc-settings-v2', JSON.stringify({ themePref: '${theme}', networkKey: 'arc-testnet', motion: 'reduced' })); sessionStorage.clear(); true`)
        // A full load of the target address. (A hash change followed by a reload can race and reload the old address.)
        await send('Page.navigate', { url: 'about:blank' })
        await sleep(300)
        await send('Page.navigate', { url: `${BASE}/${s.hash}` })
        await sleep(2000)
        const at = await evaluate('location.hash')
        if (at !== s.hash) throw new Error(`${s.name}: expected ${s.hash}, the page is at ${at}`)
        for (const step of s.steps ?? []) {
          if (step.click) {
            const ok = await evaluate(
              `(() => { const el = [...document.querySelectorAll('button,[role=tab]')].find((b) => (b.getAttribute('aria-label') || b.textContent || '').trim() === ${JSON.stringify(step.click)}); if (!el) return false; el.click(); return true })()`,
            )
            if (!ok) console.warn(`  ${s.name}: no "${step.click}" control`)
          }
          await sleep(step.wait ?? 500)
        }
        // The Agent's conversation opens at its newest end; show it from the top, where the starter cards are.
        await evaluate("window.scrollTo(0, 0); document.querySelector('[role=log]')?.scrollTo(0, 0); true")
        const shot = await send('Page.captureScreenshot', { format: 'png' })
        const file = join(OUT, `${theme}-${s.name}.png`)
        if (!shot.data) throw new Error('Chrome returned no image')
        writeFileSync(file, Buffer.from(shot.data, 'base64'))
        console.log(`  ${theme}-${s.name}.png`)
      }
    }
    ws.close()
  } finally {
    chrome.kill()
    await sleep(500)
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {}
  }
}

await main()
