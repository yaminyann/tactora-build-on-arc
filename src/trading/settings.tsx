import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { NetworkKey } from './networks'
import type { Timeframe } from './market'
import { DEFAULT_AGENT, sanitizePermission, type AgentPermission } from './agent-permission'
import { timePrefs } from './format'
import { env } from '../runtimeEnv'
import { PAGE_SLUG, navigate, pageFromPath, pagePath, subscribeRoute, type Page } from '../lib/route'

export type { Page }

export type ThemePref = 'dark' | 'light' | 'system'
export type Theme = 'dark' | 'light'
export type Accent = 'ink' | 'primary' | 'violet' | 'lavender' | 'glow'
export type Scale = 'sm' | 'md' | 'lg'
export type DefaultOrderType = 'market' | 'limit'
export type TimeFormat = '24h' | '12h'
export type TimeZoneMode = 'local' | 'utc'
export type StartPage = 'home' | 'trade' | 'dashboard'
export type Motion = 'full' | 'reduced' | 'off'
export type Density = 'comfortable' | 'compact'
export type ChartType = 'candles' | 'line'
export type ToastPosition = 'top-center' | 'bottom-center' | 'bottom-right'
export type ToastMode = 'all' | 'errors' | 'off'

/** Every page; the list and each page's address live in `src/lib/route.ts`. */
export const PAGES = Object.keys(PAGE_SLUG) as Page[]

/**
 * Accent colours as a flat fill (RGB), all tones of the Tactora indigo (src/brand/palette.ts). `fg` is the text colour on
 * that fill: white on the two deep ones, near-black on the two light ones. The accent is never used as text colour.
 */
export const ACCENTS: Record<Accent, { label: string; rgb: string; fg: string }> = {
  ink: { label: 'Ink', rgb: '27 26 29', fg: '255 255 255' },
  // The keys are older than the names: they stay so a saved choice survives. `violet` is now the deeper indigo and `lavender` the pale one. Text on each fill is at least 7:1.
  primary: { label: 'Indigo', rgb: '81 49 250', fg: '255 255 255' },
  violet: { label: 'Deep indigo', rgb: '59 27 218', fg: '255 255 255' },
  lavender: { label: 'Pale indigo', rgb: '194 196 254', fg: '17 14 36' },
  glow: { label: 'Periwinkle', rgb: '127 160 250', fg: '17 14 36' },
}

/** Names used by earlier builds, mapped to the nearest brand colour so a saved choice survives. */
const LEGACY_ACCENTS: Record<string, Accent> = { signal: 'primary', orange: 'primary', pink: 'primary', peach: 'primary', rose: 'primary', sky: 'primary', butter: 'primary' }

export const SCALES: Record<Scale, { label: string; px: number }> = {
  sm: { label: 'Compact', px: 14 },
  md: { label: 'Default', px: 16 },
  lg: { label: 'Large', px: 18 },
}

export const TIMEFRAME_CHOICES: Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W']

export interface Settings {
  themePref: ThemePref
  accent: Accent
  timeFormat: TimeFormat
  timeZone: TimeZoneMode
  privacy: boolean
  /** Use the free gasless route (sign, and the relayer sends) whenever the site offers it. */
  gasless: boolean
  shortcuts: boolean
  scale: Scale
  motion: Motion
  density: Density
  startPage: StartPage
  slippageBps: number
  expiryDays: number
  defaultOrderType: DefaultOrderType
  defaultTimeframe: Timeframe
  chartType: ChartType
  chartVolume: boolean
  chartMa: boolean
  showNetworkBanner: boolean
  toasts: ToastMode
  toastPosition: ToastPosition
  networkKey: NetworkKey
  page: Page
  agent: AgentPermission
}

interface Ctx extends Settings {
  /** The theme in effect: `themePref` with "system" resolved. */
  theme: Theme
  /** True when animation is allowed: the setting is not "off" and the system does not ask for less motion. */
  animate: boolean
  setThemePref: (t: ThemePref) => void
  /** Flips between dark and light (the header button). */
  toggleTheme: () => void
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void
  setSlippageBps: (bps: number) => void
  setExpiryDays: (d: number) => void
  setNetworkKey: (k: NetworkKey) => void
  /** `replace` swaps the current history entry, so a redirect does not trap the back button. */
  setPage: (p: Page, opts?: { replace?: boolean }) => void
  setAgent: (p: AgentPermission) => void
  /** Replaces every stored setting from an exported file. Values are sanitised first. */
  importSettings: (raw: unknown) => void
  resetAll: () => void
}

const KEY = 'lumarc-settings-v2'
/** Earlier builds stored settings under these keys; they are read once, never written. */
const OLD_KEYS = ['lumarc-settings-v1', 'arc-terminal-settings-v1']
const DEFAULT_NETWORK: NetworkKey = env.VITE_DEFAULT_NETWORK === 'arc' ? 'arc' : 'arc-testnet'

export const DEFAULTS: Settings = {
  themePref: 'light',
  accent: 'ink',
  timeFormat: '24h',
  timeZone: 'local',
  privacy: false,
  gasless: true,
  shortcuts: true,
  scale: 'md',
  motion: 'full',
  density: 'comfortable',
  startPage: 'home',
  slippageBps: 50,
  expiryDays: 7,
  defaultOrderType: 'market',
  defaultTimeframe: '1h',
  chartType: 'candles',
  chartVolume: true,
  chartMa: true,
  showNetworkBanner: true,
  toasts: 'all',
  toastPosition: 'top-center',
  networkKey: DEFAULT_NETWORK,
  page: 'home',
  agent: DEFAULT_AGENT,
}

function clamp(n: number, lo: number, hi: number) {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo
}

const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback)

/** Reads stored settings, tolerating missing, old or hand-edited values. Exported for tests. */
export function sanitizeSettings(raw: unknown): Settings {
  const p = (raw ?? {}) as Record<string, unknown>
  // The first build stored a plain "theme" of dark or light.
  const legacyTheme = p.theme === 'light' ? 'light' : p.theme === 'dark' ? 'dark' : undefined
  const startPage = oneOf(p.startPage, ['home', 'trade', 'dashboard'], DEFAULTS.startPage)
  return {
    themePref: oneOf(p.themePref ?? legacyTheme, ['dark', 'light', 'system'], DEFAULTS.themePref),
    accent: oneOf(typeof p.accent === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_ACCENTS, p.accent) ? LEGACY_ACCENTS[p.accent] : p.accent, Object.keys(ACCENTS) as Accent[], DEFAULTS.accent),
    timeFormat: oneOf(p.timeFormat, ['24h', '12h'], DEFAULTS.timeFormat),
    timeZone: oneOf(p.timeZone, ['local', 'utc'], DEFAULTS.timeZone),
    privacy: p.privacy === true,
    gasless: p.gasless !== false,
    shortcuts: p.shortcuts !== false,
    scale: oneOf(p.scale, ['sm', 'md', 'lg'], DEFAULTS.scale),
    motion: oneOf(p.motion, ['full', 'reduced', 'off'], DEFAULTS.motion),
    density: oneOf(p.density, ['comfortable', 'compact'], DEFAULTS.density),
    startPage,
    slippageBps: clamp(Number(p.slippageBps ?? DEFAULTS.slippageBps), 1, 1000),
    expiryDays: clamp(Number(p.expiryDays ?? DEFAULTS.expiryDays), 1, 365),
    defaultOrderType: oneOf(p.defaultOrderType, ['market', 'limit'], DEFAULTS.defaultOrderType),
    defaultTimeframe: oneOf(p.defaultTimeframe, TIMEFRAME_CHOICES, DEFAULTS.defaultTimeframe),
    chartType: oneOf(p.chartType, ['candles', 'line'], DEFAULTS.chartType),
    chartVolume: p.chartVolume !== false,
    chartMa: p.chartMa !== false,
    showNetworkBanner: p.showNetworkBanner !== false,
    toasts: oneOf(p.toasts, ['all', 'errors', 'off'], DEFAULTS.toasts),
    toastPosition: oneOf(p.toastPosition, ['top-center', 'bottom-center', 'bottom-right'], DEFAULTS.toastPosition),
    networkKey: oneOf(p.networkKey, ['arc', 'arc-testnet'], DEFAULTS.networkKey),
    page: startPage,
    agent: sanitizePermission(p.agent),
  }
}

/**
 * The page to open for an address. A link such as /agent wins over the start page; the bare root (`/`) is the start page, which is the
 * landing page unless Settings says otherwise; an address that is no page falls back to the start page.
 */
export function pageForPath(pathname: string, startPage: StartPage): Page {
  const bare = pathname === '/' || pathname === ''
  return bare ? startPage : (pageFromPath(pathname) ?? startPage)
}

function load(): Settings {
  try {
    const raw = [KEY, ...OLD_KEYS].map((k) => localStorage.getItem(k)).find((v) => v !== null)
    const s = raw ? sanitizeSettings(JSON.parse(raw)) : DEFAULTS
    return { ...s, page: pageForPath(location.pathname, s.startPage) }
  } catch {
    return DEFAULTS
  }
}

function systemTheme(): Theme {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

function systemReducesMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

const SettingsContext = createContext<Ctx | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Settings>(load)
  const [system, setSystem] = useState<Theme>(systemTheme)
  const [reduceMotion, setReduceMotion] = useState(systemReducesMotion)

  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const light = matchMedia('(prefers-color-scheme: light)')
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const onTheme = () => setSystem(light.matches ? 'light' : 'dark')
    const onMotion = () => setReduceMotion(motion.matches)
    light.addEventListener('change', onTheme)
    motion.addEventListener('change', onMotion)
    return () => {
      light.removeEventListener('change', onTheme)
      motion.removeEventListener('change', onMotion)
    }
  }, [])

  // Back and forward buttons, and links, move between pages.
  useEffect(
    () =>
      subscribeRoute(() => {
        const next = pageFromPath(location.pathname)
        if (next) setState((s) => (s.page === next ? s : { ...s, page: next }))
      }),
    [],
  )

  // The first address names a page, or it was the bare root (and the start page is not the landing page) or no page at all: make the address
  // say which page is open, without adding a history entry.
  useEffect(() => {
    if (pageFromPath(location.pathname) !== state.page) navigate(pagePath(state.page), { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the first page matters here
  }, [])

  const theme: Theme = state.themePref === 'system' ? system : state.themePref
  const animate = state.motion !== 'off' && !reduceMotion

  // Apply every visual setting live: theme class, accent colours, interface size, density and motion.
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    // Ink flips with the theme: a near-black pill on light, a near-white pill on dark.
    const inkDark = state.accent === 'ink' && theme === 'dark'
    root.style.setProperty('--accent', inkDark ? '237 240 246' : ACCENTS[state.accent].rgb)
    root.style.setProperty('--accent-fg', inkDark ? '10 12 16' : ACCENTS[state.accent].fg)
    root.style.fontSize = `${SCALES[state.scale].px}px`
    root.dataset.density = state.density
    root.dataset.motion = animate ? state.motion : 'off'
    root.dataset.toasts = state.toasts
    root.dataset.privacy = state.privacy ? 'on' : 'off'
    timePrefs.hour12 = state.timeFormat === '12h'
    timePrefs.utc = state.timeZone === 'utc'
  }, [theme, state.accent, state.scale, state.density, state.motion, state.toasts, state.privacy, state.timeFormat, state.timeZone, animate])

  useEffect(() => {
    const { page: _page, ...persisted } = state
    localStorage.setItem(KEY, JSON.stringify(persisted))
  }, [state])

  const patch = useCallback((p: Partial<Settings>) => setState((s) => ({ ...s, ...p })), [])

  const value = useMemo<Ctx>(
    () => ({
      ...state,
      theme,
      animate,
      setThemePref: (themePref) => patch({ themePref }),
      toggleTheme: () => patch({ themePref: theme === 'dark' ? 'light' : 'dark' }),
      set: (key, v) => patch({ [key]: v }),
      setSlippageBps: (bps) => patch({ slippageBps: clamp(bps, 1, 1000) }),
      setExpiryDays: (d) => patch({ expiryDays: clamp(d, 1, 365) }),
      setNetworkKey: (networkKey) => patch({ networkKey }),
      setPage: (page, opts) => {
        patch({ page })
        // Keeps the address bar in step so a page can be linked and the back button works.
        if (pageFromPath(location.pathname) === page) return
        navigate(pagePath(page), { replace: opts?.replace })
      },
      setAgent: (agent) => patch({ agent }),
      importSettings: (raw) => {
        const wanted = sanitizeSettings(raw)
        setState((s) => ({ ...wanted, page: s.page }))
      },
      resetAll: () => setState({ ...DEFAULTS, networkKey: state.networkKey, page: state.page }),
    }),
    [state, theme, animate, patch],
  )

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSettings(): Ctx {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider')
  return ctx
}
