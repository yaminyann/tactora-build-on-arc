# Social marketing kit (60 days on X)

Everything is in [`brand/social/`](../brand/social/): 106 post images, a 60-day schedule, the profile picture and the cover, and the scripts that made them live in [`scripts/social/`](../scripts/social/).

## What is in the folder

| Path | What |
| --- | --- |
| `posts/day-01-A.png` ... | The 106 post images, 1600 x 900, light theme. `A` is the morning post, `B` the afternoon one (not every day has a B) |
| `schedule.csv`, `schedule.json` | One row per post: id, date, time (UTC and Dhaka), text, image file, alt text |
| `shots/` | The real screenshots the posts use: `d-*` desktop, `m-*` phone, `c-*` close-ups of one panel |
| `tactora-x-cover.png`, `tactora-x-profile.png` (+ `@2x`) | The X cover (1500 x 500) and profile picture (400 x 400) |
| `state/posted.json` | Written by the auto publisher: which posts already went out |

## The plan

60 days from 2026-11-30 to 2027-01-28. Each day has one or two posts at 08:00 UTC (14:00 Dhaka) and 15:00 UTC (21:00 Dhaka). Change `SLOT_UTC` and `START_DATE` in `scripts/social/schedule.ts` and run it again to move them.

The posts follow the product, in order: meet Tactora (week 1), the order types (2), the AI agent (3), safety and trust (4), a walkthrough of a first session (5), features and mobile (6), plain-language explainers (7), prompts to try and questions for the audience (8), a wrap-up (9).

Rules the text follows (a test enforces the mechanical ones): every claim is a plain statement about how the product works today; no prices, returns, user numbers, partners or audit claims; the contract is described as unaudited; the network is named Arc Testnet wherever a screenshot is shown; no emoji and no em dashes; at most 280 characters.

## How the screenshots were made

1. The whole project ran in Docker: `docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build` (web on http://localhost:8080, api with the keeper and indexer).
2. `scripts/social/session.ts` starts headless Chrome with a test wallet. The wallet key is derived from `TESTNET_DEPLOYER_PRIVATE_KEY` in `.env` and a seed (the same way `server/testnet/e2e.ts` does it), so leftover funds are recoverable. The key is never printed or saved. The wallet is funded with a little testnet USDC and takes the free test tokens. It only talks to Arc Testnet.
3. The `capture-*.ts` scripts in `scripts/social/` drive the real app through that session on desktop and on a phone. The first set (swap, limit, stop-loss, take-profit, stop-limit, trailing stop, OCO, DCA, cancel, history, dashboard, the agent and settings) produced the images in `brand/social/` and was removed from the repository after use; recover it from git history (commit `a60ce8d` and earlier) if you need to retake those shots. The header of each remaining script lists its variables and output folder.
4. The Account value figure is the test oracle price of free test tokens (over 127,000 USDC), which would mislead, so it is blurred in every screenshot (the app's own privacy mode does the same to balances). `python scripts/social/optimize-shots.py` shrinks the raw files.

The result is real product output, not mock-ups. It is also testnet output: the tokens have no value and the prices come from a public test feed.

## Publishing

### Option 1: any scheduler (nothing to build)

Upload `posts/*.png` and import `schedule.csv` into a scheduling tool that takes a CSV (for example Buffer or Hootsuite), or schedule by hand in X's own composer. Columns `text`, `image` and `alt_text` map straight onto a post. Times are UTC in `datetime_utc`.

### Option 2: automatic, from GitHub Actions

`.github/workflows/social-post.yml` runs every 30 minutes and posts what is due, then records it in `state/posted.json`. It is **off** until you turn it on:

1. In the X developer portal create a project and an app. Give it **Read and write** permission, generate the API key and secret, and generate the access token and secret for your own account.
2. In the GitHub repository open Settings, Secrets and variables, Actions. Add these four **secrets**: `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_SECRET`.
3. Run the workflow once by hand (Actions, Social posts, Run workflow) with "live" **off**. The log lists what is due in a dry run.
4. Post one image yourself first to check your X plan allows posting with media from the API.
5. Add the repository **variable** `SOCIAL_AUTOPOST` with the value `true`. From then on the schedule runs on its own.

How it behaves: a post goes out when its time has passed, it is less than 36 hours late and it is not in `state/posted.json`; at most two per run; the state is saved after every post, so a failure never double-posts. To stop everything set `SOCIAL_AUTOPOST` to anything else, or disable the workflow.

You can also run it on your own machine: `bun run scripts/social/publish.ts` (dry run) or `... --live` with the four variables in the environment.

**Not verified:** the publisher was written from X's public documentation. Its OAuth signing is checked in a test against the worked example from those docs, but it has not been run against the live X API from this repository (no keys were available). X changes its API and plans often, so check that the media upload address in `publish.ts` (`X_MEDIA_UPLOAD_URL` overrides it) and the post endpoint still match the current documentation, and do the dry run and one live post before you trust the schedule.

### Option 3: a mix

Use the CSV in a scheduler for the images you want to polish, and keep this folder as the source of truth.

## Rebuilding or changing the posts

```sh
~/.bun/bin/bun run scripts/social/render-posts.ts          # all images, from posts.ts and post.html
~/.bun/bin/bun run scripts/social/render-posts.ts 3 12     # only these days
~/.bun/bin/bun run scripts/social/schedule.ts              # schedule.csv and schedule.json
~/.bun/bin/bun test tests/social.test.ts                   # the plan and publisher tests
```

Text, order and screenshots are in `scripts/social/posts.ts` (days and slots are assigned from the order). The layouts are in `scripts/social/post.html`. If you add or reorder posts, run the schedule script again, because `schedule.json` is what the publisher reads. If you change a post that already went out, change its id's row only after checking `state/posted.json`.

To take new screenshots, bring the Docker stack up, make sure `.env` has `TESTNET_DEPLOYER_PRIVATE_KEY`, and run the `capture-*.ts` scripts from the repository root (they need Chrome; set `CHROME_PATH` if it is not in the default place). They place real, small testnet orders. Before a mainnet launch, retake the shots and rewrite the posts that say Arc Testnet.
