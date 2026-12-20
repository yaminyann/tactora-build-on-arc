/*
 * User docs, in the order they appear in the sidebar. Written from docs/features.md and the product itself: each page says what
 * works, what is testnet only and what is not verified. Plain Markdown (see components/content/DocText.tsx).
 */

export interface DocPage {
  slug: string
  group: 'Basics' | 'Trading' | 'Agent' | 'Money'
  title: string
  summary: string
  body: string
}

export const DOCS: DocPage[] = [
  {
    slug: 'start',
    group: 'Basics',
    title: 'Getting started',
    summary: 'What Tactora is and your first five minutes on Arc Testnet.',
    body: `Tactora is a non-custodial trading terminal on Arc. You trade from your own wallet: Tactora never holds your keys or your funds, and your wallet signs every transaction.

## What you can do

- Swap at market through a quote gateway that compares KyberSwap and 0x (on Testnet, two test routers).
- Place conditional orders that wait in an escrow contract until a keeper fills them: limit, stop-loss, take-profit, stop-limit, trailing stop and OCO.
- Buy on a schedule with DCA.
- Describe a strategy to the Agent in plain words and approve the plan it builds.
- Move USDC to and from Arc with the Bridge.

## Your first five minutes

1. Open the app and choose **Testnet** in the header. Test tokens have no value, so this is the place to learn.
2. Connect a wallet. See [Wallets](#/docs/wallets).
3. Open **Trade**. The Testnet tools give you free test tokens.
4. Place a small market swap, then a limit order a few percent away from the price.
5. Open **Dashboard** to watch the order, and cancel it for a refund if you like.

> Arc uses USDC as its gas token, so one USDC balance covers both trading and fees.

## Testnet and Mainnet

Testnet is for trying everything. Mainnet is the real network. The order contract is unaudited, and no contract of this project is deployed on Arc mainnet yet, so treat anything on Mainnet as early and risk only what you can lose. Read [Safety and limits](#/docs/safety).`,
  },
  {
    slug: 'wallets',
    group: 'Basics',
    title: 'Wallets',
    summary: 'Browser wallets, WalletConnect and the passkey wallet.',
    body: `Connect from the **Connect wallet** button. Tactora never asks for your seed phrase or private key.

| Wallet | Status |
| --- | --- |
| Browser wallets (MetaMask style, announced to the page) | Works |
| WalletConnect | Works when the site has a WalletConnect project id |
| Circle passkey wallet | Not verified end to end yet |

## The passkey wallet

A passkey wallet is a smart account protected by your device's biometrics. It is built on Circle Modular Wallets and is Arc only: it has no address on other chains, so it cannot start a Bridge deposit. The flow has not been run end to end on the live domain, so use a browser wallet if you need certainty today.

## After you connect

A connected wallet goes straight to Markets instead of the landing page. The header shows your USDC balance. If your wallet is on another network, the header offers **Switch network**.`,
  },
  {
    slug: 'swaps',
    group: 'Trading',
    title: 'Market swaps',
    summary: 'Instant buys and sells, and how the quote is checked.',
    body: `A market swap trades right now at the best quote. Choose the two tokens, enter an amount and review the route.

## How the quote is found

The quote gateway asks every configured provider at once (KyberSwap and 0x on Mainnet, test routers on Testnet), drops the ones that fail or time out, and ranks the rest by the amount you are guaranteed to receive. A firm quote is also checked with a dry run from your address, and one that fails is ranked below the ones that pass.

## What the browser checks before you sign

The browser decodes the transaction the server sends and refuses it unless it matches your request: the tokens, the receiver, the amount and the minimum you receive. It also only accepts known router contracts. If anything is unrecognised, you are not asked to sign.

## Slippage and routes

The minimum you receive is shown before you confirm. If no route has liquidity, the form says so and shows no estimate.

## Tokens

On Mainnet the picker lists about sixty tokens the aggregator can route. Being listed means a route exists, not that the token is safe. Roughly a third have no liquid pool and show a quote without a chart. Orders additionally need a price feed for the token.

## Fees

A small platform fee can apply, always in USDC and never in the token you trade, and only when USDC is one side of the swap. The form shows it before you confirm. See [Fees](#/docs/fees).`,
  },
  {
    slug: 'orders',
    group: 'Trading',
    title: 'Conditional orders',
    summary: 'Limit, stop, take-profit, trailing and OCO orders.',
    body: `Conditional orders wait in an escrow contract. When the price condition is met, a keeper submits the swap. You do not need to be online.

## Order types

| Type | What it does |
| --- | --- |
| Limit | Buy or sell when the price reaches your level |
| Stop-loss | Sell when the price falls to your level |
| Take-profit | Sell when the price rises to your level |
| Stop-limit | Becomes a limit order once the stop price is touched |
| Trailing stop | A stop that follows the price up by a set distance |
| OCO | Two orders, one cancels the other when it fills |

Stop-style orders are sell side only. Buy-side stops are not built.

## Rules of the escrow

- An order spends its whole input in one swap, or the swap reverts. There are no partial fills.
- You can cancel your own order at any time and get your funds back. Anyone can refund an expired order to its owner.
- A triggered order is not guaranteed to fill. If the best route is worse than the order's floor, it stays open until it expires.
- Trailing stops and stop-limits depend on a keeper recording the peak or the activation. Without a running keeper they trigger late or not at all.

## Gasless create and cancel

Where the relayer is switched on, you sign a request and the relayer pays the gas. The app falls back to the normal wallet route when the relayer is off.

## Size and fees

The testnet contract charges a 0.10% protocol fee and a flat 0.01 USDC keeper fee per execution, both in USDC, and asks for a minimum order of 1 USDC. The form shows the fees and warns when your slippage is smaller than they are.`,
  },
  {
    slug: 'dca',
    group: 'Trading',
    title: 'DCA',
    summary: 'Buy a fixed amount on a schedule.',
    body: `Dollar-cost averaging buys a fixed amount at a fixed interval, optionally with a price cap.

## Set one up

1. Open **Trade** and choose **DCA**.
2. Pick the token, the amount per buy, how often and how many times.
3. Optionally set a price above which a buy is skipped.
4. Review the fees and sign.

## Control

You can pause, resume or cancel a plan. Cancelling refunds what is left in escrow. Each buy follows the same rules as an order: it either completes in one swap or reverts.`,
  },
  {
    slug: 'agent',
    group: 'Agent',
    title: 'The Agent',
    summary: 'Plain words in, a plan you approve out.',
    body: `The Agent turns a sentence into a plan. It builds the plan from live data, reads it back, and waits for your yes. Your wallet still signs every transaction, and a typed or spoken "yes" never signs by itself.

## Try it

\`\`\`text
Buy $100 worth of ETH when the price drops 5%
DCA $500 into ETH over the next 7 days
Create an OCO order for ETH
\`\`\`

## Read-only questions

Ask for \`status\`, \`markets\`, \`top gainers\`, \`new markets\`, \`compare ETH and BTC\`, \`holding ETH\`, \`tokens\`, \`dcas\` or \`order 3\`. These only read data. \`estimate\` gives a quote and sends nothing.

## Languages

The Agent understands English, Bangla, Banglish, Hindi and Hinglish. The rest of the interface is English.

## What it never does

- It never writes a price, balance or fee from memory: those come from live data and the indexer.
- It never skips the readback. Anything a model suggests must pass the same strict command parser first.
- An optional chat model, if the operator turns one on, never sees your address or prices. It sees your message, token symbols and, unless you opt out, a rounded snapshot of symbols and counts.

## Voice

The microphone sends a short clip to be transcribed. The audio is never stored. Replies can be read aloud, and they are muted by default.

## Permission and limits

You can grant the Agent a one-time permission with limits and scopes so a small command runs right after the readback. Protective orders such as stops and take-profits are exempt from spend limits but always need a yes.`,
  },
  {
    slug: 'strategies',
    group: 'Agent',
    title: 'Strategy Studio',
    summary: 'Build, check and run a strategy as data.',
    body: `A strategy is saved data, not a script. You can write it as a sentence or build it with the form, and both produce the same thing.

## How it works

1. Describe the strategy or open the builder.
2. Tactora checks it and blocks or warns before you activate it.
3. Activation is one combined confirmation card. Nothing runs by itself, and your wallet signs.
4. The strategy appears in **Strategy History** with a log of every change, link to orders and fill.

## Saving

Strategies are saved per network in your browser. After you sign in to the chat they are also saved in the database, so they follow you across browsers. The latest edit wins.

## Pause and cancel

Orders cannot be paused on chain. **Pause** cancels the open orders and keeps your rules, and **Resume** places them again.

## Not verified yet

A passkey wallet running a strategy, and strategies on Mainnet.`,
  },
  {
    slug: 'bridge',
    group: 'Money',
    title: 'Bridge',
    summary: 'Move USDC between other chains and Arc.',
    body: `The Bridge moves USDC with Circle's CCTP V2, in both directions. Only USDC is supported. Other assets and Solana are not.

## Deposit to Arc

1. Choose the source chain.
2. Enter the amount and review the confirmation window.
3. Approve and burn on the source chain with your wallet.
4. Wait for Circle's attestation. Standard transfers take longer than Fast ones, and Fast fees are read live from Circle.
5. The mint on Arc is sent for you, so you do not need gas on Arc to receive the funds.

## Arc to another chain

The same flow in reverse. You sign the burn on Arc, and your wallet mints on the other chain, so you need gas there. The receiver is your connected wallet: there is no address field.

## Fee

The bridge adds no fee of its own right now: the badge shows the fee read from the contract, 0% on Testnet. Circle's own Fast fee, when you choose Fast, is separate.

## The passkey wallet

It cannot bridge because it has no address on other chains.`,
  },
  {
    slug: 'fees',
    group: 'Money',
    title: 'Fees',
    summary: 'Every fee, who gets it and who sets it.',
    body: `Everything is paid in USDC, which is also Arc's gas token. The app shows each fee before your wallet asks you to sign.

| Fee | Applies to | Paid to | Set by |
| --- | --- | --- | --- |
| Protocol fee | Order and DCA executions | The contract treasury | Contract owner, ceiling 3%, raises are queued behind a timelock |
| Keeper flat fee | Order and DCA executions | Whoever sends the execution | Contract owner, ceiling 1 USDC, never more than a tenth of the swap |
| Platform swap fee | Browser market swaps | The platform fee wallet, inside the swap | Server setting, at most 1%, none when USDC is on neither side |
| Bridge fee | Deposits through the bridge receiver | The receiver treasury | Contract owner, ceiling 1%, 0% today |
| Gas | Every transaction | The chain | Arc |

The percentages and amounts for orders are those of the current Arc Testnet contract. The values for Mainnet are chosen when the owner deploys.`,
  },
  {
    slug: 'safety',
    group: 'Money',
    title: 'Safety and limits',
    summary: 'What protects you, and what does not.',
    body: `## What protects you

- Non-custodial: your wallet signs everything, and Tactora cannot move your funds on its own.
- The browser checks swap transactions against your request before you sign.
- Owner changes to fees, price feeds and routers wait behind a timelock. Disabling something is instant.
- You can always cancel your own order, even while the contract is paused.

## What does not

- The order contract has had no independent audit. Funds in escrow can be lost to a bug.
- Stop-loss and trailing orders follow a price oracle that can lag the market, and a triggered order may not fill.
- Orders run only while a keeper is running.
- Listed tokens are routable, not endorsed. Anyone can create a token.
- There is no order book. Arc liquidity is pool based, and the form shows the live quote and route for your size.

> Testnet assets have no value, and testnet prices are not market prices. Trading can lose all of its value.`,
  },
]

export const DOC_GROUPS = ['Basics', 'Trading', 'Agent', 'Money'] as const
