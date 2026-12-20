/**
 * A very small Chrome DevTools Protocol driver for the brand screenshot scripts (no packages): starts headless Chrome or Edge on its
 * own profile, and gives back `send`, `evaluate` and `close`.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function findChrome(): string {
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

/** The few fields of a DevTools reply these scripts read. */
type Reply = { id?: number; error?: { message: string }; result?: { data?: string; result?: { value?: unknown } } }
export type CdpResult = NonNullable<Reply['result']>

export interface Browser {
  send: (method: string, params?: object) => Promise<CdpResult>
  /** Runs an expression in the page (awaiting a promise) and returns its value. */
  evaluate: (expression: string) => Promise<unknown>
  close: () => Promise<void>
}

export async function openBrowser(port = 9333): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'tactora-capture-'))
  const chrome = spawn(findChrome(), [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-gpu', 'about:blank'], { stdio: 'ignore' })
  const close = async () => {
    chrome.kill()
    await sleep(500)
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {}
  }
  try {
    let wsUrl = ''
    for (let i = 0; i < 40 && !wsUrl; i++) {
      await sleep(250)
      try {
        const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
        wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? ''
      } catch {}
    }
    if (!wsUrl) throw new Error('Chrome did not start')
    const ws = new WebSocket(wsUrl)
    await new Promise((res, rej) => {
      ws.onopen = res
      ws.onerror = rej
    })
    let id = 0
    const pending = new Map<number, (v: Reply) => void>()
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data)) as Reply
      if (msg.id && pending.has(msg.id)) pending.get(msg.id)!(msg)
    }
    const send = (method: string, params: object = {}) =>
      new Promise<CdpResult>((resolve, reject) => {
        const n = ++id
        pending.set(n, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result ?? {})))
        ws.send(JSON.stringify({ id: n, method, params }))
      })
    const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
    return {
      send,
      evaluate,
      close: async () => {
        ws.close()
        await close()
      },
    }
  } catch (e) {
    await close()
    throw e
  }
}

export interface Screen {
  name: string
  /** The address of the page, such as '/markets'. */
  path: string
  /** Arc Testnet by default. */
  network?: 'arc' | 'arc-testnet'
  steps?: { click?: string; wait?: number }[]
}

/**
 * Takes `screens` in light and dark at the given size and writes `<theme>-<name>.png` into `outDir`. Every screen is a full page load
 * with the real Settings key seeded (theme, network), no wallet, and reduced motion so nothing is caught mid-slide.
 */
export async function captureScreens(opts: { base: string; outDir: string; width: number; height: number; dpr: number; mobile: boolean; screens: Screen[]; write: (file: string, data: Buffer) => void }) {
  const b = await openBrowser()
  try {
    await b.send('Page.enable')
    await b.send('Emulation.setDeviceMetricsOverride', { width: opts.width, height: opts.height, deviceScaleFactor: opts.dpr, mobile: opts.mobile })
    if (opts.mobile) await b.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    for (const theme of ['light', 'dark'] as const) {
      for (const s of opts.screens) {
        await b.send('Page.navigate', { url: `${opts.base}/` })
        await sleep(1200)
        await b.evaluate(`localStorage.clear(); localStorage.setItem('lumarc-settings-v2', JSON.stringify({ themePref: '${theme}', networkKey: '${s.network ?? 'arc-testnet'}', motion: 'reduced' })); sessionStorage.clear(); true`)
        // A full load of the target address. (A hash change followed by a reload can race and reload the old address.)
        await b.send('Page.navigate', { url: 'about:blank' })
        await sleep(300)
        await b.send('Page.navigate', { url: `${opts.base}${s.path}` })
        await sleep(2000)
        const at = await b.evaluate('location.pathname')
        if (at !== s.path) throw new Error(`${s.name}: expected ${s.path}, the page is at ${String(at)}`)
        for (const step of s.steps ?? []) {
          if (step.click) {
            const ok = await b.evaluate(
              `(() => { const el = [...document.querySelectorAll('button,[role=tab]')].find((x) => (x.getAttribute('aria-label') || x.textContent || '').trim() === ${JSON.stringify(step.click)}); if (!el) return false; el.click(); return true })()`,
            )
            if (!ok) console.warn(`  ${s.name}: no "${step.click}" control`)
          }
          await sleep(step.wait ?? 500)
        }
        // The Agent's conversation opens at its newest end; show it from the top, where the starter cards are.
        await b.evaluate("window.scrollTo(0, 0); document.querySelector('[role=log]')?.scrollTo(0, 0); true")
        const shot = await b.send('Page.captureScreenshot', { format: 'png' })
        if (!shot.data) throw new Error('Chrome returned no image')
        opts.write(`${theme}-${s.name}.png`, Buffer.from(shot.data, 'base64'))
        console.log(`  ${theme}-${s.name}.png`)
      }
    }
  } finally {
    await b.close()
  }
}
