/*
 * What shipped, newest first. Every entry comes from the project notes (AGENTS.md and docs/): dates are the days the work
 * landed, and anything that is not verified says so.
 */

export type ChangeTag = 'Feature' | 'Improvement' | 'Reliability' | 'Contracts' | 'Design'

export interface ChangeEntry {
  date: string
  title: string
  tag: ChangeTag
  summary: string
  points: string[]
}

export const CHANGELOG: ChangeEntry[] = [
  {
    date: '2026-12-27',
    title: 'Arc mainnet only',
    tag: 'Improvement',
    summary: 'The test network and its tools are gone. Tactora runs on Arc mainnet with real USDC.',
    points: [
      'The network switch, the faucet, the test tokens and the test routers are removed.',
      'The order, forwarder and bridge contracts are deployed on Arc mainnet. They are unaudited.',
      'Charts stay inside the free data limit, and a chart that has to wait shows as loading instead of failing.',
      'In the Agent, "btc" and "eth" mean cirBTC and WETH.',
    ],
  },
  {
    date: '2026-12-20',
    title: 'A new logo, the Geist typeface and a brand kit',
    tag: 'Design',
    summary: 'The mark is redrawn as clean vectors, the whole interface moves to Geist, and the brand has a home page of its own.',
    points: [
      'A vector logo with colour, one-colour and reversed versions, a wordmark drawn as shapes, and app icons that stay readable at 16 px.',
      'Geist and Geist Mono replace DM Sans. Digits are now truly tabular, so columns of prices line up.',
      'Brand kit page with downloads, colour values you can copy, motion clips from 1 to 5 seconds, avatars and partner banner templates.',
      'New Docs, API reference, SDK preview, Changelog and Announcements pages, and a cleaner mobile bottom bar.',
    ],
  },
  {
    date: '2026-12-10',
    title: 'The Agent understands far more wording',
    tag: 'Improvement',
    summary: 'Plain sentences, typos and mixed languages now turn into the same strict commands.',
    points: [
      'Wider reading of English, Bangla, Banglish, Hindi and Hinglish, number words, swap and convert, and "between X and Y".',
      'A short answer continues the question the Agent just asked.',
      'A "Not quite? Change it" button on every "I read that as".',
      'Shorter model prompts and an opt-out for the account snapshot, to cut cost and keep less in the request.',
    ],
  },
  {
    date: '2026-12-09',
    title: 'Strategy Studio and a steadier backend',
    tag: 'Feature',
    summary: 'Write a strategy as a sentence or build it with a form, check it, and activate it with one confirmation.',
    points: [
      'Strategies are saved data. They are checked before activation and run as one combined confirmation card, never by themselves.',
      'Saved per network in the browser and, after sign-in, in the database, with a log of every status change.',
      'The Agent page has four tabs: Chat, Builder, History and Options.',
      'The keeper and indexer retry with growing pauses, say why when they cannot start, and restart a stalled loop.',
      'Admin gained Wallets and Coin data tabs.',
    ],
  },
  {
    date: '2026-12-08',
    title: 'Markets page, free bridge and resilient market data',
    tag: 'Feature',
    summary: 'A board of Arc markets, the bridge in both directions and a second source for pool data.',
    points: [
      'Markets lists Arc pools with price, change, volume and liquidity.',
      'Bridge works from other chains to Arc and back, USDC only. The fee badge is read from the contract.',
      'GeckoTerminal is now a second pool source behind DexScreener, so one outage no longer empties the board.',
      'The Agent can read markets: top gainers and losers, new markets, compare two tokens.',
    ],
  },
  {
    date: '2026-12-04',
    title: 'Gasless orders and the CCTP bridge',
    tag: 'Contracts',
    summary: 'Sign a request and let the relayer pay the gas, and move USDC to Arc with Circle CCTP V2.',
    points: [
      'Order contract v4 adds a trusted forwarder. Create and cancel can be signed as EIP-712 requests, with daily and per-wallet limits.',
      'Bridge deposits to Arc with live Fast fees and an optional receiver contract.',
      'Agent strategies: bracket, TWAP, ladder, close part with the stop moved, cancel by price, deposit.',
    ],
  },
  {
    date: '2026-12-03',
    title: 'The Agent page grows up',
    tag: 'Feature',
    summary: 'A saved conversation, voice, reports and a longer list of things it can answer.',
    points: [
      'One saved conversation per wallet, with older messages on request.',
      'Voice input and spoken replies, muted by default. Audio is never stored.',
      'Reports for profit and loss, volume, fees and allocation, drawn from live data.',
      'A Fees and gas tab on Trade, and the Admin moved to a full page of its own.',
    ],
  },
  {
    date: '2026-12-01',
    title: 'Order contract v3',
    tag: 'Contracts',
    summary: 'Every fee in USDC, a flat keeper fee, and every operating setting behind a ceiling and a timelock.',
    points: [
      'A protocol fee and a flat keeper fee, both paid in USDC only.',
      'A minimum order size set by the contract owner.',
      'Raises of fees and cuts of the delay are queued behind the timelock. Drops are instant.',
      'Unaudited.',
    ],
  },
  {
    date: '2026-11-12',
    title: 'Market swaps routed through KyberSwap on Arc',
    tag: 'Feature',
    summary: 'The quote gateway reaches KyberSwap on Arc mainnet without a key, and checks every transaction before you sign.',
    points: ['The browser decodes the calldata and refuses anything that does not match your request.', 'The gateway ranks providers by guaranteed output and drops ones that fail or time out.'],
  },
]
