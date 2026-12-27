export function shortAddr(a: string): string {
  return `${a.slice(0, 6)}...${a.slice(-4)}`
}

export function fmtUsd(n: number, fraction = 2): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: fraction, minimumFractionDigits: fraction }).format(n)
}

export function fmtNum(n: number, fraction = 2): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: fraction }).format(n)
}

export function fmtPct(n: number, fraction = 2): string {
  const s = (n * 100).toFixed(fraction)
  return `${n > 0 ? '+' : ''}${s}%`
}

/** Set from Settings > Display. Read at format time, so tables pick it up on their next refresh. */
export const timePrefs: { hour12: boolean; utc: boolean } = { hour12: false, utc: false }

export function fmtDateTime(unixSeconds: number): string {
  if (!unixSeconds) return '-'
  const stamp = new Date(unixSeconds * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: timePrefs.hour12, timeZone: timePrefs.utc ? 'UTC' : undefined })
  return timePrefs.utc ? `${stamp} UTC` : stamp
}

export function fmtDuration(seconds: number): string {
  if (seconds <= 0) return 'now'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${Math.max(1, m)}m`
}

export function priceFmt(n: number): string {
  if (n >= 1000) return fmtNum(n, 2)
  if (n >= 1) return fmtNum(n, 4)
  // Below one, keep four significant digits so 0.0001462 does not collapse to 0.000146 or 0.
  return new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 10 }).format(n)
}

/** Compact USD amount: 9,697,663 becomes $9.70M. A dash for nothing to show. */
export function compactUsd(n: number | null | undefined): string {
  if (!n || !(n > 0)) return '-'
  if (n < 0.01) return '<$0.01'
  return '$' + new Intl.NumberFormat('en-US', { notation: n >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: n >= 100 && n < 10_000 ? 0 : 2 }).format(n)
}

/** A token amount in a narrow column: four figures at most, large ones as 1.23M. */
export function compactAmount(n: number): string {
  if (!(n > 0)) return '0'
  return new Intl.NumberFormat('en-US', { notation: n >= 10_000 ? 'compact' : 'standard', maximumSignificantDigits: 4 }).format(n)
}

/** How long ago, for a list of trades: 12s, 3m, 5h, 2d. */
export function fmtAgo(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** A DEX id from the data sources ("uniswap", "uniswap-v4") written the way people write it. */
export function dexName(id: string): string {
  const known: Record<string, string> = { pancakeswap: 'PancakeSwap', sushiswap: 'SushiSwap' }
  return id
    .split(/[-_]/)
    .map((w) => known[w.toLowerCase()] ?? (/^v\d+$/i.test(w) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
}
