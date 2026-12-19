/**
 * Small switches an admin changes from the panel and that must survive a restart, kept in one JSON file in the data directory.
 *
 * Today that is one: voice input on or off. A key in the environment is what makes voice possible; this switch is what lets an operator
 * turn it off (and on again) without touching the server. It can only turn voice OFF for a server that has a key, never on for one that has none.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { DocHooks } from './shared-doc'

export interface AdminSettings {
  voiceEnabled: boolean
  updatedAt: number
}

export const DEFAULT_SETTINGS: AdminSettings = { voiceEnabled: true, updatedAt: 0 }

export function sanitizeSettings(raw: unknown): AdminSettings {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  return { voiceEnabled: o.voiceEnabled !== false, updatedAt: Number.isFinite(Number(o.updatedAt)) ? Number(o.updatedAt) : 0 }
}

export class SettingsStore {
  private value: AdminSettings
  private changed: (() => void) | undefined
  /** True once the switches were saved here or received from another replica; a default is not shared. */
  private explicit = false

  constructor(private readonly file: string) {
    try {
      this.value = sanitizeSettings(JSON.parse(fs.readFileSync(file, 'utf8')))
      this.explicit = true
    } catch {
      this.value = { ...DEFAULT_SETTINGS }
    }
  }

  get(): AdminSettings {
    return this.value
  }

  private save(next: AdminSettings): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2))
    fs.renameSync(tmp, this.file)
    this.value = next
    this.explicit = true
  }

  set(patch: Partial<Pick<AdminSettings, 'voiceEnabled'>>, now = Date.now()): AdminSettings {
    const next = sanitizeSettings({ ...this.value, ...patch, updatedAt: now })
    this.save(next)
    this.changed?.()
    return next
  }

  /** Called after every save made here, so the switch can be shared with the other API replicas (server/shared-doc.ts, M2-5). */
  onChange(fn: () => void): void {
    this.changed = fn
  }

  /** The hooks DocSync needs: the switches as text, and how to take a newer copy from another replica. */
  sharing(): DocHooks {
    return { read: () => (this.explicit ? JSON.stringify(this.value) : null), apply: (raw) => this.save(sanitizeSettings(JSON.parse(raw))) }
  }
}
