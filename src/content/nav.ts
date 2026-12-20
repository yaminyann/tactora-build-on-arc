import type { Page } from '@/trading/settings'

/** The information pages, shared by the header menu, the phone menu and the footer. */
export interface ResourceLink {
  page: Page
  label: string
  hint: string
  badge?: string
}

export const RESOURCES: ResourceLink[] = [
  { page: 'docs', label: 'Docs', hint: 'Guides for traders' },
  { page: 'api', label: 'API reference', hint: 'Quotes, tokens, market data' },
  { page: 'sdk', label: 'SDK', hint: 'Client library plan', badge: 'Preview' },
  { page: 'changelog', label: 'Changelog', hint: 'What shipped, and when' },
  { page: 'announcements', label: 'Announcements', hint: 'News and updates' },
  { page: 'brand-kit', label: 'Brand kit', hint: 'Logo, colour, type, assets' },
]

/** Pages that read like a site rather than an app screen: they get the footer. */
export const CONTENT_PAGES: Page[] = RESOURCES.map((r) => r.page)
