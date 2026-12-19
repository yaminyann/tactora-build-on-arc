/**
 * The preflight's judgement of ALLOWED_ORIGINS, kept apart from the script so a test can read it without a chain or an env file.
 *
 * The setting does three jobs, and each one fails quietly when it is wrong:
 *  - the origin gate on /price, /quote, /wallet/event and the agent sign-in and chat routes (originAllowed in server/security.ts compares
 *    the browser's Origin header with each entry as written, so an entry with a path or a default port never matches);
 *  - the site an admin or agent sign-in message names (server/siwe.ts);
 *  - whether the admin wallet sign-in works at all on a public host (it opens on a local host only while the list is empty).
 * Once mainnet is live an empty or wrong list is a FAIL, not a warning.
 */
import { isLoopbackHost } from '../../server/siwe'

export interface Finding {
  level: 'ok' | 'warn' | 'fail'
  message: string
}

export function checkAllowedOrigins(raw: string | undefined, opts: { mainnetLive: boolean; admins: number }): Finding[] {
  const entries = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const strict = opts.mainnetLive ? ('fail' as const) : ('warn' as const)
  const why = opts.mainnetLive ? ' (required once mainnet is live)' : ''

  if (entries.length === 0) {
    const admin = opts.admins > 0 ? ' The admin wallet sign-in opens on a local host only until it is set.' : ''
    return [{ level: strict, message: `ALLOWED_ORIGINS is empty: any website can call your quote service, and the agent sign-in and chat accept any site.${admin} Set it to your public origin, for example https://tactora.xyz${why}` }]
  }

  const out: Finding[] = []
  for (const entry of entries) {
    let url: URL
    try {
      url = new URL(entry)
    } catch {
      out.push({ level: 'fail', message: `ALLOWED_ORIGINS entry "${entry}" is not an origin. Write the scheme and the host, for example https://tactora.xyz` })
      continue
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      out.push({ level: 'fail', message: `ALLOWED_ORIGINS entry "${entry}" is not an http or https origin` })
      continue
    }
    // The browser sends Origin as scheme://host[:port] with no path and no default port, and the gate compares it as written.
    if (entry.replace(/\/+$/, '').toLowerCase() !== url.origin) {
      out.push({ level: 'fail', message: `ALLOWED_ORIGINS entry "${entry}" would never match a browser: write it as ${url.origin} (no path, no default port)` })
      continue
    }
    if (url.protocol === 'http:' && !isLoopbackHost(url.host)) {
      out.push({ level: strict, message: `ALLOWED_ORIGINS entry ${entry} is plain http: the admin session and the agent token would travel unencrypted${why}` })
    }
  }
  if (out.length === 0) out.push({ level: 'ok', message: `ALLOWED_ORIGINS: ${entries.join(', ')}` })
  return out
}
