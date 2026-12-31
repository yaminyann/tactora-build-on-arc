/**
 * Settings, as a panel beside the page: a short list of rows with their current value, and one view per group. Every change
 * applies at once, stays on this device, and the page behind stays where it was.
 */
import { useId, useRef, useState, type ReactNode } from 'react'
import * as RadixSwitch from '@radix-ui/react-switch'
import {
  Bell, Bot, ChartCandlestick, Check, ChevronRight, Clock, Database, ExternalLink, EyeOff, House, Info, Keyboard, Monitor, Moon, Palette, Scaling, SlidersHorizontal, Sun, Zap,
  type LucideIcon,
} from 'lucide-react'
import { clsx } from 'clsx'
import { BRAND } from '@/brand'
import { LegalDialog } from '@/components/LegalDialog'
import { Badge, Button, Field, Notice, Segmented, Sheet } from '@/components/ui'
import { SHORTCUTS } from '@/lib/shortcuts'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { clearUsage, isGrantActive, loadSpentToday } from '@/trading/agent-permission'
import { useBackendHealth, useNowSeconds } from '@/trading/shellHooks'
import type { NetworkConfig } from '@/trading/networks'
import {
  ACCENTS, SCALES, TIMEFRAME_CHOICES, useSettings,
  type Accent, type Density, type Motion, type Scale, type StartPage, type ThemePref, type TimeFormat, type TimeZoneMode, type ToastMode, type ToastPosition,
} from '@/trading/settings'
import { useSettingsPanel, type SettingsView } from './panel'

const TITLES: Record<SettingsView, string> = {
  home: 'Settings',
  accent: 'Accent colour',
  display: 'Display',
  trading: 'Slippage and expiry',
  chart: 'Chart',
  notifications: 'Notifications',
  time: 'Time',
  start: 'Open the app on',
  shortcuts: 'Keyboard shortcuts',
  agent: 'Agent permission',
  data: 'Data and privacy',
  about: 'About',
}

const SLIPPAGE_PRESETS = [10, 50, 100, 300]
const START_PAGES: Record<StartPage, string> = { home: 'Home', trade: 'Trade', dashboard: 'Dashboard' }
const TOASTS: Record<ToastMode, string> = { all: 'All', errors: 'Errors only', off: 'Off' }
const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`

export function SettingsPanel({ network }: { network: NetworkConfig }) {
  const { isOpen, view, close, show } = useSettingsPanel()
  return (
    <Sheet
      open={isOpen}
      onClose={close}
      onBack={view === 'home' ? undefined : () => show('home')}
      title={TITLES[view]}
      description={view === 'home' ? 'Changes apply at once and stay on this device.' : undefined}
    >
      <div className="px-3 py-3 sm:px-4">
        {view === 'home' && <Home />}
        {view === 'accent' && <AccentView />}
        {view === 'display' && <DisplayView />}
        {view === 'trading' && <TradingView />}
        {view === 'chart' && <ChartView />}
        {view === 'notifications' && <NotificationsView />}
        {view === 'time' && <TimeView />}
        {view === 'start' && <StartView />}
        {view === 'shortcuts' && <ShortcutsView />}
        {view === 'agent' && <AgentView />}
        {view === 'data' && <DataView />}
        {view === 'about' && <AboutView network={network} />}
      </div>
    </Sheet>
  )
}

/* ------------------------------------------------------------------ rows ------------------------------------------------------------------ */

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-mute first:pt-0">{children}</h3>
}

const rowClass = 'flex min-h-[44px] w-full items-center gap-3 rounded-2xl px-3 text-left'

function RowLabel({ icon: Glyph, label, hint }: { icon: LucideIcon; label: string; hint?: string }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <Glyph className="h-[18px] w-[18px] shrink-0 text-mute" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-mute">{hint}</span>}
      </span>
    </span>
  )
}

/** A row that opens one group, with what is chosen now on the right. */
function NavRow({ icon, label, value, view }: { icon: LucideIcon; label: string; value?: ReactNode; view: SettingsView }) {
  const { show } = useSettingsPanel()
  return (
    <button type="button" onClick={() => show(view)} className={clsx(rowClass, 'hover:bg-raised')}>
      <RowLabel icon={icon} label={label} />
      {value !== undefined && <span className="num shrink-0 text-[13px] text-mute">{value}</span>}
      <ChevronRight className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />
    </button>
  )
}

function ToggleRow({ icon, label, hint, checked, onChange }: { icon: LucideIcon; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId()
  return (
    <div className={clsx(rowClass, 'py-2')}>
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer">
        <RowLabel icon={icon} label={label} hint={hint} />
      </label>
      <RadixSwitch.Root id={id} checked={checked} onCheckedChange={onChange} className="relative h-6 w-11 shrink-0 rounded-full bg-control/60 data-[state=checked]:bg-accent">
        <RadixSwitch.Thumb className="block h-[18px] w-[18px] translate-x-[3px] rounded-full bg-panel shadow-hard-sm transition-transform data-[state=checked]:translate-x-[23px]" />
      </RadixSwitch.Root>
    </div>
  )
}

/* ------------------------------------------------------------------ views ----------------------------------------------------------------- */

const MODES: { id: ThemePref; label: string; icon: LucideIcon }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'Same as the device', icon: Monitor },
]

function Home() {
  const s = useSettings()
  const now = useNowSeconds(10_000) * 1000
  return (
    <>
      <Heading>Appearance</Heading>
      <div className={rowClass}>
        <RowLabel icon={s.theme === 'dark' ? Moon : Sun} label="Mode" />
        <div role="radiogroup" aria-label="Colour mode" className="flex gap-1 rounded-full bg-raised p-1">
          {MODES.map((m) => {
            const Glyph = m.icon
            const on = s.themePref === m.id
            return (
              <button key={m.id} type="button" role="radio" aria-checked={on} aria-label={m.label} title={m.label} onClick={() => s.setThemePref(m.id)} className={clsx('grid h-8 w-9 place-items-center rounded-full', on ? 'bg-panel text-ink shadow-card' : 'text-mute hover:text-ink')}>
                <Glyph className="h-4 w-4" aria-hidden="true" />
              </button>
            )
          })}
        </div>
      </div>
      <NavRow icon={Palette} label="Accent colour" view="accent" value={<span className="inline-flex items-center gap-2"><span className="h-3.5 w-3.5 rounded-full border border-line" style={{ background: `rgb(${ACCENTS[s.accent].rgb})` }} aria-hidden="true" />{ACCENTS[s.accent].label}</span>} />
      <NavRow icon={Scaling} label="Display" view="display" value={SCALES[s.scale].label} />
      <ToggleRow icon={EyeOff} label="Hide balances" checked={s.privacy} onChange={(v) => s.set('privacy', v)} />

      <Heading>Trading</Heading>
      <NavRow icon={SlidersHorizontal} label="Slippage and expiry" view="trading" value={`${pct(s.slippageBps)} · ${s.expiryDays} days`} />
      <NavRow icon={ChartCandlestick} label="Chart" view="chart" value={`${s.chartType === 'candles' ? 'Candles' : 'Line'} · ${s.defaultTimeframe}`} />
      <ToggleRow icon={Zap} label="Gasless orders" hint="You sign; Tactora pays the network fee when the site offers it." checked={s.gasless} onChange={(v) => s.set('gasless', v)} />

      <Heading>Preferences</Heading>
      <NavRow icon={Bell} label="Notifications" view="notifications" value={TOASTS[s.toasts]} />
      <NavRow icon={Clock} label="Time" view="time" value={`${s.timeFormat} · ${s.timeZone === 'utc' ? 'UTC' : 'Local'}`} />
      <NavRow icon={House} label="Open the app on" view="start" value={START_PAGES[s.startPage]} />
      <NavRow icon={Keyboard} label="Keyboard shortcuts" view="shortcuts" value={s.shortcuts ? 'On' : 'Off'} />
      <NavRow icon={Bot} label="Agent permission" view="agent" value={isGrantActive(s.agent, now) ? 'Granted' : 'Off'} />

      <Heading>More</Heading>
      <NavRow icon={Database} label="Data and privacy" view="data" />
      <NavRow icon={Info} label="About" view="about" />
    </>
  )
}

function Block({ title, hint, children }: { title?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-2 px-2 py-2">
      {title && <h3 className="text-[13px] font-semibold">{title}</h3>}
      {children}
      {hint && <p className="text-xs text-mute">{hint}</p>}
    </div>
  )
}

function Pills<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} onClick={() => onChange(o.id)} className={clsx('num press min-h-[40px] min-w-[56px] rounded-full px-4 text-[13px] font-semibold', o.id === value ? 'bg-accent text-accent-ink' : 'bg-raised hover:bg-raised/70')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

function AccentView() {
  const s = useSettings()
  return (
    <ul role="radiogroup" aria-label="Accent colour">
      {(Object.keys(ACCENTS) as Accent[]).map((a) => (
        <li key={a}>
          <button type="button" role="radio" aria-checked={s.accent === a} onClick={() => s.set('accent', a)} className={clsx(rowClass, 'hover:bg-raised', s.accent === a && 'bg-raised')}>
            <span className="h-6 w-6 shrink-0 rounded-full border border-line" style={{ background: `rgb(${ACCENTS[a].rgb})` }} aria-hidden="true" />
            <span className="flex-1 text-sm font-medium">{ACCENTS[a].label}</span>
            {s.accent === a && <Check className="h-4 w-4" aria-hidden="true" />}
          </button>
        </li>
      ))}
      <li className="px-3 pt-2 text-xs text-mute">Used for the main button and the active tab. All of them are tones of the Tactora indigo.</li>
    </ul>
  )
}

function DisplayView() {
  const s = useSettings()
  return (
    <>
      <Block title="Interface size">
        <Segmented className="w-full" value={s.scale} onChange={(v: Scale) => s.set('scale', v)} options={(Object.keys(SCALES) as Scale[]).map((k) => ({ id: k, label: SCALES[k].label }))} />
      </Block>
      <Block title="Table density" hint="Compact fits more orders on screen.">
        <Segmented className="w-full" value={s.density} onChange={(v: Density) => s.set('density', v)} options={[{ id: 'comfortable', label: 'Comfortable' }, { id: 'compact', label: 'Compact' }]} />
      </Block>
      <Block title="Motion" hint={s.animate ? 'Full adds page transitions and entrances. Reduced keeps short fades. Off removes all of it.' : 'Animation is off here, by this setting or because your device asks for reduced motion.'}>
        <Segmented className="w-full" value={s.motion} onChange={(v: Motion) => s.set('motion', v)} options={[{ id: 'full', label: 'Full' }, { id: 'reduced', label: 'Reduced' }, { id: 'off', label: 'Off' }]} />
      </Block>
    </>
  )
}

/**
 * A number input that can be cleared and retyped: while focused it keeps its own draft text and only
 * commits a value inside [min, max]. When focus leaves it shows the committed value again.
 */
function NumberSetting({ label, value, min, max, step, right, onCommit }: { label: string; value: number; min: number; max: number; step: string; right: string; onCommit: (n: number) => void }) {
  const [editing, setDraft] = useState<string | null>(null)
  const draft = editing ?? String(value)
  const n = Number(draft)
  const bad = draft.trim() === '' || !Number.isFinite(n) || n < min || n > max
  return (
    <Field
      label={label}
      type="number"
      step={step}
      min={min}
      max={max}
      compact
      value={draft}
      error={bad ? `Enter a value from ${min} to ${max}` : null}
      onChange={(e) => {
        setDraft(e.target.value)
        const next = Number(e.target.value)
        if (e.target.value.trim() !== '' && Number.isFinite(next) && next >= min && next <= max) onCommit(next)
      }}
      onBlur={() => setDraft(null)}
      right={right}
    />
  )
}

function TradingView() {
  const s = useSettings()
  return (
    <>
      <Block title="Max slippage">
        <Pills label="Max slippage" value={String(s.slippageBps)} options={SLIPPAGE_PRESETS.map((p) => ({ id: String(p), label: pct(p) }))} onChange={(v) => s.setSlippageBps(Number(v))} />
        <NumberSetting label="Custom" value={s.slippageBps / 100} min={0.01} max={10} step="0.01" right="%" onCommit={(p) => s.setSlippageBps(Math.round(p * 100))} />
        {s.slippageBps > 100 && <Notice tone="warn">High slippage lets an order fill at a worse price than expected.</Notice>}
      </Block>
      <Block title="Order expiry">
        <NumberSetting label="Days until an order expires" value={s.expiryDays} min={1} max={365} step="1" right="days" onCommit={(d) => s.setExpiryDays(Math.round(d))} />
      </Block>
      <Block title="Order form opens on" hint="The contract also checks every fill against its own oracle price, whatever the router quotes. Slippage and expiry apply to the Agent as well.">
        <Segmented className="w-full" value={s.defaultOrderType} onChange={(v) => s.set('defaultOrderType', v)} options={[{ id: 'market', label: 'Market' }, { id: 'limit', label: 'Limit' }]} />
      </Block>
    </>
  )
}

function ChartView() {
  const s = useSettings()
  return (
    <>
      <Block title="Chart style">
        <Segmented className="w-full" value={s.chartType} onChange={(v) => s.set('chartType', v)} options={[{ id: 'candles', label: 'Candles' }, { id: 'line', label: 'Line' }]} />
      </Block>
      <Block title="Default timeframe">
        <Pills label="Default timeframe" value={s.defaultTimeframe} options={TIMEFRAME_CHOICES.map((t) => ({ id: t, label: t }))} onChange={(v) => s.set('defaultTimeframe', v)} />
      </Block>
      <ToggleRow icon={ChartCandlestick} label="Volume bars" checked={s.chartVolume} onChange={(v) => s.set('chartVolume', v)} />
      <ToggleRow icon={ChartCandlestick} label="20-period moving average" checked={s.chartMa} onChange={(v) => s.set('chartMa', v)} />
    </>
  )
}

function NotificationsView() {
  const s = useSettings()
  return (
    <>
      <Block title="Show" hint="Transaction results appear as small toasts. Errors only keeps failures and hides the rest.">
        <Segmented className="w-full" value={s.toasts} onChange={(v: ToastMode) => s.set('toasts', v)} options={[{ id: 'all', label: 'All' }, { id: 'errors', label: 'Errors only' }, { id: 'off', label: 'Off' }]} />
      </Block>
      {s.toasts !== 'off' && (
        <Block title="Position">
          <Segmented className="w-full" value={s.toastPosition} onChange={(v: ToastPosition) => s.set('toastPosition', v)} options={[{ id: 'top-center', label: 'Top' }, { id: 'bottom-center', label: 'Bottom' }, { id: 'bottom-right', label: 'Right' }]} />
        </Block>
      )}
      {s.toasts === 'off' && (
        <div className="px-2">
          <Notice tone="warn">With notifications off you will not see a failed transaction. The order tables still show the result.</Notice>
        </div>
      )}
    </>
  )
}

function TimeView() {
  const s = useSettings()
  return (
    <>
      <Block title="Time format">
        <Segmented className="w-full" value={s.timeFormat} onChange={(v: TimeFormat) => s.set('timeFormat', v)} options={[{ id: '24h', label: '24 hour' }, { id: '12h', label: '12 hour' }]} />
      </Block>
      <Block title="Time zone" hint="Applies to order and trade times in tables.">
        <Segmented className="w-full" value={s.timeZone} onChange={(v: TimeZoneMode) => s.set('timeZone', v)} options={[{ id: 'local', label: 'My time zone' }, { id: 'utc', label: 'UTC' }]} />
      </Block>
    </>
  )
}

function StartView() {
  const s = useSettings()
  return (
    <Block hint="A link such as /agent always wins. A connected wallet always opens Markets, never the landing page.">
      <Segmented className="w-full" value={s.startPage} onChange={(v: StartPage) => s.set('startPage', v)} options={(Object.keys(START_PAGES) as StartPage[]).map((id) => ({ id, label: START_PAGES[id] }))} />
    </Block>
  )
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="num inline-flex min-h-[26px] min-w-[26px] items-center justify-center rounded-lg border border-line bg-raised px-1.5 text-xs font-semibold">{children}</kbd>
}

function ShortcutsView() {
  const s = useSettings()
  return (
    <>
      <ToggleRow icon={Keyboard} label="Keyboard shortcuts" hint="Press g, then a letter. Ignored while you type in a field." checked={s.shortcuts} onChange={(v) => s.set('shortcuts', v)} />
      <ul className={clsx('mt-2 divide-y divide-line px-3', !s.shortcuts && 'opacity-50')}>
        {SHORTCUTS.map((k) => (
          <li key={k.keys} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span>{k.label}</span>
            <span className="inline-flex gap-1.5">
              {k.keys.split(' ').map((c) => (
                <Kbd key={c}>{c}</Kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </>
  )
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 text-sm">
      <dt className="text-mute">{label}</dt>
      <dd className="text-right font-semibold">{value}</dd>
    </div>
  )
}

function AgentView() {
  const s = useSettings()
  const { close } = useSettingsPanel()
  const p = s.agent
  const now = useNowSeconds(10_000) * 1000
  const on = isGrantActive(p, now)
  const spent = loadSpentToday(now)
  return (
    <div className="space-y-3 px-2">
      <dl className="divide-y divide-line">
        <Fact label="Permission" value={on ? 'Granted' : p.granted ? 'Expired' : 'Not granted'} />
        {on && <Fact label="Command check" value={p.mode === 'auto' ? 'Runs inside the limits' : 'Asks every time'} />}
        {on && <Fact label="Per command" value={`${p.maxPerCommand} USDC`} />}
        {on && <Fact label="Per day" value={`${p.dailyLimit} USDC`} />}
        {on && <Fact label="Used today" value={`${spent.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC`} />}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={() => {
            close()
            s.setPage('agent')
          }}
        >
          Open the Agent
        </Button>
        {p.granted && (
          <Button variant="danger" onClick={() => s.setAgent({ ...p, granted: false })}>
            Revoke
          </Button>
        )}
        <Button onClick={() => clearUsage()}>Reset today&apos;s usage</Button>
      </div>
      <p className="text-xs text-mute">Limits and scopes are edited on the Agent page. The permission never touches your keys: your wallet still signs every transaction.</p>
    </div>
  )
}

function DataView() {
  const s = useSettings()
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const exportSettings = () => {
    const { page: _page, ...data } = s
    const blob = new Blob([JSON.stringify({ app: 'tactora', exportedAt: new Date().toISOString(), settings: data }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'tactora-settings.json'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const importSettings = async (file: File) => {
    try {
      if (file.size > 64 * 1024) throw new Error('That file is too large to be a settings export.')
      const json = JSON.parse(await file.text()) as { app?: string; settings?: unknown }
      if ((json.app !== 'tactora' && json.app !== 'lumarc') || typeof json.settings !== 'object' || json.settings === null) throw new Error('This is not a Tactora settings file.')
      s.importSettings(json.settings)
      setNote({ tone: 'ok', text: 'Settings imported. Unknown or out-of-range values were replaced by defaults.' })
    } catch (e) {
      setNote({ tone: 'error', text: e instanceof SyntaxError ? 'That file is not valid JSON. Choose a file exported from this panel.' : e instanceof Error ? e.message : 'Could not read that file.' })
    }
  }

  return (
    <div className="space-y-4 px-2">
      <p className="text-sm text-mute">Settings, the Agent permission and your market-swap history live in this browser only. An exported file holds settings and Agent limits, never keys.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={exportSettings}>Export settings</Button>
        <Button onClick={() => fileInput.current?.click()}>Import settings</Button>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          aria-label="Settings file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void importSettings(f)
            e.target.value = ''
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        <Button
          variant="danger"
          onClick={() => {
            localStorage.removeItem('arc-terminal-market-trades-v1')
            setNote({ tone: 'ok', text: 'Saved market-swap history was cleared. The chain still has the transactions.' })
          }}
        >
          Clear swap history
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            s.resetAll()
            setNote({ tone: 'ok', text: 'Settings were reset to the defaults.' })
          }}
        >
          Reset all settings
        </Button>
      </div>
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
    </div>
  )
}

function AboutView({ network }: { network: NetworkConfig }) {
  const s = useSettings()
  const { close } = useSettingsPanel()
  const health = useBackendHealth()
  const [risk, setRisk] = useState(false)
  const out = 'press inline-flex min-h-[40px] items-center gap-2 rounded-full bg-raised px-4 text-[13px] font-semibold hover:bg-raised/70'
  return (
    <div className="space-y-3 px-2">
      <dl className="divide-y divide-line">
        <Fact label="App" value={BRAND.name} />
        <Fact label="Network" value={`${network.label} (chain ${network.chainId})`} />
        <Fact label="Backend" value={health.isSuccess ? <Badge tone="up">Online</Badge> : health.isLoading ? 'Checking' : <Badge tone="down">Offline</Badge>} />
        <Fact label="Keeper" value={health.data?.keeper.running ? <Badge tone="up">Running</Badge> : <Badge>Not running</Badge>} />
        <Fact
          label="Order contract"
          value={
            network.ordersAddress ? (
              <a href={buildAddressExplorerUrl(network.chainId, network.ordersAddress)} target="_blank" rel="noopener noreferrer" className="num inline-flex items-center gap-1 underline underline-offset-2">
                {network.ordersAddress.slice(0, 8)}...{network.ordersAddress.slice(-6)} <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : (
              'Not set yet'
            )
          }
        />
        <Fact label="Platform fee" value={health.data?.platformFee ? `${(health.data.platformFee.bps / 100).toFixed(2)}% on market swaps` : 'None'} />
      </dl>
      <div className="flex flex-wrap gap-2">
        {BRAND.links.docs ? (
          <a href={BRAND.links.docs} target="_blank" rel="noopener noreferrer" className={out}>
            Documentation <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        ) : (
          <button
            type="button"
            className={out}
            onClick={() => {
              close()
              s.setPage('docs')
            }}
          >
            Documentation
          </button>
        )}
        {BRAND.links.github && (
          <a href={BRAND.links.github} target="_blank" rel="noopener noreferrer" className={out}>
            Source code <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        )}
        <button type="button" onClick={() => setRisk(true)} className={out}>
          Risk notice
        </button>
      </div>
      <p className="text-xs text-mute">The order contract is unaudited. Read the risk notice before you put real funds into an order.</p>
      <LegalDialog kind={risk ? 'risk' : null} onClose={() => setRisk(false)} />
    </div>
  )
}
