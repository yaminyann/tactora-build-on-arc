import { useState, type ReactNode } from 'react'
import { BRAND } from '@/brand'
import { RESOURCES } from '@/content/nav'
import { useSettings, type Page } from '@/trading/settings'
import { Logo } from './Logo'
import { Modal } from './ui'

const COPYRIGHT_YEAR = new Date().getFullYear()

const link = 'inline-flex min-h-[40px] items-center text-sm text-white/65 hover:text-white'

function FooterLink({ href, children, onClick }: { href?: string; children: ReactNode; onClick?: () => void }) {
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={link}>
        {children}
      </a>
    )
  }
  return (
    <button type="button" onClick={onClick} className={link}>
      {children}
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
 * Social links appear only when their VITE_SOCIAL_* variable is set.
 */
export function Footer() {
  const { setPage } = useSettings()
  const [legal, setLegal] = useState<'risk' | 'terms' | 'privacy' | null>(null)
  const go = (p: Page) => () => {
    setPage(p)
    window.scrollTo({ top: 0 })
  }
  const socials = [
    BRAND.links.x && { label: 'X', href: BRAND.links.x },
    BRAND.links.discord && { label: 'Discord', href: BRAND.links.discord },
    BRAND.links.telegram && { label: 'Telegram', href: BRAND.links.telegram },
  ].filter(Boolean) as { label: string; href: string }[]

  return (
    <footer className="px-3 pb-28 sm:px-6 md:pb-6 lg:px-8">
      <div className="relative overflow-hidden rounded-[32px] bg-[#0b0919] text-white dark:bg-[#10131a] dark:ring-1 dark:ring-white/[0.07]">
        <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-tactora-indigo/25 blur-3xl dark:bg-tactora-periwinkle/15" aria-hidden="true" />
        <div className="relative grid gap-10 px-6 py-12 sm:px-10 lg:grid-cols-[1.2fr_2.8fr] lg:px-14">
          <div>
            <button onClick={go('home')} className="flex min-h-[44px] items-center rounded-full" aria-label={`${BRAND.name} home`}>
              <Logo size={30} tone="dark" />
            </button>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-white/60">
              Non-custodial trading on Arc. Your wallet signs everything, and {BRAND.name} never holds your funds.
            </p>
            <button onClick={go('trade')} className="press mt-6 inline-flex min-h-[48px] items-center rounded-full bg-white px-6 text-sm font-semibold text-[#0b0919] hover:bg-white/90">
              Open the terminal
            </button>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-4">
            <Column title="Product">
              <FooterLink onClick={go('markets')}>Markets</FooterLink>
              <FooterLink onClick={go('trade')}>Trade</FooterLink>
              <FooterLink onClick={go('dashboard')}>Dashboard</FooterLink>
              <FooterLink onClick={go('agent')}>Agent</FooterLink>
              <FooterLink onClick={go('bridge')}>Bridge</FooterLink>
              <span className={`${link} gap-2 cursor-default`}>
                Liquidity Hub <span className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold leading-none text-white">Soon</span>
              </span>
            </Column>
            <Column title="Resources">
              {RESOURCES.map((r) => (
                <FooterLink key={r.page} onClick={go(r.page)}>
                  {r.label}
                </FooterLink>
              ))}
            </Column>
            <Column title="Community">
              <FooterLink href={BRAND.links.github}>Source code</FooterLink>
              <FooterLink href={BRAND.links.docs}>Repository docs</FooterLink>
              {BRAND.links.support && <FooterLink href={BRAND.links.support}>Support</FooterLink>}
              {socials.map((x) => (
                <FooterLink key={x.label} href={x.href}>
                  {x.label}
                </FooterLink>
              ))}
            </Column>
            <Column title="Legal">
              <FooterLink onClick={() => setLegal('risk')}>Risk notice</FooterLink>
              <FooterLink href={BRAND.links.terms} onClick={() => setLegal('terms')}>
                Terms
              </FooterLink>
              <FooterLink href={BRAND.links.privacy} onClick={() => setLegal('privacy')}>
                Privacy
              </FooterLink>
            </Column>
          </div>
        </div>
        <div className="relative flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-white/10 px-6 py-5 text-xs text-white/50 sm:px-10 lg:px-14">
          <span>&copy; {COPYRIGHT_YEAR} {BRAND.name}</span>
          <span>The order contract is unaudited. Trading can lose all of its value.</span>
        </div>
      </div>

      <Modal open={legal !== null} onClose={() => setLegal(null)} title={legal === 'terms' ? 'Terms of use' : legal === 'privacy' ? 'Privacy' : 'Risk notice'} wide>
        <div className="space-y-3 text-sm">
          {legal === 'risk' && (
            <>
              <p>Trading digital assets can lose all of its value. Prices move fast, and orders can fill at worse prices than expected.</p>
              <ul className="list-disc space-y-1.5 pl-5 text-mute">
                <li>The order contract is unaudited software on a young chain. Funds escrowed in it can be lost to bugs.</li>
                <li>Stop-loss and trailing orders follow a price oracle that can lag the market. A triggered order is not guaranteed to fill.</li>
                <li>Orders run only when a keeper submits them. If no keeper runs, nothing happens until one does.</li>
                <li>Tokens in the list can be routed, which is not an endorsement. Anyone can create a token, and many are worthless or hostile.</li>
                <li>The Agent turns text into transactions. Read each confirmation, and set limits you can afford to lose.</li>
                <li>Testnet assets have no value, and testnet prices are not market prices.</li>
              </ul>
            </>
          )}
          {legal === 'terms' && (
            <>
              <p>
                {BRAND.name} is software that helps you send transactions from your own wallet. It does not hold your keys or your funds, and it is not a broker, an exchange or an adviser.
              </p>
              <p>You are responsible for your transactions, for obeying the laws that apply to you, and for the tokens you choose to trade. The software is provided as is, without warranty.</p>
              <p className="rounded-2xl bg-raised p-3 text-xs">This is a plain-language placeholder. Have a lawyer replace it, then set VITE_TERMS_URL so this link opens your real terms.</p>
            </>
          )}
          {legal === 'privacy' && (
            <>
              <p>The app stores your settings and recent swap hashes in your browser only. It reads public blockchain data for your wallet address.</p>
              <p>Quote requests, token lists and chart data go through this site's backend and on to KyberSwap, Coinbase market data and the RPC provider. They see your IP address and the request.</p>
              <p className="rounded-2xl bg-raised p-3 text-xs">This is a plain-language placeholder. Have a lawyer replace it, then set VITE_PRIVACY_URL so this link opens your real policy.</p>
            </>
          )}
        </div>
      </Modal>
    </footer>
  )
}
