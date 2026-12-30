/*
 * What each address tells search engines, AI crawlers and link previews: its title, description, canonical address, whether it
 * may be indexed, and the structured data. The browser applies it on every page change (lib/head.ts) and the web build writes
 * one HTML file per address with it, plus sitemap.xml and llms-full.txt (deploy/build/seo-pages.ts), so a crawler reads the
 * right words without running the app. Words here follow the pages themselves: nothing is claimed that the site does not do.
 *
 * Imported by the Vite config as well as the app: relative imports only.
 */

export const SITE_URL = 'https://tactora.xyz'
export const SITE_NAME = 'Tactora'

/** The picture a shared link shows (public/brand/images, drawn by the brand scripts). */
export const SHARE_IMAGE = { url: `${SITE_URL}/brand/images/tactora-003-share-card.png`, width: 1200, height: 630, alt: 'The Tactora logo on a deep indigo background' } as const

export interface PageSeo {
  /** The canonical path: lower case, no trailing slash except the root. */
  path: string
  title: string
  description: string
  /** The page's own name, used for breadcrumbs and the text shown without JavaScript. */
  heading: string
  /** False keeps it out of search results and the sitemap: it shows only what a connected wallet owns, or is for the operator. */
  index: boolean
  /** The day its content last changed (YYYY-MM-DD), for the sitemap. Change it when the page's words change. */
  updated?: string
}

const page = (path: string, heading: string, title: string, description: string, updated: string): PageSeo => ({ path, heading, title, description, index: true, updated })
const hidden = (path: string, heading: string, description: string): PageSeo => ({ path, heading, title: `${heading} | ${SITE_NAME}`, description, index: false })
const doc = (slug: string, heading: string, description: string, updated = '2026-12-29'): PageSeo => page(`/docs/${slug}`, heading, `${heading} | ${SITE_NAME} Docs`, description, updated)

export const PAGES: readonly PageSeo[] = [
  page('/', 'Say the trade. Sign it yourself.', 'Tactora | AI-assisted trading, signed by you', 'A non-custodial trading terminal: describe a trade to an AI agent or set limit, stop, trailing, OCO and DCA orders, and sign every transaction yourself.', '2026-12-31'),
  page('/markets', 'Markets', 'Live Arc token prices and volume | Tactora', 'Live prices, 24-hour change, volume and liquidity for tokens trading on Arc, taken from on-chain pool data.', '2026-12-29'),
  page('/trade', 'Trade', 'Swaps, limit orders and DCA | Tactora', 'Swap at market across several routes, or place limit, stop-loss, take-profit, trailing, OCO and DCA orders that you sign from your own wallet.', '2026-12-28'),
  page('/agent', 'Agent', 'AI trading Agent | Tactora', 'Say a trade in plain words. The Agent builds a plan from live data, reads it back and waits for your yes. Your wallet signs every transaction.', '2026-12-28'),
  page('/bridge', 'Bridge', 'Bridge USDC to and from Arc | Tactora', 'Move USDC to Arc from Ethereum, Base, Arbitrum, OP Mainnet or Polygon, and back again, with Circle CCTP V2 and your own wallet.', '2026-12-28'),
  page('/brand-kit', 'Brand kit', 'Brand kit: logo, colours and files | Tactora', 'The Tactora logo, colours, type, share card, avatars, motion clips and film, with downloads.', '2026-12-31'),
  page('/docs', 'Docs', 'User docs | Tactora', 'How to trade, automate and move money with Tactora: wallets, swaps, orders, DCA, the Agent, strategies, the bridge, fees and safety.', '2026-12-29'),
  doc('start', 'Getting started', 'What Tactora is, what you can do with it, and your first five minutes on Arc: connect a wallet, bring USDC, swap, place an order and watch it.'),
  doc('wallets', 'Wallets', 'Which wallets work with Tactora: browser wallets, WalletConnect and the Circle passkey wallet, and what happens after you connect.'),
  doc('swaps', 'Market swaps', 'How market swaps work: several routes are compared, your browser checks the transaction against your request, and you see the minimum you receive.'),
  doc('orders', 'Conditional orders', 'Limit, stop-loss, take-profit, stop-limit, trailing and OCO orders: how the escrow works, its rules, and limit orders for coins without a price feed.'),
  doc('dca', 'DCA', 'Dollar-cost averaging on Tactora: buy a fixed amount on a schedule, with an optional price cap, and pause, resume or cancel the plan.'),
  doc('agent', 'The Agent', 'How the Agent turns a sentence into a plan, reads it back and waits for your yes: commands, languages, voice, permissions and limits.'),
  doc('strategies', 'Strategy Studio', 'Build a strategy from a sentence or a form, check it, activate it with one confirmation and follow it in Strategy History.'),
  doc('bridge', 'Bridge', 'How the USDC bridge works in both directions with Circle CCTP V2: the steps, the wait for attestation, fees and which wallets can bridge.'),
  doc('fees', 'Fees', 'Every fee on Tactora, who receives it and who sets it: protocol, keeper, swap, bridge and gas, all paid in USDC.'),
  doc('safety', 'Safety and limits', 'What protects you when you trade with Tactora and what does not: signing, escrow rules, price feeds, keepers and market risk.'),
  page('/api-reference', 'API reference', 'API reference | Tactora', 'The HTTP API behind Tactora: quotes, token list, market data and the Agent, with request shapes, limits, error codes and live GET requests.', '2026-12-29'),
  page('/changelog', 'Changelog', 'Changelog | Tactora', 'What changed in Tactora, newest first: features, fixes, design and contract releases.', '2026-12-29'),
  page('/announcements', 'Announcements', 'Announcements | Tactora', 'News about Tactora: the product, the Agent, developer tools and the brand.', '2026-12-28'),
  hidden('/dashboard', 'Dashboard', 'Your balances, orders, trades, DCA plans, fees and profit and loss, for the wallet you connect.'),
  hidden('/settings', 'Settings', 'Theme, motion, slippage, order defaults and Agent permissions for Tactora.'),
  hidden('/admin', 'Admin', 'Operator sign-in for Tactora.'),
]

/** The answer for an address that is no page: served with a 404 status by the web image. */
export const NOT_FOUND: PageSeo = { path: '/404', heading: 'Page not found', title: `Page not found | ${SITE_NAME}`, description: 'This address has no page on Tactora.', index: false }

const BY_PATH = new Map(PAGES.map((p) => [p.path, p]))

/** Addresses the app has moved: the web image redirects them (deploy/nginx.conf), and they describe the page they became. */
export const MOVED: Record<string, string> = { '/home': '/', '/sdk': '/api-reference', '/platform': '/admin', '/portfolio': '/dashboard' }

/** The description of an address: `/docs/fees`, `/admin/users/0x...`, `/dashboard/assets`. Unknown addresses show the landing page. */
export function seoFor(pathname: string): PageSeo {
  const parts = pathname.split(/[?#]/)[0].split('/').filter(Boolean)
  if (parts.length === 0) return PAGES[0]
  const root = `/${parts[0].toLowerCase()}`
  const top = MOVED[root] ?? root
  if (top === '/') return PAGES[0]
  const exact = BY_PATH.get([top, ...parts.slice(1)].join('/'))
  // A tab or a wallet under a page (and a docs topic that does not exist) reads as the page itself.
  return exact ?? BY_PATH.get(top) ?? PAGES[0]
}

export const absoluteUrl = (path: string): string => SITE_URL + path

/** The tags a page sets in <head>, by the attribute that names them. A null content means the tag must not be there. */
export function metaTags(p: PageSeo): { attr: 'name' | 'property'; key: string; content: string | null }[] {
  const url = p === NOT_FOUND ? null : absoluteUrl(p.path)
  const name = (key: string, content: string | null) => ({ attr: 'name' as const, key, content })
  const property = (key: string, content: string | null) => ({ attr: 'property' as const, key, content })
  return [
    name('description', p.description),
    name('robots', p.index ? 'max-image-preview:large' : 'noindex'),
    property('og:site_name', SITE_NAME),
    property('og:type', 'website'),
    property('og:locale', 'en_US'),
    property('og:title', p.title),
    property('og:description', p.description),
    property('og:url', url),
    property('og:image', SHARE_IMAGE.url),
    property('og:image:width', String(SHARE_IMAGE.width)),
    property('og:image:height', String(SHARE_IMAGE.height)),
    property('og:image:alt', SHARE_IMAGE.alt),
    name('twitter:card', 'summary_large_image'),
    name('twitter:title', p.title),
    name('twitter:description', p.description),
    name('twitter:image', SHARE_IMAGE.url),
    name('twitter:image:alt', SHARE_IMAGE.alt),
  ]
}

const ORGANIZATION = `${SITE_URL}/#organization`
const WEBSITE = `${SITE_URL}/#website`

/** schema.org data for a page: the organisation and the site, this page, the app on the front page and breadcrumbs under Docs. */
export function structuredData(p: PageSeo): string {
  const url = absoluteUrl(p.path)
  const graph: Record<string, unknown>[] = [
    { '@type': 'Organization', '@id': ORGANIZATION, name: SITE_NAME, url: `${SITE_URL}/`, logo: { '@type': 'ImageObject', url: `${SITE_URL}/icon-512.png`, width: 512, height: 512 } },
    { '@type': 'WebSite', '@id': WEBSITE, name: SITE_NAME, url: `${SITE_URL}/`, inLanguage: 'en', publisher: { '@id': ORGANIZATION } },
    { '@type': 'WebPage', '@id': `${url}#webpage`, url, name: p.title, description: p.description, inLanguage: 'en', isPartOf: { '@id': WEBSITE } },
  ]
  if (p.path === '/') {
    graph.push({
      '@type': 'SoftwareApplication',
      '@id': `${SITE_URL}/#app`,
      name: SITE_NAME,
      url: `${SITE_URL}/`,
      description: p.description,
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Web',
      publisher: { '@id': ORGANIZATION },
      featureList: ['Market swaps compared across several routes', 'Limit, stop-loss, take-profit, stop-limit, trailing and OCO orders', 'Dollar-cost averaging', 'A plain-language trading Agent', 'USDC bridge with Circle CCTP'],
    })
  }
  if (p.path.startsWith('/docs/')) {
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Docs', item: absoluteUrl('/docs') },
        { '@type': 'ListItem', position: 2, name: p.heading, item: url },
      ],
    })
  }
  // "<" is escaped so no value can end the script element early.
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')
}
