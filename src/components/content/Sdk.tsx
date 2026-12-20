import { Badge, Notice, Panel } from '../ui'
import { ContentPage } from './ContentLayout'
import { Code, Table } from './DocText'

/*
 * A preview of a client library that does not exist yet. The page says so at the top and on every code block's section, and
 * points to what works today: the HTTP API and the contract itself.
 */

const INSTALL = `bun add @tactora/sdk
# or
npm install @tactora/sdk`

const QUICKSTART = `import { createTactora } from '@tactora/sdk'
import { createWalletClient, custom } from 'viem'

const tactora = createTactora({ network: 'arc-testnet' })
const wallet = createWalletClient({ transport: custom(window.ethereum) })

// 1. Ask for a quote. Nothing is sent.
const quote = await tactora.quote({
  sell: 'USDC',
  buy: 'tETH',
  amount: '100',
  taker: account,
})
console.log(quote.minBuyAmount, quote.provider)

// 2. Create a limit order. Your wallet signs.
const order = await tactora.orders.create(wallet, {
  type: 'limit',
  side: 'buy',
  token: 'tETH',
  spend: '100',
  price: '3100',
})

// 3. Follow it.
for await (const event of tactora.orders.watch(order.id)) {
  console.log(event.status)
}`

const AGENT = `// Turn a sentence into a plan. The plan is data: read it, then decide.
const plan = await tactora.agent.plan('buy 100 dollars of eth when it hits 3100')

console.log(plan.command) // "limit buy tETH 100 USDC at 3100"
console.log(plan.fees)    // protocol fee and keeper fee, in USDC

// Nothing runs until you submit it, and the wallet still signs.
await tactora.agent.submit(wallet, plan)`

const TODAY_REST = `curl "https://tactora.xyz/api/quote?chainId=5042&sellToken=0x...&buyToken=0x...&sellAmount=1000000&taker=0x..."`

export function SdkPage() {
  return (
    <ContentPage
      wide
      title="SDK"
      intro="A small TypeScript client for quotes, orders and the Agent. This page is a preview of its planned shape."
      badge={{ label: 'Preview, not published' }}
    >
      <div className="mx-auto max-w-[1000px] space-y-5">
        <Notice tone="warn" title="The package does not exist yet">
          <code className="font-mono">@tactora/sdk</code> is not published, so the install command and the calls below will not work today. They are the shape we plan to ship, they can change, and the examples use sample values.
        </Notice>

        <Panel className="p-5 sm:p-7">
          <h2 className="text-2xl font-semibold tracking-tight">What it will cover</h2>
          <Table
            head={['Area', 'Planned calls', 'Notes']}
            rows={[
              ['Quotes', '`quote`, `price`', 'The same gateway the app uses. Returns the guaranteed minimum, never an estimate when there is no route.'],
              ['Orders', '`orders.create`, `cancel`, `list`, `watch`', 'Limit, stop, take-profit, trailing and OCO. Create and cancel can be gasless where the relayer is on.'],
              ['DCA', '`dca.create`, `pause`, `resume`, `cancel`', 'A fixed amount on a schedule.'],
              ['Agent', '`agent.plan`, `agent.submit`', 'The same strict parser the app uses. A plan is data you read before anything is sent.'],
              ['Bridge', '`bridge.deposit`, `bridge.status`', 'USDC with CCTP V2, to and from Arc.'],
            ]}
          />
        </Panel>

        <Panel className="p-5 sm:p-7">
          <h2 className="text-2xl font-semibold tracking-tight">Install</h2>
          <Code code={INSTALL} lang="bash" />
          <h2 className="mt-6 text-2xl font-semibold tracking-tight">Quick start</h2>
          <p className="mt-1 text-mute">Quote, create an order, follow it. The wallet client is yours: the SDK never holds a key.</p>
          <Code code={QUICKSTART} lang="ts" />
        </Panel>

        <Panel className="p-5 sm:p-7">
          <h2 className="text-2xl font-semibold tracking-tight">Agent plans</h2>
          <p className="mt-1 text-mute">Plan first, submit second. A plan carries the exact command and the fees so you can show them before signing.</p>
          <Code code={AGENT} lang="ts" />
        </Panel>

        <Panel className="p-5 sm:p-7">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-semibold tracking-tight">What works today</h2>
            <Badge tone="up">Available now</Badge>
          </div>
          <p className="mt-2 text-mute">Until the SDK exists, call the HTTP API for quotes and market data, and talk to the order contract directly with viem or ethers.</p>
          <Code code={TODAY_REST} lang="bash" />
          <div className="flex flex-wrap gap-2">
            <a href="/api-reference" className="press inline-flex min-h-[44px] items-center rounded-full bg-accent px-5 text-sm font-semibold text-accent-ink hover:opacity-90">
              API reference
            </a>
            <a href="/docs/orders" className="press inline-flex min-h-[44px] items-center rounded-full bg-raised px-5 text-sm font-semibold hover:bg-control/50">
              How orders work
            </a>
          </div>
        </Panel>
      </div>
    </ContentPage>
  )
}
