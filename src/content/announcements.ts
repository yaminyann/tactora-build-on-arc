/*
 * Sample announcements. The page that shows them says so: there is no announcement feed yet, so this is demo content with
 * dated, plausible items. Where an item is true today it says what exists, and nothing here promises a date.
 */

export interface Announcement {
  id: string
  date: string
  category: 'Product' | 'Brand' | 'Developers' | 'Agent'
  title: string
  body: string
  soon?: boolean
  link?: { label: string; href: string }
}

export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: 'liquidity-hub',
    date: '2026-12-20',
    category: 'Product',
    title: 'Liquidity Hub is coming',
    body: 'We are building a place to provide liquidity on Arc from your own wallet and follow your position next to your orders. It follows the same rules as the terminal: non-custodial, with the risks stated up front. It is planned for next month and is not live yet.',
    soon: true,
    link: { label: 'See where it fits', href: '#/home' },
  },
  {
    id: 'brand-kit',
    date: '2026-12-20',
    category: 'Brand',
    title: 'A new logo, a new typeface and a brand kit',
    body: 'The mark is redrawn as clean vectors, the interface now uses Geist, and the brand has its own page with downloads, colour values, motion clips, avatars and partner banner templates.',
    link: { label: 'Open the brand kit', href: '#/brand-kit' },
  },
  {
    id: 'developer-preview',
    date: '2026-12-20',
    category: 'Developers',
    title: 'Docs, API reference and an SDK preview',
    body: 'The user docs and the API reference are live. The SDK page shows the planned shape of the client library: it is a preview, the package is not published, and the shapes may change.',
    link: { label: 'Read the docs', href: '#/docs' },
  },
  {
    id: 'five-languages',
    date: '2026-12-10',
    category: 'Agent',
    title: 'The Agent answers in five languages',
    body: 'English, Bangla, Banglish, Hindi and Hinglish. It still builds a plan, reads it back and waits for your yes, in any of them.',
    link: { label: 'About the Agent', href: '#/docs/agent' },
  },
]
