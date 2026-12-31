/**
 * API keys that an admin can set from the platform dashboard instead of editing the server environment.
 *
 * Stored encrypted (AES-256-GCM, key derived from SECRETS_ENCRYPTION_KEY) in DATA_DIR/secrets.json with owner-only file
 * permissions. Without SECRETS_ENCRYPTION_KEY the feature is off and the dashboard says so: nothing is ever written
 * in plain text. A saved key is copied into process.env, so every part of the server that already reads the environment
 * (the chat model, the 0x provider) uses it immediately; removing it restores the value the environment started with.
 *
 * With several API replicas the saved keys are shared through Redis (server/shared-doc.ts, M2-5): the shared copy holds the same sealed
 * values as the file, never a plain key, and every replica picks up a change within SHARED_SYNC_MS (10 s).
 *
 * Keys are never returned by any route. The dashboard can only learn whether one is set and its last four characters.
 *
 * Not settable here: the Circle Client Key (VITE_CIRCLE_CLIENT_KEY) is compiled into the web build and needs a rebuild.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DocHooks } from './shared-doc'

export const SECRET_NAMES = ['OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'AGENT_LLM_API_KEY', 'ZEROEX_API_KEY', 'GROQ_API_KEY'] as const
export type SecretName = (typeof SECRET_NAMES)[number]

export const SECRET_INFO: Record<SecretName, { label: string; use: string; where: string }> = {
  OPENROUTER_API_KEY: { label: 'OpenRouter', use: 'Agent chat model (many models, some free)', where: 'https://openrouter.ai/keys' },
  GEMINI_API_KEY: { label: 'Google Gemini', use: 'Agent chat model (free tier)', where: 'https://aistudio.google.com/apikey' },
  OPENAI_API_KEY: { label: 'OpenAI', use: 'Agent chat model (paid)', where: 'https://platform.openai.com/api-keys' },
  AGENT_LLM_API_KEY: { label: 'Custom model key', use: 'Key for the custom OpenAI-compatible endpoint', where: 'Your own provider' },
  GROQ_API_KEY: { label: 'Groq', use: 'Voice input: speech to text for the Agent microphone (free tier)', where: 'https://console.groq.com/keys' },
  ZEROEX_API_KEY: { label: '0x Swap API', use: 'Extra swap quotes on Arc mainnet', where: 'https://dashboard.0x.org' },
}

export const isSecretName = (n: string): n is SecretName => (SECRET_NAMES as readonly string[]).includes(n)

type Env = Record<string, string | undefined>

interface Sealed {
  iv: string
  tag: string
  data: string
}

export interface SecretStatus {
  name: SecretName
  label: string
  use: string
  where: string
  source: 'admin' | 'env' | 'none'
  /** Last four characters of a key saved here. Never present for a key from the environment. */
  hint: string | null
}

export function validSecretValue(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 8 && v.length <= 512 && !/[\s\u0000-\u001f\u007f]/.test(v)
}

export class SecretStore {
  private readonly key: Buffer | null
  private readonly original = new Map<SecretName, string | undefined>()
  private items = new Map<SecretName, string>()
  private changed: (() => void) | undefined
  /** True once a key was saved, removed or loaded from the file: only then is there something to share. */
  private explicit = false
  problem: string | null = null

  constructor(
    private readonly file: string,
    encryptionKey: string | undefined,
    private readonly env: Env = process.env,
  ) {
    this.key = encryptionKey && encryptionKey.length >= 16 ? scryptSync(encryptionKey, 'lumarc-secrets-v1', 32) : null
    if (encryptionKey && !this.key) this.problem = 'SECRETS_ENCRYPTION_KEY must be at least 16 characters. Saving keys from the dashboard is off.'
    for (const n of SECRET_NAMES) this.original.set(n, env[n])
    if (this.key) this.load()
  }

  get enabled(): boolean {
    return this.key !== null
  }

  private seal(plain: string): Sealed {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', this.key as Buffer, iv)
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()])
    return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }
  }

  private open(s: Sealed): string {
    // The full 16-byte tag only: without this a shortened tag would be accepted, which makes a forged entry much easier.
    const d = createDecipheriv('aes-256-gcm', this.key as Buffer, Buffer.from(s.iv, 'base64'), { authTagLength: 16 })
    d.setAuthTag(Buffer.from(s.tag, 'base64'))
    return Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8')
  }

  private load(): void {
    let raw: string
    try {
      raw = fs.readFileSync(this.file, 'utf8')
    } catch {
      return
    }
    try {
      const parsed = JSON.parse(raw) as { items?: Record<string, Sealed> }
      this.explicit = true
      for (const [name, sealed] of Object.entries(parsed.items ?? {})) {
        if (!isSecretName(name)) continue
        const value = this.open(sealed)
        this.items.set(name, value)
        this.env[name] = value
      }
    } catch {
      // A wrong encryption key or a damaged file: keep using the environment and tell the admin.
      this.problem = 'Saved keys could not be decrypted. Check SECRETS_ENCRYPTION_KEY, or save the keys again.'
    }
  }

  private sealedDocument(): string {
    const items: Record<string, Sealed> = {}
    for (const [n, v] of this.items) items[n] = this.seal(v)
    return JSON.stringify({ v: 1, items })
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, this.sealedDocument(), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  /** Called after every save or removal made here, so the change can be shared with the other replicas. */
  onChange(fn: () => void): void {
    this.changed = fn
  }

  /** The hooks DocSync needs: the sealed document as text, and how to take a newer one from another replica. */
  sharing(): DocHooks {
    return { read: () => (this.explicit ? this.sealedDocument() : null), apply: (raw) => this.replaceWith(raw) }
  }

  /** Makes this process hold exactly the keys in another replica's document (keys it removed are restored to the environment's value). */
  private replaceWith(raw: string): void {
    if (!this.key) return
    const parsed = JSON.parse(raw) as { items?: Record<string, Sealed> }
    const next = new Map<SecretName, string>()
    for (const [name, sealed] of Object.entries(parsed.items ?? {})) if (isSecretName(name)) next.set(name, this.open(sealed))
    for (const name of this.items.keys()) {
      if (next.has(name)) continue
      const orig = this.original.get(name)
      if (orig === undefined) delete this.env[name]
      else this.env[name] = orig
    }
    for (const [name, value] of next) this.env[name] = value
    this.items = next
    this.explicit = true
    this.persist()
    this.problem = null
  }

  set(name: SecretName, value: string): void {
    if (!this.key) throw new Error('SECRETS_ENCRYPTION_KEY is not set')
    this.items.set(name, value)
    this.explicit = true
    this.persist()
    this.env[name] = value
    this.problem = null
    this.changed?.()
  }

  remove(name: SecretName): void {
    if (!this.key) throw new Error('SECRETS_ENCRYPTION_KEY is not set')
    this.items.delete(name)
    this.explicit = true
    this.persist()
    const orig = this.original.get(name)
    if (orig === undefined) delete this.env[name]
    else this.env[name] = orig
    this.changed?.()
  }

  status(): { enabled: boolean; problem: string | null; secrets: SecretStatus[] } {
    return {
      enabled: this.enabled,
      problem: this.problem,
      secrets: SECRET_NAMES.map((name) => {
        const mine = this.items.get(name)
        const source = mine ? 'admin' : this.original.get(name) ? 'env' : 'none'
        return { name, ...SECRET_INFO[name], source, hint: mine ? mine.slice(-4) : null }
      }),
    }
  }
}
