/**
 * Platform identity in one place. Change the name, tagline or any link here (or through the VITE_*
 * variables) and the header, footer, page title and agent all follow.
 *
 * Social links are never invented: a link shows only when its variable is set. GitHub defaults to this
 * repository.
 */
import { env } from './runtimeEnv'

const clean = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return /^https:\/\//.test(t) ? t : undefined
}

export const BRAND = {
  name: 'Tactora',
  domain: 'tactora.xyz',
  url: 'https://tactora.xyz',
  tagline: 'AI-assisted trading, signed by you',
  description: 'A non-custodial trading terminal: describe a trade to an AI agent or set advanced orders yourself, and sign every transaction from your own wallet.',
  links: {
    x: clean(env.VITE_SOCIAL_X),
    discord: clean(env.VITE_SOCIAL_DISCORD),
    telegram: clean(env.VITE_SOCIAL_TELEGRAM),
    // Shown only when set: the site does not point at a code repository on its own.
    github: clean(env.VITE_SOCIAL_GITHUB),
    // An outside documentation site. Without one the app's own /docs pages are used.
    docs: clean(env.VITE_DOCS_URL),
    support: clean(env.VITE_SUPPORT_URL),
    terms: clean(env.VITE_TERMS_URL),
    privacy: clean(env.VITE_PRIVACY_URL),
  },
} as const
