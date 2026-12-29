/**
 * "More": the information pages, the chain's explorer and the source in one menu, with the notices and social links under
 * them. The header draws it as a two-column drop-down (NavigationMenu); the tablet menu and the phone's More sheet draw
 * the same list as tiles. Liquidity Hub is listed as Soon and is not a link, because nothing is live behind it yet.
 */
import { useState } from 'react'
import * as Nav from '@radix-ui/react-navigation-menu'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { faDiscord, faGithub, faTelegram, faXTwitter } from '@fortawesome/free-brands-svg-icons'
import { ArrowUpRight, Blocks, BookOpen, Braces, ChevronDown, Droplets, FileCode2, History, Megaphone, Palette, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { BRAND } from '@/brand'
import { RESOURCES } from '@/content/nav'
import { pagePath } from '@/lib/route'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { explorerBase, NETWORKS } from '@/trading/networks'
import { useSettings, type Page } from '@/trading/settings'
import { Icon } from './Icon'
import { LegalDialog, type LegalKind } from './LegalDialog'
import { Badge } from './ui'

const PAGE_ICONS: Partial<Record<Page, LucideIcon>> = { docs: BookOpen, api: Braces, changelog: History, announcements: Megaphone, 'brand-kit': Palette }

interface Item {
  label: string
  hint: string
  icon: LucideIcon
  page?: Page
  href?: string
}

function useItems(): Item[] {
  const network = NETWORKS.arc
  const pages: Item[] = RESOURCES.map((r) => ({ label: r.label, hint: r.hint, page: r.page, icon: PAGE_ICONS[r.page] ?? BookOpen }))
  const explorer = explorerBase(network.chainId)
  const outside: Item[] = [
    ...(explorer ? [{ label: 'Arc explorer', hint: 'Blocks and transactions', icon: Blocks, href: explorer }] : []),
    ...(network.ordersAddress ? [{ label: 'Order contract', hint: 'Its code and calls on chain', icon: FileCode2, href: buildAddressExplorerUrl(network.chainId, network.ordersAddress) }] : []),
  ]
  return [...pages, ...outside]
}

const socials = () =>
  [
    BRAND.links.x && { label: 'X', icon: faXTwitter, href: BRAND.links.x },
    BRAND.links.discord && { label: 'Discord', icon: faDiscord, href: BRAND.links.discord },
    BRAND.links.telegram && { label: 'Telegram', icon: faTelegram, href: BRAND.links.telegram },
    BRAND.links.github && { label: 'GitHub', icon: faGithub, href: BRAND.links.github },
  ].filter(Boolean) as { label: string; icon: IconDefinition; href: string }[]

function ItemBody({ item }: { item: Item }) {
  const Glyph = item.icon
  return (
    <>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-raised text-ink">
        <Glyph className="h-[18px] w-[18px]" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1 text-[13px] font-semibold">
          {item.label}
          {item.href && <ArrowUpRight className="h-3 w-3 text-mute" aria-hidden="true" />}
        </span>
        <span className="block truncate text-xs text-mute">{item.hint}</span>
      </span>
    </>
  )
}

function HubRow({ className }: { className?: string }) {
  return (
    <div aria-disabled="true" className={clsx('flex items-center gap-3 rounded-2xl px-3 py-2.5', className)}>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-raised text-mute">
        <Droplets className="h-[18px] w-[18px]" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-[13px] font-semibold">
          Liquidity Hub <Badge tone="accent">Soon</Badge>
        </span>
        <span className="block truncate text-xs text-mute">Not live yet</span>
      </span>
    </div>
  )
}

/** Risk notice, terms and privacy, with the social links at the end. */
export function LegalRow({ onOpen, className }: { onOpen: (kind: LegalKind) => void; className?: string }) {
  const link = 'rounded-md text-xs font-medium text-mute hover:text-ink'
  return (
    <div className={clsx('flex flex-wrap items-center justify-between gap-x-4 gap-y-2', className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" className={link} onClick={() => onOpen('risk')}>
          Risk notice
        </button>
        {BRAND.links.terms ? (
          <a className={link} href={BRAND.links.terms} target="_blank" rel="noopener noreferrer">
            Terms
          </a>
        ) : (
          <button type="button" className={link} onClick={() => onOpen('terms')}>
            Terms
          </button>
        )}
        {BRAND.links.privacy ? (
          <a className={link} href={BRAND.links.privacy} target="_blank" rel="noopener noreferrer">
            Privacy
          </a>
        ) : (
          <button type="button" className={link} onClick={() => onOpen('privacy')}>
            Privacy
          </button>
        )}
      </div>
      <ul className="flex items-center gap-1" aria-label={`${BRAND.name} elsewhere`}>
        {socials().map((s) => (
          <li key={s.label}>
            <a href={s.href} target="_blank" rel="noopener noreferrer" aria-label={`${BRAND.name} on ${s.label}`} title={s.label} className="press grid h-8 w-8 place-items-center rounded-full text-sm text-mute hover:bg-raised hover:text-ink">
              <Icon icon={s.icon} />
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The header's drop-down, from lg up. */
export function MoreMenu() {
  const { page } = useSettings()
  const items = useItems()
  const [legal, setLegal] = useState<LegalKind | null>(null)
  const active = RESOURCES.some((r) => r.page === page)
  return (
    <>
      <Nav.Root className="relative hidden lg:block" delayDuration={120}>
        <Nav.List>
          <Nav.Item>
            <Nav.Trigger className={clsx('group inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold xl:px-3', active ? 'bg-panel text-ink shadow-card' : 'text-mute hover:bg-panel/60 hover:text-ink data-[state=open]:bg-panel/60 data-[state=open]:text-ink')}>
              More
              <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
            </Nav.Trigger>
            <Nav.Content className="anim-pop absolute left-[-9rem] top-[calc(100%+10px)] z-50 w-[36rem] rounded-[26px] border border-line bg-panel p-2.5 text-ink shadow-hard-lg">
              <ul className="grid grid-cols-2 gap-1">
                {items.map((item) => (
                  <li key={item.label}>
                    <Nav.Link asChild active={item.page === page}>
                      <a
                        href={item.href ?? pagePath(item.page!)}
                        {...(item.href ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                        className={clsx('flex items-center gap-3 rounded-2xl px-3 py-2.5 hover:bg-raised/70', item.page === page && 'bg-raised/70')}
                      >
                        <ItemBody item={item} />
                      </a>
                    </Nav.Link>
                  </li>
                ))}
                <li>
                  <HubRow />
                </li>
              </ul>
              <LegalRow onOpen={setLegal} className="mt-2 border-t border-line px-3 pt-2.5" />
            </Nav.Content>
          </Nav.Item>
        </Nav.List>
      </Nav.Root>
      <LegalDialog kind={legal} onClose={() => setLegal(null)} />
    </>
  )
}

/** The same list as tiles, for the tablet menu and the phone's More sheet. `onPick` closes whatever holds it. */
export function MoreTiles({ onPick, onLegal }: { onPick: (page: Page) => void; onLegal: (kind: LegalKind) => void }) {
  const { page } = useSettings()
  const items = useItems()
  const tile = 'flex min-h-[56px] items-center gap-3 rounded-2xl px-3 py-2 text-left hover:bg-raised'
  return (
    <div>
      <ul className="grid grid-cols-1 gap-1 min-[400px]:grid-cols-2">
        {items.map((item) => (
          <li key={item.label}>
            {item.page ? (
              <button type="button" onClick={() => onPick(item.page!)} aria-current={page === item.page ? 'page' : undefined} className={clsx(tile, 'w-full', page === item.page && 'bg-raised')}>
                <ItemBody item={item} />
              </button>
            ) : (
              <a href={item.href} target="_blank" rel="noopener noreferrer" className={tile}>
                <ItemBody item={item} />
              </a>
            )}
          </li>
        ))}
        <li>
          <HubRow className="min-h-[56px]" />
        </li>
      </ul>
      <LegalRow onOpen={onLegal} className="mt-2 border-t border-line px-3 pt-3" />
    </div>
  )
}
