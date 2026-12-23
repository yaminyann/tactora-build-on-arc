# Brand kit

Checked against the code on 2026-12-20. The Brand kit page is `/brand-kit`. The progress log of the redesign (in Bangla) is [BRAND_KIT_TRACKER.md](BRAND_KIT_TRACKER.md).

## What is in it

| Part | Where |
| --- | --- |
| Logo, 20 SVG variants (symbol, wordmark, horizontal and stacked lockups, app icons) | `public/brand/logo/` |
| PNG exports (logos, symbols, wordmarks, app icons, X avatar 1000x1000 and cover 3000x1000) | `public/brand/png/` |
| X profile and cover art | `public/brand/x/` (SVG), `public/brand/png/tactora-x-*.png` |
| Static images (3: hero dark, hero light, share card), motion clips (2 s assemble, 3 s shine and a 5 s intro in light and dark) | `public/brand/images/`, `public/brand/motion/` |
| Brand films (4 silent looping videos, WebM and MP4, with a poster each) | `public/brand/video/`, list in `src/brand/videos.json` |
| Avatars (6) | `public/brand/avatars/` |
| Partner banner templates (Arc, Circle, Partner, light and dark) | `public/brand/partners/` |
| Mobile: five real phone screens in light and dark (390 by 844 at 2x) and two showcase images (2400 by 1350) | `public/brand/mobile/screens/`, `public/brand/mobile/` |
| Desktop: four real desktop screens in light and dark (1440 by 900 at 1.5x) and two showcase images (2400 by 1350) | `public/brand/desktop/screens/`, `public/brand/desktop/` |
| Download bundle | `public/brand/tactora-brand-kit.zip` (not in git, built by Docker) |
| Colours | `src/brand/palette.ts` |
| Site icons and manifest | `public/` (`favicon.ico`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) |

The motion clips are animated SVG (CSS keyframes inside the file) and play as an `<img>`. Each has a still poster and respects `prefers-reduced-motion`. 

### Brand films

Four films live in `public/brand/video/` as `tactora-<id>.webm` (VP9), `tactora-<id>.mp4` (H.264, plays everywhere) and `tactora-<id>-poster.webp`: `hero-loop` (1600 x 500, 8 s, the `/markets` hero), `lockup-dark` (1280 x 720, 5 s), `blades-light` (1280 x 720, 10 s) and `mark-indigo` (720 x 720, 6 s). Each is silent, loops without a jump and is 170 to 700 KB. Known problem (2026-12-23): the WebM files were encoded as full colour range VP9, which the video player in Chrome on Windows failed to decode (frozen after two frames), so `BrandVideo.tsx` offers the MP4 first. Rebuild the WebM in limited range before putting it first again.

They are made without any download and without ffmpeg. `scripts/brand/video/page.ts` draws every frame on a canvas from the logo geometry (a frame is a pure function of time), headless Chrome encodes it with WebCodecs, and two small muxers (`mux-webm.ts`, `mux-mp4.ts`) write the containers. `bun scripts/brand/video/build-video.ts` rebuilds all of it and writes `src/brand/videos.json`, which the Brand kit and `BrandVideo.tsx` read. To change a film, edit its `draw` function and rebuild.

On a page use `<BrandVideo id="hero-loop" />` (`src/components/BrandVideo.tsx`): `autoplay muted loop playsinline`, the poster while it loads, a still poster instead of the video when motion is reduced or off (Settings > Motion, or the device asking for less), and a pause while it is scrolled out of view. The Brand kit's Motion section lists the films with downloads and an embed snippet, and the zip has them under `video/`.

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
| `capture-desktop.ts` | the desktop screenshots (Home, Markets, Trade on Arc Mainnet, Agent), same method and the same `cdp.ts` helper |
| `build-desktop.ts` | the two desktop showcase images, two browser windows with a plain address bar, rendered by Chrome |
| `make-zip.ts` | `public/brand/tactora-brand-kit.zip`, with its own small zip writer (no dependency) |

The mobile and desktop images are not part of the four commands above, because they need the app running. When the UI changes, retake them:

```powershell
bun run server
bunx vite --port 5173
bun scripts/brand/capture-mobile.ts
bun scripts/brand/build-mobile.ts
bun scripts/brand/capture-desktop.ts
bun scripts/brand/build-desktop.ts
bun scripts/brand/make-zip.ts
```

`capture-mobile.ts` and `capture-desktop.ts` start their own headless Chrome through `cdp.ts` (set `CAPTURE_BASE` for another address, `CHROME_PATH` if Chrome or Edge is not in a usual place), seed the real Settings key (light or dark, the network) and take each screen from a fresh page load with no wallet connected. Trade is taken on Arc Mainnet in the desktop set because the chart has real pools there; the page says so. The Brand kit page frames the screens with CSS and says what they are.

`src/brand/logoPaths.ts` and `src/brand/assets.json` are generated: do not edit them. The web Dockerfile stage copies `scripts/brand` and runs `make-zip.ts` before `vite build`, so the zip exists in the image without being committed.

## Type and colour

Geist and Geist Mono load from Google Fonts in `index.html`, like DM Sans did, so the CSP is unchanged and nothing is bundled. Geist has working tabular numerals, which DM Sans did not (measured in the browser: "1111" and "0000" have the same width). `--font-sans` and `--font-mono` are in `src/index.css`; the chart axis font string in `PriceChart.tsx` was changed to Geist as part of this.

The brand palette (`src/brand/palette.ts`) has one hue. Indigo `#5131FA` is the brand colour, indigo dark `#3B1BDA` and the scale `INDIGO_SCALE` (50 to 950, 500 is the brand colour, also `tactora-indigo-50` to `-950` in Tailwind) are its tints and shades, periwinkle `#7FA0FA` is the cool light blue beside it, and deep `#0A0A29`, ink `#18171A` and mist `#DDE0F0` are the neutrals. Violet, orchid, lilac and the gradient between them were removed on 2026-12-20 (Phase 2 of the routing and indigo work): the mark gets its depth from tone alone. The app's own tokens follow the same palette: light `--brand` is indigo, dark `--brand` and `--ring` are periwinkle (7.4:1 on the dark card), and the Settings accents are Ink, Indigo, Deep indigo, Pale indigo and Periwinkle (the saved keys `violet` and `lavender` did not change, they now point at the two indigo tones, so saved choices survive). Dark surfaces stay neutral obsidian and the page background wash is unchanged. `DESIGN.md` has the table.

The colour mark has two tone sets in `scripts/brand/shared.ts`: `light` (brand tones, for white, mist and pale backgrounds) and `dark` (each tone lifted, for the deep field). `Logo.tsx` draws both and shows the right one by theme (`tone="auto"`), a card that is always dark passes `tone="dark"`. There is no stacked dark lockup any more: the stacked mark is shown in colour on light and in white on indigo. `scripts/brand/make-ico.ts` writes `public/favicon.ico` (16, 32 and 48 px) from the app icon.

## Rules the pages follow

- Nothing that is not live looks live. Liquidity Hub is "Coming soon" with no figures and no notify form. The SDK page says `@tactora/sdk` does not exist. Announcements are labelled demo data and API samples are labelled sample responses.
- Partner banners are templates. Arc and Circle appear as plain text; use the partners' official marks when a real partnership banner is made.
- The Mobile section shows real screenshots of the app (Arc Testnet, no wallet, live prices at capture time) and says so. The Desktop section does the same for a wide screen (Trade on Arc Mainnet, the rest on Arc Testnet) and says so. There are no laptop frames or drawn dashboards in the kit; add them only when asked.
- No Leaderboard page.

## Information pages

| Route | Content | Source |
| --- | --- | --- |
| `/docs`, `/docs/<topic>` | Ten topics in four groups | `src/content/docs.ts` |
| `/api-reference` | Seven real routes with sample responses, limits and error codes | `src/content/api.ts` |
| `/sdk` | A labelled preview of a planned client | `src/components/content/Sdk.tsx` |
| `/changelog` | Eight entries from real dates in `AGENTS.md` | `src/content/changelog.ts` |
| `/announcements` | Four sample items | `src/content/announcements.ts` |

When a feature ships, add a changelog entry and update the matching doc topic. When an API route changes, change `src/content/api.ts` and `docs/backend-api.md` together.
