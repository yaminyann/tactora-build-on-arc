/**
 * A minimal Chrome DevTools Protocol driver for the social screenshot scripts: Node's built-in WebSocket and fetch,
 * no packages. Launches headless Chrome with a throwaway profile. Set CHROME_PATH if Chrome is not in the default place.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'

export interface CdpEvent {
  method?: string
  params?: { name?: string; payload?: string }
}

export interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>
  on: (fn: (m: CdpEvent) => void) => void
  goto: (url: string) => Promise<void>
  eval: (expr: string) => Promise<unknown>
  shot: (file: string, opts?: { type?: 'png' | 'jpeg'; quality?: number; clip?: Record<string, number> }) => Promise<void>
  close: () => Promise<void>
}

interface LaunchOptions {
  width?: number
  height?: number
  dsf?: number
  extra?: string[]
}

export async function launch(opts: LaunchOptions = {}): Promise<Cdp> {
  let lastErr: unknown
  for (let i = 0; i < 4; i++) {
    try {
      return await launchOnce(opts)
    } catch (e) {
      lastErr = e
      await new Promise((r) => setTimeout(r, 800))
    }
  }
  throw lastErr
}

async function launchOnce({ width = 1600, height = 900, dsf = 1, extra = [] }: LaunchOptions): Promise<Cdp> {
  const port = 9333 + Math.floor(Math.random() * 20000)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactora-social-'))
  const proc = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, `--window-size=${width},${height}`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `--force-device-scale-factor=${dsf}`, ...extra, 'about:blank'],
    { stdio: 'ignore' },
  )
  let list: { type: string; webSocketDebuggerUrl: string }[] | undefined
  for (let i = 0; i < 60; i++) {
    try {
      const r = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
      if (r.length) {
        list = r
        break
      }
    } catch {
      /* Chrome is still starting */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  if (!list) {
    proc.kill()
    throw new Error('Chrome did not open its debugging port')
  }
  const page = list.find((t) => t.type === 'page')
  if (!page) throw new Error('Chrome has no page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res()
    ws.onerror = () => rej(new Error('websocket error'))
  })
  let id = 0
  const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>()
  const listeners: ((m: CdpEvent) => void)[] = []
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data)) as { id?: number; result?: unknown; error?: unknown } & CdpEvent
    if (d.id && pending.has(d.id)) {
      const p = pending.get(d.id)!
      pending.delete(d.id)
      if (d.error) p.rej(new Error(JSON.stringify(d.error)))
      else p.res(d.result)
    } else {
      listeners.forEach((l) => l(d))
    }
  }
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((res, rej) => {
      const i = ++id
      pending.set(i, { res, rej })
      ws.send(JSON.stringify({ id: i, method, params }))
    })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile: false })
  return {
    send,
    on: (fn) => {
      listeners.push(fn)
    },
    async goto(url) {
      await send('Page.navigate', { url })
      await new Promise((r) => setTimeout(r, 400))
    },
    async eval(expr) {
      const r = (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })) as { exceptionDetails?: { exception?: { description?: string }; text?: string }; result: { value: unknown } }
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
    async shot(file, { type = 'png', quality = 90, clip } = {}) {
      const r = (await send('Page.captureScreenshot', { format: type, quality, clip, captureBeyondViewport: false })) as { data: string }
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'))
    },
    async close() {
      try {
        ws.close()
      } catch {
        /* already closed */
      }
      proc.kill()
      await new Promise((r) => setTimeout(r, 300))
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* Windows may still hold the folder */
      }
    },
  }
}
