import { useState, type ReactNode } from 'react'
import { faDiscord, faGithub, faTelegram, faXTwitter } from '@fortawesome/free-brands-svg-icons'
import type { IconDefinition } from '@fortawesome/free-brands-svg-icons'
import { ArrowUp, ArrowUpRight } from 'lucide-react'
import { BRAND } from '@/brand'
import { WORDMARK_CAP, WORDMARK_PATHS, WORDMARK_WIDTH } from '@/brand/logoPaths'
import { RESOURCES } from '@/content/nav'
import { pagePath } from '@/lib/route'
import { scrollToTop } from '@/lib/smoothScroll'
import type { Page } from '@/trading/settings'
import { AnimatedLogo } from './AnimatedLogo'
import { Icon } from './Icon'
import { LegalDialog, type LegalKind } from './LegalDialog'

const COPYRIGHT_YEAR = new Date().getFullYear()

/** A page of ours (`sub` names a part of it, such as a docs topic), or another site. */
interface FooterLink {
  label: string
  page?: Page
  sub?: string
  href?: string
  icon?: IconDefinition
}

const TERMINAL: FooterLink[] = [
  { label: 'Trade', page: 'trade' },
  { label: 'Markets', page: 'markets' },
  { label: 'Dashboard', page: 'dashboard' },
  { label: 'AI Agent', page: 'agent' },
]

const ROUTING: FooterLink[] = [
  { label: 'Bridge', page: 'bridge' },
  { label: 'Swap routing', page: 'docs', sub: 'swaps' },
  { label: 'Conditional orders', page: 'docs', sub: 'orders' },
  { label: 'Fees', page: 'docs', sub: 'fees' },
]

// The information pages (content/nav.ts), split into what you read and what belongs to the name and its people.
const COMMUNITY_PAGES: Page[] = ['brand-kit', 'announcements']

/** The columns. Links set by the operator (VITE_* settings) show only when filled in; nothing is invented. */
function columns(): { title: string; links: FooterLink[] }[] {
  const { docs, support, x, discord, telegram, github } = BRAND.links
  const resource = (r: (typeof RESOURCES)[number]): FooterLink => ({ label: r.label, page: r.page })
  return [
    { title: 'Terminal', links: TERMINAL },
    { title: 'Routing & Bridge', links: ROUTING },
    {
      title: 'Resources',
      links: [...RESOURCES.filter((r) => !COMMUNITY_PAGES.includes(r.page)).map(resource), ...(docs ? [{ label: 'Repository docs', href: docs }] : []), ...(support ? [{ label: 'Support', href: support }] : [])],
    },
    {
      title: 'Brand Kit & Community',
      links: [
        ...COMMUNITY_PAGES.flatMap((p) => RESOURCES.filter((r) => r.page === p).map(resource)),
        ...(x ? [{ label: 'X', href: x, icon: faXTwitter }] : []),
        ...(discord ? [{ label: 'Discord', href: discord, icon: faDiscord }] : []),
        ...(telegram ? [{ label: 'Telegram', href: telegram, icon: faTelegram }] : []),
        ...(github ? [{ label: 'GitHub', href: github, icon: faGithub }] : []),
      ],
    },
  ]
}

const link = 'inline-flex min-h-[44px] min-w-[44px] items-center gap-2 rounded-md text-[15px] text-ink/70 transition-colors hover:text-brand md:min-h-[34px]'
const small = 'inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-sm text-ink/70 transition-colors hover:text-brand'

function FooterAnchor({ item }: { item: FooterLink }) {
  if (item.page !== undefined) {
    return (
      <a href={pagePath(item.page, item.sub ?? '')} className={link}>
        {item.label}
      </a>
    )
  }
  return (
    <a href={item.href} target="_blank" rel="noopener noreferrer" className={link}>
      {item.icon && <Icon icon={item.icon} />}
      {item.label}
      <ArrowUpRight className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
    </a>
  )
}

/** A notice in a dialog, or the operator's own page when its address is set. */
function Legal({ href, onOpen, children }: { href?: string; onOpen: () => void; children: ReactNode }) {
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={small}>
      {children}
    </a>
  ) : (
    <button type="button" onClick={onOpen} className={small}>
      {children}
    </button>
  )
}

/** The brand's own wordmark, white on indigo and as wide as the page: the last thing on it. */
function GiantWordmark() {
  return (
    // On a phone the floating dock sits over the last screenful, so the band keeps room under the letters.
    <div className="bg-tactora-indigo px-4 pb-24 pt-10 sm:px-8 md:pb-12 md:pt-14" aria-hidden="true">
      <svg viewBox={`0 ${-WORDMARK_CAP - 2} ${WORDMARK_WIDTH} ${WORDMARK_CAP + 4}`} className="mx-auto block h-auto w-full max-w-[1520px] select-none text-white" fill="currentColor">
        {WORDMARK_PATHS.map((p, i) => (
          <path key={i} d={p.d} fillRule={p.evenodd ? 'evenodd' : undefined} />
        ))}
      </svg>
    </div>
  )
}

/** The footer of the landing page and the information pages (docs, API, changelog and so on); app screens have none. */
export function Footer() {
  const [legal, setLegal] = useState<LegalKind | null>(null)

  return (
    <footer className="border-t border-ink/10 bg-white text-ink dark:border-white/10 dark:bg-[#0a0b11]">
      <div className="mx-auto max-w-[1240px] px-5 pt-12 sm:px-8 lg:pt-16">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,9fr)] lg:gap-12">
          <div className="flex flex-col items-start">
            <a href={pagePath('home')} aria-label={`${BRAND.name} home`} className="inline-flex min-h-[44px] items-center rounded-full">
              <AnimatedLogo size={30} nameClassName="block" />
            </a>
            <p className="mt-3 max-w-xs text-[15px] leading-relaxed text-ink/70">A non-custodial trading terminal with AI-assisted orders, smart routing and USDC across chains.</p>
          </div>

          <nav aria-label="Footer" className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-4">
            {columns().map((c) => (
              <div key={c.title} className="min-w-0">
                <h2 className="text-sm font-semibold text-ink">{c.title}</h2>
                <ul className="mt-2 flex flex-col">
                  {c.links.map((l) => (
                    <li key={l.label}>
                      <FooterAnchor item={l} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>

        <div className="mt-10 flex flex-col gap-2 border-t border-ink/10 py-4 text-sm text-ink/60 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-6 dark:border-white/10">
          <div className="flex flex-wrap items-center gap-x-5">
            <span>
              &copy; {COPYRIGHT_YEAR} {BRAND.name}
            </span>
            <Legal onOpen={() => setLegal('risk')}>Risk notice</Legal>
            <Legal href={BRAND.links.terms} onOpen={() => setLegal('terms')}>
              Terms
            </Legal>
            <Legal href={BRAND.links.privacy} onOpen={() => setLegal('privacy')}>
              Privacy
            </Legal>
          </div>
          <button type="button" onClick={scrollToTop} className="group inline-flex min-h-[44px] items-center gap-2 self-start rounded-full text-ink/70 transition-colors hover:text-ink sm:self-auto">
            Back to top
            <span className="grid h-9 w-9 place-items-center rounded-full border border-ink/15 transition-colors group-hover:border-tactora-indigo group-hover:bg-tactora-indigo group-hover:text-white dark:border-white/15">
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            </span>
          </button>
        </div>
      </div>
      <GiantWordmark />

      <LegalDialog kind={legal} onClose={() => setLegal(null)} />
    </footer>
  )
}
