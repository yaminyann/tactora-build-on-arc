/**
 * Takes real phone-sized screenshots of the running app for the Brand kit's "Mobile" section.
 *
 *   1. bun run server            (the API, so quotes and markets are live, not "offline")
 *   2. bunx vite --port 5173     (or any URL, see CAPTURE_BASE)
 *   3. bun scripts/brand/capture-mobile.ts
 *
 * Output: public/brand/mobile/screens/<theme>-<name>.png (390x844 at 2x). No wallet is connected, nothing is faked: what you see
 * is the app on Arc Testnet as a visitor sees it, with live prices. Needs Chrome, Edge or Chromium (set CHROME_PATH if needed).
 * It drives the browser over the DevTools protocol with no packages (`cdp.ts`).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { captureScreens, type Screen } from './cdp'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'public', 'brand', 'mobile', 'screens')
const BASE = process.env.CAPTURE_BASE ?? 'http://localhost:5173'

const SCREENS: Screen[] = [
  { name: 'home', hash: '#/home', steps: [{ wait: 3500 }] },
  { name: 'markets', hash: '#/markets', steps: [{ wait: 6000 }] },
  { name: 'trade', hash: '#/trade', steps: [{ wait: 3500 }, { click: 'Limit', wait: 800 }] },
  { name: 'agent', hash: '#/agent', steps: [{ wait: 2500 }] },
  { name: 'more', hash: '#/markets', steps: [{ wait: 5000 }, { click: 'More', wait: 900 }] },
]

mkdirSync(OUT, { recursive: true })
await captureScreens({ base: BASE, outDir: OUT, width: 390, height: 844, dpr: 2, mobile: true, screens: SCREENS, write: (file, data) => writeFileSync(join(OUT, file), data) })
