import type { Page } from '@/trading/settings'

/** The information pages, shared by the header's More menu, the phone menu, the search and the footer. */
export interface ResourceLink {
  page: Page
  label: string
  hint: string
}

export const RESOURCES: ResourceLink[] = [
  { page: 'docs', label: 'Docs', hint: 'Guides for traders' },
  { page: 'api', label: 'API', hint: 'Quotes, tokens and market data' },
  { page: 'changelog', label: 'Changelog', hint: 'What shipped, and when' },
  { page: 'announcements', label: 'Announcements', hint: 'News and product updates' },
  { page: 'brand-kit', label: 'Brand kit', hint: 'Logo, colours and files' },
]

/** Pages that read like a site rather than an app screen: they get the footer. */
export const CONTENT_PAGES: Page[] = RESOURCES.map((r) => r.page)
