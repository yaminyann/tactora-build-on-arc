/*
 * The public HTTP API of the Tactora backend, written from docs/backend-api.md. Request shapes, limits and error codes are the
 * real ones; every response body here is shortened and uses sample values (addresses and amounts are examples, not live data).
 */

export interface Param {
  name: string
  type: string
  required: boolean
  note: string
}

export interface Endpoint {
  id: string
  method: 'GET' | 'POST'
  path: string
  group: 'Status' | 'Quotes' | 'Market data' | 'Agent'
  summary: string
  params?: Param[]
  body?: Param[]
  request: string
  response: string
  notes?: string[]
}

export const API_BASE = 'https://tactora.xyz/api'

export const ENDPOINTS: Endpoint[] = [
  {
    id: 'health',
    method: 'GET',
    path: '/health',
    group: 'Status',
    summary: 'Provider and keeper status, which the app uses to decide what to show.',
    request: `curl ${API_BASE}/health`,
    response: `{
  "ok": true,
  "zeroEx": { "configured": true, "chains": [5042] },
  "keeper": { "enabled": true, "running": true, "network": "arc", "openOrders": 0, "openDcas": 0 },
  "agentChat": { "enabled": true },
  "platformFee": { "bps": 30 }
}`,
    notes: ['`platformFee` is `null` when no swap fee is set. The public response leaves out the keeper address and replaces raw keeper errors with a generic message.'],
  },
  {
    id: 'price',
    method: 'GET',
    path: '/price',
    group: 'Quotes',
    summary: 'An indicative price for a swap. No transaction is returned.',
    params: [
      { name: 'chainId', type: 'integer', required: true, note: '5042, Arc mainnet. Other chains return CHAIN_NOT_SUPPORTED.' },
      { name: 'sellToken', type: 'address', required: true, note: 'Token you sell. Must differ from buyToken.' },
      { name: 'buyToken', type: 'address', required: true, note: 'Token you buy.' },
      { name: 'sellAmount', type: 'integer', required: true, note: 'Positive integer in the sell token base units.' },
      { name: 'taker', type: 'address', required: true, note: 'The address that will hold the sell token.' },
      { name: 'slippageBps', type: 'integer', required: false, note: '0 to 1000, default 50.' },
    ],
    request: `curl "${API_BASE}/price?chainId=5042&sellToken=0x...&buyToken=0x...&sellAmount=1000000&taker=0x..."`,
    response: `{
  "liquidityAvailable": true,
  "sellAmount": "1000000",
  "buyAmount": "412908",
  "minBuyAmount": "410843",
  "provider": "kyber",
  "route": [{ "source": "Uniswap_V3", "proportionBps": "10000" }],
  "alternatives": [{ "provider": "kyber", "buyAmount": "412908" }],
  "simulation": "skipped"
}`,
    notes: [
      'The gateway asks every configured provider at once and ranks by the guaranteed output, `minBuyAmount`, minus gas when the buy token is USDC.',
      'When no route has liquidity the body is `{ "liquidityAvailable": false }` with no amounts. Show "no route", never an estimate.',
      'Responses are cached for a few seconds per pair and amount, and the `x-cache` header says `hit` or `miss`.',
    ],
  },
  {
    id: 'quote',
    method: 'GET',
    path: '/quote',
    group: 'Quotes',
    summary: 'A firm quote with the transaction to sign. Same parameters as /price.',
    params: [{ name: '(same as /price)', type: '', required: true, note: 'chainId, sellToken, buyToken, sellAmount, taker, slippageBps.' }],
    request: `curl "${API_BASE}/quote?chainId=5042&sellToken=0x...&buyToken=0x...&sellAmount=1000000&taker=0x..."`,
    response: `{
  "liquidityAvailable": true,
  "buyAmount": "412908",
  "minBuyAmount": "410843",
  "provider": "kyber",
  "issues": { "allowance": { "actual": "0", "spender": "0x..." } },
  "transaction": { "to": "0x...", "data": "0x...", "value": "0", "gas": "180000" },
  "simulation": "ok"
}`,
    notes: [
      '`/quote` is never cached, because it returns executable calldata.',
      'Before the wallet signs, the app decodes the transaction and refuses it unless it matches the request and names a known router.',
      'The call is checked with a dry run from the taker. `simulation` is `ok`, `failed` or `skipped` (skipped when the allowance is too low).',
    ],
  },
  {
    id: 'tokens',
    method: 'GET',
    path: '/tokens',
    group: 'Quotes',
    summary: 'The tradable token list behind the swap picker.',
    params: [{ name: 'chainId', type: 'integer', required: true, note: 'For example 5042. Chains without a registry return an empty list.' }],
    request: `curl "${API_BASE}/tokens?chainId=5042"`,
    response: `{
  "tokens": [
    { "address": "0x...", "symbol": "EURC", "name": "EURC", "decimals": 6, "logoURI": "(image address)" }
  ]
}`,
    notes: ['Only whitelisted tokens that are not flagged as honeypot or fee on transfer are listed. Being listed means a route exists, not that the token is safe.'],
  },
  {
    id: 'market-token',
    method: 'GET',
    path: '/market/token',
    group: 'Market data',
    summary: 'Price, 24 hour change, volume, liquidity and the best pool for one token.',
    params: [
      { name: 'chainId', type: 'integer', required: true, note: 'The chain of the token.' },
      { name: 'token', type: 'address', required: true, note: 'Token contract address.' },
    ],
    request: `curl "${API_BASE}/market/token?chainId=5042&token=0x..."`,
    response: `{
  "market": {
    "pair": "0x...",
    "dex": "uniswap",
    "priceUsd": 1.0003,
    "change24hPct": 0.12,
    "volume24hUsd": 184200,
    "liquidityUsd": 920400
  }
}`,
    notes: ['`market` is `null` when there is no liquid pool, or with `"reason": "unsupported_chain"` for any chain but Arc.', 'Free sources, no key: DexScreener for the pool and price, GeckoTerminal for candles.'],
  },
  {
    id: 'market-candles',
    method: 'GET',
    path: '/market/candles',
    group: 'Market data',
    summary: 'Candles for a token chart.',
    params: [
      { name: 'chainId', type: 'integer', required: true, note: 'The chain of the token.' },
      { name: 'token', type: 'address', required: true, note: 'Token contract address.' },
      { name: 'tf', type: 'string', required: false, note: '1m, 5m, 15m, 1h, 4h, 1D or 1W.' },
    ],
    request: `curl "${API_BASE}/market/candles?chainId=5042&token=0x...&tf=1h"`,
    response: `{
  "market": { "pair": "0x...", "priceUsd": 1.001 },
  "candles": [{ "time": 1766188800, "open": 1.0, "high": 1.002, "low": 0.999, "close": 1.001, "volume": 5120 }],
  "stale": false,
  "source": "geckoterminal",
  "day": { "high": 1.004, "low": 0.996 }
}`,
    notes: ['`day` is the 24 hour range from hourly candles, or `null` while it is not known.', '`stale: true` means cached candles were served because the upstream budget or the upstream itself was unavailable.', '`{ "market": null, "candles": [], "reason": "no_pool" }` means there is nothing to chart.', 'The endpoint answers `503 CHART_BUSY` with `retry-after` when the data source limit is used up and nothing is cached yet.'],
  },
  {
    id: 'agent-chat',
    method: 'POST',
    path: '/agent-chat',
    group: 'Agent',
    summary: 'Optional. Turns a sentence into one command line that has already passed the strict parser.',
    body: [
      { name: 'text', type: 'string', required: true, note: '1 to 300 characters.' },
      { name: 'tokens', type: 'string[]', required: true, note: 'Token symbols, at most 80.' },
      { name: 'quote', type: 'string', required: true, note: 'The quote token symbol.' },
    ],
    request: `curl -X POST ${API_BASE}/agent-chat \\
  -H "content-type: application/json" \\
  -d '{"text":"buy 100 dollars of eth when it hits 3100","tokens":["WETH","cirBTC"],"quote":"USDC"}'`,
    response: `{
  "reply": "I read that as a limit buy.",
  "command": "limit buy WETH 100 USDC at 3100"
}`,
    notes: [
      'The command is only a proposal. The app still reads it back and your wallet still signs.',
      'The endpoint answers `503 AGENT_CHAT_DISABLED` when no chat model is configured, and `429 AGENT_CHAT_BUDGET` when the day\u2019s budget is used.',
      'The request body is limited to 4 KB.',
    ],
  },
]

export const OTHER_ROUTES: { method: string; path: string; note: string }[] = [
  { method: 'GET', path: '/market/top', note: 'Busiest Arc markets with at least $1,000 of liquidity, stablecoins left out.' },
  { method: 'GET', path: '/market/board', note: 'The Markets page board: pools with price, change, volume and liquidity.' },
  { method: 'GET', path: '/market/sparks', note: 'The 24 hour line, high and low of every listed market, and the ones still being read.' },
  { method: 'GET', path: '/market/activity', note: 'Whole-chain 24 hour spot volume, with its source and coverage.' },
  { method: 'GET', path: '/history', note: 'Contract events for an address, from the indexer. See the indexer notes in the repository.' },
  { method: 'GET', path: '/activity', note: 'Paged trade and fee log for a signed-in wallet.' },
  { method: 'GET', path: '/pnl', note: 'Profit and loss at average cost for a signed-in wallet. Never estimated.' },
  { method: 'GET', path: '/relay/status', note: 'Whether the gasless relayer is on and its remaining daily room.' },
  { method: 'POST', path: '/relay/submit', note: 'Submit a signed create or cancel request for the relayer to send.' },
]

export const RATE_LIMITS: [string, string][] = [
  ['/price', '90'],
  ['/quote', '20'],
  ['/agent-chat', '12'],
  ['Everything else', '240'],
]

export const ERROR_CODES: [string, string, string][] = [
  ['INPUT_INVALID', '400', 'A parameter failed validation.'],
  ['CHAIN_NOT_SUPPORTED', '400', 'The server is not set up for that chain.'],
  ['ORIGIN_NOT_ALLOWED', '403', 'The request came from a site that is not allowed. This stops casual use from other sites; it is not authentication.'],
  ['NOT_FOUND', '404', 'Unknown route.'],
  ['METHOD_NOT_ALLOWED', '405', 'Wrong HTTP method.'],
  ['RATE_LIMITED', '429', 'Too many requests from this client. The retry-after header says how long to wait.'],
  ['UPSTREAM_ERROR', 'varies', 'A quote provider rejected the request.'],
  ['UPSTREAM_UNREACHABLE', '502', 'The backend could not reach a provider.'],
  ['UPSTREAM_BUDGET_EXCEEDED', '503', 'The server has used its per-minute budget with the providers.'],
]
