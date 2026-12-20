# Brand kit

Checked against the code on 2026-12-20. The Brand kit page is `#/brand-kit`. The progress log of the redesign (in Bangla) is [BRAND_KIT_TRACKER.md](BRAND_KIT_TRACKER.md).

## What is in it

| Part | Where |
| --- | --- |
| Logo, 21 SVG variants (symbol, wordmark, horizontal and stacked lockups, app icons) | `public/brand/logo/` |
| PNG exports (logos, symbols, wordmarks, app icons, X avatar 1000x1000 and cover 3000x1000) | `public/brand/png/` |
| X profile and cover art | `public/brand/x/` (SVG), `public/brand/png/tactora-x-*.png` |
| Static images (7), motion clips (1 s, 2 s, 3 s, 4 s and a 5 s intro in light and dark) | `public/brand/images/`, `public/brand/motion/` |
| Avatars (12) | `public/brand/avatars/` |
| Partner banner templates (Arc, Circle, Partner, light and dark) | `public/brand/partners/` |
| Mobile: five real phone screens in light and dark (390 by 844 at 2x) and two showcase images (2400 by 1350) | `public/brand/mobile/screens/`, `public/brand/mobile/` |
| Download bundle | `public/brand/tactora-brand-kit.zip` (not in git, built by Docker) |
| Colours | `src/brand/palette.ts` |
| Site icons and manifest | `public/` (`favicon.ico`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) |

The motion clips are animated SVG (CSS keyframes inside the file) and play as an `<img>`. Each has a still poster and respects `prefers-reduced-motion`. There is no video encoder in the toolchain, so there are no MP4 files.

## The logo is code

Nothing is drawn by hand in an editor. To change the mark, change the numbers in `scripts/brand/logo-geometry.ts` (blade angles, cut angles, corner radius, gaps; the wordmark is built from the same geometry, so no font file or licence is involved) and rebuild.

Run from the repository root with Bun (`~/.bun/bin` on the dev machine):

```powershell
bun scripts/brand/build-logo.ts
bun scripts/brand/build-assets.ts
bun scripts/brand/export-png.ts
bun scripts/brand/make-zip.ts
```

| Script | Writes |
| --- | --- |
| `build-logo.ts` | `public/brand/logo/*.svg`, `public/brand/x/*.svg`, and the generated `src/brand/logoPaths.ts` that `src/components/Logo.tsx` draws inline (the wordmark uses `currentColor`, so dark mode works) |
| `build-assets.ts` | the images, motion clips, avatars and partner banners as SVG, plus `src/brand/assets.json`, the list the page reads |
| `export-png.ts` | every PNG, by rendering the SVGs in headless Chrome or Edge (`chrome.exe` must exist) |
| `capture-mobile.ts` | the phone screenshots, taken from the running app over the DevTools protocol (needs the API and the web app running, see below) |
| `build-mobile.ts` | the two showcase images, three phones on the brand field, rendered by Chrome |
| `make-zip.ts` | `public/brand/tactora-brand-kit.zip`, with its own small zip writer (no dependency) |

The mobile images are not part of the four commands above, because they need the app running. When the mobile UI changes, retake them:

```powershell
bun run server
bunx vite --port 5173
bun scripts/brand/capture-mobile.ts
bun scripts/brand/build-mobile.ts
bun scripts/brand/make-zip.ts
```

`capture-mobile.ts` starts its own headless Chrome (set `CAPTURE_BASE` for another address), seeds the real Settings key (light or dark, Arc Testnet) and takes each screen from a fresh page load with no wallet connected. The Brand kit page frames the screens with CSS and says what they are.

`src/brand/logoPaths.ts` and `src/brand/assets.json` are generated: do not edit them. The web Dockerfile stage copies `scripts/brand` and runs `make-zip.ts` before `vite build`, so the zip exists in the image without being committed.

## Type and colour

Geist and Geist Mono load from Google Fonts in `index.html`, like DM Sans did, so the CSP is unchanged and nothing is bundled. Geist has working tabular numerals, which DM Sans did not (measured in the browser: "1111" and "0000" have the same width). `--font-sans` and `--font-mono` are in `src/index.css`; the chart axis font string in `PriceChart.tsx` was changed to Geist as part of this.

The brand palette (`src/brand/palette.ts`) is indigo `#5131FA`, violet `#7233FA`, orchid `#A04FFA`, lilac `#E0A3FF`, periwinkle `#7FA0FA`, deep `#0D0828`, ink `#18171A` and mist `#DDE0F0`, with `tactora-*` Tailwind tokens. The app's own CSS tokens (`--brand`, the accent choices in Settings) were not moved to this palette: only the landing page and the brand and content pages use it. Decide separately whether to move the whole app.

## Rules the pages follow

- Nothing that is not live looks live. Liquidity Hub is "Coming soon" with no figures and no notify form. The SDK page says `@tactora/sdk` does not exist. Announcements are labelled demo data and API samples are labelled sample responses.
- Partner banners are templates. Arc and Circle appear as plain text; use the partners' official marks when a real partnership banner is made.
- The Mobile section shows real screenshots of the app (Arc Testnet, no wallet, live prices at capture time) and says so. There are no website, desktop or laptop screenshot mockups in the kit; add them only when asked.
- No Leaderboard page.

## Information pages

| Route | Content | Source |
| --- | --- | --- |
| `#/docs`, `#/docs/<topic>` | Ten topics in four groups | `src/content/docs.ts` |
| `#/api` | Seven real routes with sample responses, limits and error codes | `src/content/api.ts` |
| `#/sdk` | A labelled preview of a planned client | `src/components/content/Sdk.tsx` |
| `#/changelog` | Eight entries from real dates in `AGENTS.md` | `src/content/changelog.ts` |
| `#/announcements` | Four sample items | `src/content/announcements.ts` |

When a feature ships, add a changelog entry and update the matching doc topic. When an API route changes, change `src/content/api.ts` and `docs/backend-api.md` together.
