import {
  TokenAAVE,
  TokenADA,
  TokenARB,
  TokenAVAX,
  TokenBNB,
  TokenBTC,
  TokenDOGE,
  TokenDOT,
  TokenETH,
  TokenEURC,
  TokenLINK,
  TokenLTC,
  TokenSOL,
  TokenUNI,
  TokenUSDC,
  TokenUSDT,
  TokenXRP,
} from '@web3icons/react'
import type { TokenInfo } from '@/trading/networks'

type Icon = typeof TokenUSDC

/** Logos from the @web3icons package. Test tokens (tBTC, tETH, tSOL) wear the logo of the asset they imitate. */
const ICONS: Record<string, Icon> = {
  USDC: TokenUSDC,
  EURC: TokenEURC,
  USDT: TokenUSDT,
  BTC: TokenBTC,
  cirBTC: TokenBTC,
  tBTC: TokenBTC,
  ETH: TokenETH,
  WETH: TokenETH,
  tETH: TokenETH,
  SOL: TokenSOL,
  tSOL: TokenSOL,
  LINK: TokenLINK,
  AVAX: TokenAVAX,
  DOGE: TokenDOGE,
  XRP: TokenXRP,
  ADA: TokenADA,
  BNB: TokenBNB,
  LTC: TokenLTC,
  DOT: TokenDOT,
  UNI: TokenUNI,
  AAVE: TokenAAVE,
  ARB: TokenARB,
}

/** Logos whose branded artwork is white and would vanish on a white card: they are drawn on their dark disc instead. */
const ON_DISC = new Set(['XRP'])

export function TokenBase({ token, size = 22 }: { token: Pick<TokenInfo, 'symbol'> & { logoURI?: string }; size?: number }) {
  const Known = ICONS[token.symbol]
  if (Known) return <Known variant={ON_DISC.has(token.symbol) ? 'background' : 'branded'} size={size} />
  if (token.logoURI) {
    return <img src={token.logoURI} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" className="rounded-full border border-line bg-raised" style={{ width: size, height: size }} onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
  }
  return (
    <span className="grid place-items-center rounded-full border border-line bg-raised text-[10px] font-semibold" style={{ width: size, height: size }}>
      {token.symbol.slice(0, 2)}
    </span>
  )
}
