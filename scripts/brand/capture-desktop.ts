/**
 * Takes real desktop-sized screenshots of the running app for the Brand kit's "Desktop" section.
 *
 *   1. bun run server            (the API, so quotes and markets are live, not "offline")
 *   2. bunx vite --port 5173     (or any URL, see CAPTURE_BASE)
 *   3. bun scripts/brand/capture-desktop.ts
 *
 * Output: public/brand/desktop/screens/<theme>-<name>.png (1440x900 at 1.5x). No wallet is connected, nothing is faked: what you
 * see is the app as a visitor sees it, with live prices. Trade is shown on Arc Mainnet because that is where the market chart has
 * real pools; the other screens are on Arc Testnet. Needs Chrome, Edge or Chromium (set CHROME_PATH if needed).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { captureScreens, type Screen } from './cdp'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'public', 'brand', 'desktop', 'screens')
const BASE = process.env.CAPTURE_BASE ?? 'http://localhost:5173'

const SCREENS: Screen[] = [
  { name: 'home', hash: '#/home', steps: [{ wait: 3500 }] },
  { name: 'markets', hash: '#/markets', steps: [{ wait: 6500 }] },
  { name: 'trade', hash: '#/trade', network: 'arc', steps: [{ wait: 7000 }] },
  { name: 'agent', hash: '#/agent', steps: [{ wait: 2500 }] },
]

mkdirSync(OUT, { recursive: true })
await captureScreens({ base: BASE, outDir: OUT, width: 1440, height: 900, dpr: 1.5, mobile: false, screens: SCREENS, write: (file, data) => writeFileSync(join(OUT, file), data) })
