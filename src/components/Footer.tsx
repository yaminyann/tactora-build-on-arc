import { useState, type ReactNode } from 'react'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { faDiscord, faGithub, faTelegram, faXTwitter } from '@fortawesome/free-brands-svg-icons'
import {
  faArrowRight,
  faArrowRightArrowLeft,
  faArrowUp,
  faArrowUpRightFromSquare,
  faBook,
  faBookOpen,
  faBridge,
  faBullhorn,
  faChartLine,
  faClockRotateLeft,
  faCode,
  faCommentDots,
  faDroplet,
  faFileLines,
  faGaugeHigh,
  faLifeRing,
  faPalette,
  faShieldHalved,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { BRAND } from '@/brand'
import { RESOURCES } from '@/content/nav'
import { pagePath } from '@/lib/route'
import type { Page } from '@/trading/settings'
import { Icon } from './Icon'
import { LegalDialog, type LegalKind } from './LegalDialog'
import { Logo } from './Logo'

const COPYRIGHT_YEAR = new Date().getFullYear()

const RESOURCE_ICON: Partial<Record<Page, IconDefinition>> = {
  docs: faBook,
  api: faCode,
  changelog: faClockRotateLeft,
  announcements: faBullhorn,
  'brand-kit': faPalette,
}

const link = 'group inline-flex min-h-[40px] items-center gap-2.5 rounded-lg text-sm text-white/65 transition-colors hover:text-white'
const iconTone = 'text-[13px] text-white/35 transition-colors group-hover:text-tactora-periwinkle'

/** One footer link: a page of ours (a real address, so it can be opened in a new tab), another site, or a button that opens a notice. */
function FooterLink({ icon, page, href, onClick, children }: { icon: IconDefinition; page?: Page; href?: string; onClick?: () => void; children: ReactNode }) {
  const inner = (
    <>
      <Icon icon={icon} className={iconTone} />
      {children}
      {href && <Icon icon={faArrowUpRightFromSquare} className="text-[10px] text-white/0 transition-colors group-hover:text-white/50" />}
    </>
  )
  if (page !== undefined) {
    return (
      <a href={pagePath(page)} className={link}>
        {inner}
      </a>
    )
  }
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={link}>
        {inner}
      </a>
    )
  }
  return (
    <button type="button" onClick={onClick} className={link}>
      {inner}
    </button>
  )
}

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-white">{title}</h3>
      <div className="mt-2 flex flex-col">{children}</div>
    </div>
  )
}

/**
 * Footer for the landing page and the information pages (docs, API, changelog and so on). The app screens have none.
 * Social links appear only when their VITE_SOCIAL_* variable is set; GitHub always does.
 */
export function Footer() {
  const [legal, setLegal] = useState<LegalKind | null>(null)
  const socials = [
    BRAND.links.x && { label: 'X', icon: faXTwitter, href: BRAND.links.x },
    BRAND.links.discord && { label: 'Discord', icon: faDiscord, href: BRAND.links.discord },
    BRAND.links.telegram && { label: 'Telegram', icon: faTelegram, href: BRAND.links.telegram },
    BRAND.links.github && { label: 'GitHub', icon: faGithub, href: BRAND.links.github },
  ].filter(Boolean) as { label: string; icon: IconDefinition; href: string }[]
  const community = Boolean(BRAND.links.github || BRAND.links.docs || BRAND.links.support)
  const toTop = () => window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })

  return (
    <footer className="px-3 pb-28 sm:px-6 md:pb-6 lg:px-8">
      <div className="overflow-hidden rounded-[32px] bg-tactora-deep text-white dark:bg-[#10131a] dark:ring-1 dark:ring-white/[0.07]">
        <div className="grid gap-12 px-6 py-12 sm:px-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-12 lg:px-14 lg:py-16">
          <div className="flex flex-col items-start">
            <a href={pagePath('home')} className="flex min-h-[44px] items-center rounded-full" aria-label={`${BRAND.name} home`}>
              <Logo size={30} tone="dark" />
            </a>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-white/60">Non-custodial trading on Arc. Your wallet signs everything, and {BRAND.name} never holds your funds.</p>
            <a href={pagePath('trade')} className="press mt-7 inline-flex min-h-[48px] items-center gap-2.5 rounded-full bg-white px-6 text-sm font-semibold text-tactora-deep hover:bg-white/90">
              Open the terminal
              <Icon icon={faArrowRight} className="text-xs" />
            </a>
            <ul className="mt-8 flex flex-wrap gap-2.5" aria-label={`Follow ${BRAND.name}`}>
              {socials.map((s) => (
                <li key={s.label}>
                  <a
                    href={s.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`${BRAND.name} on ${s.label}`}
                    title={s.label}
                    className="press grid h-11 w-11 place-items-center rounded-full bg-white/10 text-base text-white/80 transition-colors hover:bg-white hover:text-tactora-deep"
                  >
                    <Icon icon={s.icon} />
                  </a>
                </li>
              ))}
            </ul>
          </div>
          <nav aria-label="Footer" className={`grid grid-cols-2 gap-x-6 gap-y-10 ${community ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
            <Column title="Product">
              <FooterLink icon={faChartLine} page="markets">
                Markets
              </FooterLink>
              <FooterLink icon={faArrowRightArrowLeft} page="trade">
                Trade
              </FooterLink>
              <FooterLink icon={faGaugeHigh} page="dashboard">
                Dashboard
              </FooterLink>
              <FooterLink icon={faCommentDots} page="agent">
                Agent
              </FooterLink>
              <FooterLink icon={faBridge} page="bridge">
                Bridge
              </FooterLink>
              <span className={`${link} cursor-default whitespace-nowrap`} title="Coming soon">
                <Icon icon={faDroplet} className="text-[13px] text-white/35" />
                Liquidity Hub
                <span className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold leading-none text-white">Soon</span>
              </span>
            </Column>
            <Column title="Resources">
              {RESOURCES.map((r) => (
                <FooterLink key={r.page} icon={RESOURCE_ICON[r.page] ?? faBook} page={r.page}>
                  {r.label}
                </FooterLink>
              ))}
            </Column>
            {community && (
              <Column title="Community">
                {BRAND.links.github && (
                  <FooterLink icon={faGithub} href={BRAND.links.github}>
                    Source code
                  </FooterLink>
                )}
                {BRAND.links.docs && (
                  <FooterLink icon={faBookOpen} href={BRAND.links.docs}>
                    Repository docs
                  </FooterLink>
                )}
                {BRAND.links.support && (
                  <FooterLink icon={faLifeRing} href={BRAND.links.support}>
                    Support
                  </FooterLink>
                )}
              </Column>
            )}
            <Column title="Legal">
              <FooterLink icon={faTriangleExclamation} onClick={() => setLegal('risk')}>
                Risk notice
              </FooterLink>
              <FooterLink icon={faFileLines} href={BRAND.links.terms} onClick={() => setLegal('terms')}>
                Terms
              </FooterLink>
              <FooterLink icon={faShieldHalved} href={BRAND.links.privacy} onClick={() => setLegal('privacy')}>
                Privacy
              </FooterLink>
            </Column>
          </nav>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-white/10 px-6 py-4 text-xs text-white/55 sm:px-10 lg:px-14">
          <span>
            &copy; {COPYRIGHT_YEAR} {BRAND.name}
          </span>
          <span className="order-last w-full sm:order-none sm:w-auto">The order contract is unaudited. Trading can lose all of its value.</span>
          <button type="button" onClick={toTop} className="group inline-flex min-h-[40px] items-center gap-2 rounded-full pl-2 text-white/65 transition-colors hover:text-white">
            Back to top
            <span className="grid h-8 w-8 place-items-center rounded-full bg-white/10 transition-colors group-hover:bg-white group-hover:text-tactora-deep">
              <Icon icon={faArrowUp} className="text-xs" />
            </span>
          </button>
        </div>
      </div>

      <LegalDialog kind={legal} onClose={() => setLegal(null)} />
    </footer>
  )
}
