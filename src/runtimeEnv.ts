/**
 * Public settings (VITE_*) as the browser sees them.
 *
 * The web image is built once and carries no site settings. When its container starts, nginx writes /env.js from the
 * container's environment (deploy/40-runtime-env.sh), and that file sets window.__ENV__ before the app loads. A value
 * there wins over one baked in at build time, so changing a contract address or a Circle key is a restart, not a rebuild.
 * With no env.js values (local dev, tests) the build-time values are used as before.
 */
type Env = Record<string, string | undefined>

function injected(): Env {
  const raw = typeof window === 'undefined' ? undefined : (window as { __ENV__?: unknown }).__ENV__
  if (typeof raw !== 'object' || raw === null) return {}
  const out: Env = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('VITE_') && typeof v === 'string' && v.trim() !== '') out[k] = v.trim()
  }
  return out
}

export const env: Env = { ...(import.meta.env as Env), ...injected() }
