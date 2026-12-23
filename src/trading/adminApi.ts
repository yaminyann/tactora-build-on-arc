/**
 * Typed reads for the admin panel. Every list is paged by the server (the panel asks for `page` and `limit` and gets that slice and the
 * total), and nothing here ever carries a key or the text of a conversation: the backend does not send them.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { adminCall } from './platform'

export interface Paged<T> {
  rows: T[]
  page: number
  limit: number
  total: number
  pages: number
}

export function useAdminGet<T>(token: string, path: string, opts: { refetchMs?: number; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['admin', token, path],
    enabled: Boolean(token) && opts.enabled !== false,
    refetchInterval: opts.refetchMs,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: () => adminCall<T>(token, path),
  })
}

export interface Problem {
  id: string
  severity: 'error' | 'warn'
  message: string
}

export interface UsageRow {
  provider: string
  model: string
  calls: number
  failures: number
  lastError: string | null
  avgMs: number | null
  tokensIn: number
  tokensOut: number
  costUsd: number | null
  lastAt: number
}

export interface WorkerLike {
  enabled?: boolean
  running?: boolean
  paused?: boolean
  worker?: boolean
  leader?: boolean
  lastError?: string | null
  balanceUsdc?: number
  executed?: number
  openOrders?: number
  openDcas?: number
  backedOff?: number
  lastTick?: number | null
  heartbeatAgeSec?: number | null
  cursor?: string | null
  head?: string | null
  lagBlocks?: number | null
  indexedEvents?: number
  lastRunAt?: number | null
  contract?: string | null
}

export interface OverviewDto {
  now: number
  uptimeSeconds: number
  health: { ok: boolean; problems: Problem[] }
  runtime: { rssMb: number; heapMb: number; lagMs: number; lagMaxMs: number; pid: number }
  http: { requests: number; rateLimited: number; cacheHits: number; cacheMisses: number; upstreamErrors: number }
  streams: { active: number }
  llm: {
    enabled: boolean
    mode: 'single' | 'fallback'
    primary: { provider: string; model: string } | null
    fallback: { provider: string; model: string } | null
    gate: { running: number; queued: number; max: number }
    budgetLeft: number
    usage: { day: string; rows: UsageRow[] }
    providers: { id: string; label: string; ready: boolean }[]
  }
  voice: { enabled: boolean; keyPresent: boolean; switchedOn: boolean; provider: string | null; model: string | null; maxSeconds: number | null; dailyLeft: number; last24h: { total: number; failed: number; avgMs: number | null } | null }
  chat: { messages: number; wallets: number; today: number; voice: number } | null
  events: { byKind: Record<string, { total: number; failed: number; avgMs: number | null }>; wallets: number } | null
  system: {
    distributed: boolean
    redis: { configured: boolean; ok: boolean; error: string | null } | null
    database: { kind: string; ok: boolean; error: string | null } | null
    gateway: { id: string; configured: boolean; breaker: string; consecutiveFailures?: number }[]
    networks: Record<string, { label: string; chainId: number; contract: string | null; keeper?: WorkerLike; indexer?: WorkerLike }>
  }
  rpc: { failovers: number; endpoints: { url: string; requests: number; limited: number; resting: boolean }[] }[]
  logs: { size: number; counts: { info: number; warn: number; error: number } }
  sources: { id: string; calls: number; failures: number; rateLimited: number }[]
  passkey: { total: number; failed: number } | null
}

export interface SelfTestDto {
  at: number
  ok: boolean
  checks: { id: string; name: string; ok: boolean; skipped: boolean; ms: number; detail: string }[]
}

export interface EventDto {
  id: string
  at: number
  kind: 'chat' | 'voice' | 'test' | 'admin' | 'error' | 'wallet'
  wallet: string | null
  ok: boolean
  ms: number | null
  provider: string | null
  model: string | null
  stream: boolean
  lang: string | null
  tokensIn: number | null
  tokensOut: number | null
  detail: string | null
}

export interface EventStatsDto {
  hours: number
  byKind: Record<string, { total: number; failed: number; avgMs: number | null }>
  models: { provider: string; model: string; calls: number; failures: number; avgMs: number | null; tokensIn: number; tokensOut: number; costUsd: number | null }[]
  wallets: number
}

export interface ThreadDto {
  wallet: string
  messages: number
  voice: number
  firstAt: number
  lastAt: number
}

export interface LogDto {
  id: number
  at: number
  level: 'info' | 'warn' | 'error'
  source: string
  message: string
}

export interface LogPageDto extends Paged<LogDto> {
  sources: string[]
  counts: { info: number; warn: number; error: number }
  buffered: number
}

export interface CatalogModelDto {
  id: string
  name: string
  context: number
  inPerM: number
  outPerM: number
  free: boolean
  json: boolean
  reasoning: boolean
  per1000: number
}

export interface CatalogDto extends Paged<CatalogModelDto> {
  kind: 'catalog'
  provider: string
  suggested: { model: CatalogModelDto; reasons: string[] }[]
  fetchedAt: number | null
  keyReady: boolean
  totalAll: number
}

export interface PresetsDto {
  kind: 'presets'
  provider: string
  presets: { id: string; name: string; cost: string }[]
  note: string
}

export interface VoiceDto {
  enabled: boolean
  keyPresent: boolean
  switchedOn: boolean
  provider: string | null
  model: string | null
  maxSeconds: number | null
  dailyCalls: number | null
  dailyLeft: number
  last24h: { total: number; failed: number; avgMs: number | null } | null
  updatedAt: number
}

export interface ModelTestDto {
  ok: boolean
  ms: number
  firstWordMs: number | null
  error: string | null
  command: string | null
  reply: string | null
  tokensIn: number | null
  tokensOut: number | null
}

export interface UserRowDto {
  address: string
  orders: number
  filled: number
  dcaPlans: number
  dcaRuns: number
  swaps: number
  volumeUnits: string
  firstSeen: number
  lastSeen: number
}

export type WalletKindDto = 'passkey' | 'injected' | 'walletconnect' | 'coinbase' | 'other' | 'unknown'
export const WALLET_LABEL: Record<WalletKindDto, string> = { passkey: 'Passkey wallet', injected: 'Browser wallet', walletconnect: 'WalletConnect', coinbase: 'Coinbase Wallet', other: 'Other', unknown: 'Unknown' }

/** One wallet in the admin list. `traded` is false for a wallet that only connected to the app. */
export interface ListedUserDto extends UserRowDto {
  kind: WalletKindDto
  traded: boolean
}

/** Traders and connected wallets, one per address. Connections are reported by the app, trades are read from the chain. */
export interface WalletCountsDto {
  all: number
  traded: number
  connectedOnly: number
  active7d: number
  byKind: Record<WalletKindDto, { all: number; traded: number; active7d: number }>
}

export interface UsersPageDto extends Paged<ListedUserDto> {
  usersTotal: number
  active7d: number
  new7d: number
  sort: string
  wallets: WalletCountsDto
}

/** GET /admin/user: one wallet as the indexer and the agent logs know it. The agent part is counts and times only. */
export interface UserDetailDto {
  address: string
  chainId: number
  profile: UserRowDto | null
  stats: {
    orders: { created: number; filled: number; cancelled: number; expired: number; open: number; byType: Record<string, number> }
    dca: { plans: number; runs: number; active: number }
    swaps: { count: number; valued: number }
    volumeUnits: { total: string; orders: string; dca: string; swaps: string }
    days: { date: string; orderUnits: string; dcaUnits: string; swapUnits: string; totalUnits: string; trades: number }[]
    recent: { kind: 'order_created' | 'order_filled' | 'dca_created' | 'dca_run' | 'swap'; owner: string | null; txHash: string; time: number; usdcUnits: string | null }[]
  }
  chat: { messages: number; voice: number; firstAt: number | null; lastAt: number | null } | null
  agent: { total: number; failed: number; byKind: Record<string, number>; avgMs: number | null; lastAt: number | null } | null
  /** Which kind of wallet this address connects with, when the app has reported it. */
  connection: { kind: WalletKindDto; firstSeen: number; lastSeen: number } | null
}

export type StrategyStatusDto = 'draft' | 'pending' | 'active' | 'paused' | 'completed' | 'cancelled'

/** One saved strategy as the admin sees it: a sentence built from its rules, never the name the trader typed. */
export interface AdminStrategyRowDto {
  id: string
  wallet: string
  walletKind: WalletKindDto
  status: StrategyStatusDto
  what: string
  action: string
  source: string
  template: string | null
  budgetUsdc: number | null
  orders: number
  dcas: number
  txHashes: string[]
  createdAt: number
  updatedAt: number
  deleted: boolean
}

export interface AdminStrategyWalletDto {
  wallet: string
  walletKind: WalletKindDto
  total: number
  active: number
  paused: number
  completed: number
  other: number
  updatedAt: number
}

export interface AdminStrategyEventDto {
  id: string
  at: number
  wallet: string
  strategyId: string
  what: string
  kind: string
  message: string
  txHashes: string[]
}

/** GET /admin/strategies: the Strategy Builder on one network. */
export interface AdminStrategiesDto {
  chainId: number
  totals: { strategies: number; wallets: number; deleted: number; logs: number; truncated: boolean }
  byStatus: Record<StrategyStatusDto, number>
  bySource: Record<string, number>
  byAction: Record<string, number>
  byTemplate: { id: string; name: string; total: number; active: number }[]
  byWalletKind: { kind: WalletKindDto; wallets: number; strategies: number }[]
  wallets: AdminStrategyWalletDto[]
  list: { rows: AdminStrategyRowDto[]; page: number; pages: number; total: number }
  history: { rows: AdminStrategyEventDto[]; page: number; pages: number; total: number }
}

/** "12s ago", "5m ago", "3h ago", "2d ago". */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '-'
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export const fmtMs = (ms: number | null | undefined) => (ms === null || ms === undefined ? '-' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`)

/** Dollars for model costs: four decimals under a cent so a tiny cost never shows as zero. */
export const fmtCost = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : n === 0 ? 'free' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`)

export function fmtDuration(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m ${seconds % 60}s`
}

export const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
