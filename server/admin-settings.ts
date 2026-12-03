/**
 * Small switches an admin changes from the panel and that must survive a restart, kept in one JSON file in the data directory.
 *
 * Today that is one: voice input on or off. A key in the environment is what makes voice possible; this switch is what lets an operator
 * turn it off (and on again) without touching the server. It can only turn voice OFF for a server that has a key, never on for one that has none.
 */
import fs from 'node:fs'
import path from 'node:path'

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

  constructor(private readonly file: string) {
    try {
      this.value = sanitizeSettings(JSON.parse(fs.readFileSync(file, 'utf8')))
    } catch {
      this.value = { ...DEFAULT_SETTINGS }
    }
  }

  get(): AdminSettings {
    return this.value
  }

  set(patch: Partial<Pick<AdminSettings, 'voiceEnabled'>>, now = Date.now()): AdminSettings {
    const next = sanitizeSettings({ ...this.value, ...patch, updatedAt: now })
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2))
    fs.renameSync(tmp, this.file)
    this.value = next
    return next
  }
}
