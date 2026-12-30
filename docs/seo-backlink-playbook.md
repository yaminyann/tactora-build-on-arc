# SEO and backlink playbook

How to earn real links and mentions for https://tactora.xyz, so people and AI assistants can find it and trust it.
This is a working note: nothing in it is shown on the site. The repository is public, so keep contacts, replies and prices
you are quoted in a private sheet, not here.

## Rules for every link and post

- **Link the canonical address**: `https://tactora.xyz` and clean paths (`/docs/fees`). No `www`, no tracking tags in
  directory listings.
- **Mix the link text**: mostly the name ("Tactora"), then plain descriptions ("Tactora, a non-custodial trading terminal
  on Arc", "a trading terminal where you sign every order") and the bare address. Do not repeat one keyword phrase everywhere.
- **No bought links.** A paid placement must be marked `rel="sponsored"`. No link swaps, link farms or comment spam.
- **Only what works today.** Say what a visitor can do right now. Never call the contracts audited, never quote user or
  volume figures you cannot show, never announce a feature that is not live.
- **Only real accounts.** Create a social account before linking it, then set its `VITE_SOCIAL_*` value so the site
  shows it.

## Before asking anyone for a link

1. Verify the site in Google Search Console and Bing Webmaster Tools (set `VITE_GSC_VERIFICATION` and
   `VITE_BING_VERIFICATION`, see [development](development.md)), then submit `https://tactora.xyz/sitemap.xml`.
2. Send writers to the page that answers their question: `/` (what it is), `/docs/start` (first steps), `/docs/fees`,
   `/docs/safety`, `/api-reference` and `/brand-kit` (logos and colours, ready to use).

## Where to get listed

| Where | What to do | Notes |
|---|---|---|
| [Arc Builders Fund](https://www.arc.io/builders-fund), Arc Microgrants and the [Arc community](https://community.arc.io) | Apply when a round is open; post the project in Arc House and the Arc Discord | No public application form for [arc.io/ecosystem](https://www.arc.io/ecosystem) was found (December 2026) |
| Independent Arc directories ([builtonarc.app](https://builtonarc.app), ArcRanks) | Submit name, address, category, logo, docs link | Some charge money. Read the listing before paying |
| [Chainlink ecosystem](https://www.chainlinkecosystem.com/products/data-feeds) | "Submit a listing": Tactora uses Chainlink Data Feeds for stop and limit orders | A short public post about the integration helps |
| [DefiLlama](https://docs.llama.fi/list-your-project/submit-a-project) | TVL adapter (funds held by the order contract) in `DefiLlama-Adapters`; fees and volume in `dimension-adapters` | They ask for a free team account to claim the listing. Do it when there is real use |
| 0x, KyberSwap, OpenOcean, LI.FI, SushiSwap | Ask their developer teams to list Tactora as an integrator | Each routes swaps for the app |
| Circle developer channels | Show the CCTP bridge (Ethereum, Base, Arbitrum, OP Mainnet, Polygon to Arc and back) | |
| GitHub | Set the repository description, website and topics (`arc`, `usdc`, `defi`, `trading`, `limit-orders`, `dca`, `non-custodial`) | |
| Product Hunt | One launch, with the brand kit images | Prepare answers about custody, fees and risk first |
| Hacker News (Show HN), relevant subreddits | Post a technical story, not an advert | Follow each community's self-promotion rules |

DappRadar closed in November 2025, so it is not on this list.

Optional: a name tag, or source verification, for the order contract on
[explorer.arc.io](https://explorer.arc.io/address/0x30b00a9f79f6ea360763d61564802ea6ce6c612a). Verification builds trust
but publishes the contract source, so decide it on purpose.

## Stories worth telling (all true today)

1. **Say the trade, sign it yourself**: the Agent turns a sentence into an order slip you check before your wallet signs,
   in English, Bangla, Banglish, Hindi and Hinglish.
2. **Checking a swap before signing**: how the browser decodes the router's data and refuses a swap that does not match
   what you asked for.
3. **Orders when gas is paid in USDC**: what Arc changes for limit orders, stops and DCA, and why the execution fee is a
   small flat USDC amount.
4. **One best guaranteed price**: comparing several routers and showing the amount you are guaranteed to receive.

Publish long pieces where developers read (your own page first, then dev.to or Medium). Set the copy's canonical link to
the original.

## Outreach

A short note works best:

> Subject: Tactora, a non-custodial trading terminal on Arc
>
> Hi, we built Tactora (https://tactora.xyz): swaps, limit, stop, OCO and DCA orders, and a plain-language agent. You sign
> every action with your own wallet. It may fit your list of Arc projects. Docs: https://tactora.xyz/docs. Logos:
> https://tactora.xyz/brand-kit. Happy to answer anything.

Track each one in a private sheet: target, date, contact, link you got, link text, next step. Follow up once after a week,
then stop.

## Check every month

- Search Console and Bing: which pages get impressions, which sites link in, any crawl errors.
- Server logs: which referrers send visitors.
- Old links: update listings when a page moves, and keep the redirects in `deploy/nginx.conf`.
