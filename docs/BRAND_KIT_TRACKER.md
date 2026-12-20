# Tactora Brand Kit, Design System ও Mobile UX ট্র্যাকার

শুরু: 2026-12-20. ব্রাঞ্চ: `feat/brand-kit-redesign` (নতুন `origin/main` থেকে কাটা). প্রতিটি ধাপ শেষ হলেই এই ফাইল আপডেট হয়।

চিহ্ন: `[x]` শেষ ও যাচাই করা, `[~]` আংশিক বা যাচাই বাকি, `[ ]` শুরু হয়নি, `[!]` ব্যবহারকারীর সিদ্ধান্ত বা বাইরের কিছু লাগবে।

## কাজের সীমা (ব্যবহারকারীর নির্দেশ)

- ডেস্কটপ স্ক্রিনশট মকআপ প্রথমে বাদ ছিল। ব্যবহারকারী পরে বলায় (2026-12-20) আসল স্ক্রিনশট দিয়ে বানানো হয়েছে, Phase 6 দেখুন। ল্যাপটপ ফ্রেম বা আঁকা ড্যাশবোর্ড এখনো নেই।
- মোবাইল স্ক্রিনশট মকআপ Phase 4 যাচাইয়ের পরে বানানো হয়েছে।
- Leaderboard পেজ এই ধাপে নেই।
- লোগো কাজ `logo-design` skill অনুযায়ী (Python স্ক্রিপ্ট `py -3` দিয়ে চলে, কারণ `python3` এই মেশিনে Microsoft Store stub).
- ইউআই লেখায় ইমোজি ও em dash নেই (`AGENTS.md`, `DESIGN.md`).
- Liquidity Hub সব জায়গায় "Coming Soon" হিসেবে চিহ্নিত।

## Phase 0: প্রস্তুতি ও রেফারেন্স

- [x] `origin/main` থেকে নতুন ব্রাঞ্চ `feat/brand-kit-redesign`
- [x] `logo-design` skill লোড, Python 3.13 পাওয়া গেছে (`py -3`)
- [x] এই ট্র্যাকার ফাইল
- [x] Polyester brand-kit পেজ দেখা: হিরো, sticky ট্যাব (Logo, Typeface, Color, Imagery, Partnerships), কপি-কার্ড রঙ, নম্বর দেওয়া ইমেজ লাইব্রেরি, Avatars, clear-space নিয়ম
- [x] সংযুক্ত ২০টি রেফারেন্স ছবি থেকে নিয়ম বের করা: কার্ড-গ্রিডে লোগো ভ্যারিয়েন্ট, বড় "Aa" টাইপ কার্ড, hex সহ রঙের স্ট্রিপ, সাদা ও গাঢ় নেভি ব্যাকগ্রাউন্ডে একই মার্ক

## Phase 1: ফন্ট, লোগো, সোশ্যাল অ্যাসেট

- [x] ফন্ট বাছাই: **Geist** (UI, শিরোনাম, সংখ্যা) ও **Geist Mono** (docs, SDK ও API কোড)। ব্রাউজারে মেপে দেখা গেছে DM Sans-এ `tnum` কাজই করত না ("1111" ও "0000"-এর প্রস্থ আলাদা ছিল); Geist-এ দুটোর প্রস্থ সমান (38.4px)। Google Fonts থেকে আসে, CSP অপরিবর্তিত, কিছু ডাউনলোড করা হয়নি
- [x] পুরো সাইটে ফন্ট প্রয়োগ: `index.html`, `tailwind.config.js`, `src/index.css` (`--font-sans`, `--font-mono`), `DESIGN.md`, চার্টের অক্ষ লেবেলের ফন্টের নাম (`PriceChart.tsx`, শুধু ফন্টের নাম, লেআউট অপরিবর্তিত)
- [x] লোগো ফাইনালাইজ: পুরোনো ঝাপসা PNG-র জায়গায় পরিষ্কার ভেক্টর। জ্যামিতি ডেটা হিসেবে `scripts/brand/logo-geometry.ts` এ (দুটি কোণ: ৬৪° ও ৩৫°, সমান গ্যাপ, একই ব্যাসার্ধ), wordmark হাতে আঁকা path (কোনো ফন্ট ফাইল বা লাইসেন্স লাগে না), lockup horizontal ও stacked
- [x] লোগো ভ্যারিয়েন্ট (`public/brand/logo/`, ২১টি SVG, `bun scripts/brand/build-logo.ts`): symbol (রঙিন, কালো, সাদা, brand), wordmark (ink, সাদা, brand), lockup (রঙিন, dark, কালো, সাদা, brand), stacked (রঙিন, dark, কালো, সাদা), app icon (dark, light, square, maskable)। PNG: `public/brand/png/` (২০টি, `bun scripts/brand/export-png.ts`, Chrome বা Edge লাগে; আরও ৮টি সাইটের আইকন সরাসরি `public/` এ যায়)
- [x] ছোট সাইজ পরীক্ষা (১৬ থেকে ২৫৬ px, এক রঙা কালো ও সাদা, উল্টো, ঝাপসা, mirror, ১৮০° ঘোরানো): `preview_sheet` চালানো, কোনো অনাকাঙ্ক্ষিত পাঠ নেই। `svg_audit`: এক রঙা ১০০/১০০, রঙিন ৮২ থেকে ৮৪ (গ্রেডিয়েন্ট ইচ্ছাকৃত, তাই সমতল রঙের master আছে)
- [x] favicon, app icon, `public/` আইকন সেট (`favicon.ico` ১৬/৩২/৪৮, `favicon-32/64`, `icon-192/512`, `icon-maskable-512`, `apple-touch-icon`) ও manifest নতুন লোগো দিয়ে। `index.html` এ SVG favicon যোগ
- [x] সাইটের `Logo.tsx` ইনলাইন SVG-তে সরানো (`src/brand/logoPaths.ts` জেনারেটেড, wordmark `currentColor` তাই dark mode মেনে চলে)
- [x] X Profile Picture: `public/brand/png/tactora-x-avatar.png` (1000x1000, গাঢ়) ও `-light` সংস্করণ
- [x] X Cover Banner: `public/brand/png/tactora-x-cover.png` (3000x1000, অর্থাৎ 1500x500 এর দ্বিগুণ), লোগো মাঝের তৃতীয়াংশে যাতে প্রোফাইল ছবি ও মোবাইল ক্রপে না কাটে

## Phase 2: Brand Kit পেজ (`/brand-kit`)

- [x] রুট ও পেজ কাঠামো: `/brand-kit`, Polyester-ধাঁচের হিরো, sticky সেকশন নেভিগেশন (scroll-spy), সেকশন: Overview, Logo, Colour, Typography, Imagery, Motion, Avatars, Partnerships (`src/components/brandkit/`)
- [x] Brand overview: লোগোর ধারণা, product family (Terminal, Agent, Strategy Builder, Bridge, Passkey wallet), Liquidity Hub "Coming soon"
- [x] Logo kit: প্রাইমারি (হালকা ও গাঢ়), এক রঙা, stacked, symbol ও wordmark আলাদা, clear-space ডায়াগ্রাম, "করবেন না" তালিকা; প্রতিটির SVG ও PNG ডাউনলোড
- [x] Colour: আটটি ব্র্যান্ড রং (Indigo `#5131FA`, Violet, Orchid, Lilac, Periwinkle, Deep `#0D0828`, Ink, Mist), প্রতিটির HEX, RGB ও Tailwind টোকেন এক ক্লিকে কপি, গ্রেডিয়েন্ট, ইন্টারফেসের রং
- [x] Typography: Geist ও Geist Mono, ওজন, হায়ারার্কি, ট্যাবুলার সংখ্যার নমুনা
- [x] মডুলার ইমেজ ও মোশন লাইব্রেরি: ৭টি স্ট্যাটিক ইমেজ (SVG ও PNG), ৬টি অ্যানিমেটেড ক্লিপ (`1s` pulse, `2s` assemble, `3s` shine, `4s` drift, `5s` intro হালকা ও গাঢ়), প্রতিটির পোস্টার ও embed স্নিপেট। ক্লিপগুলো অ্যানিমেটেড SVG (CSS keyframes ভেতরে), `prefers-reduced-motion` মানে। এই মেশিনে ভিডিও এনকোডার (ffmpeg) নেই, তাই MP4 বানানো হয়নি
- [x] Avatars লাইব্রেরি: ১২টি (A01 থেকে A12), PNG 512 ও SVG
- [x] Partnership banner টেমপ্লেট: Tactora x Arc, Tactora x Circle, Tactora x Partner, প্রতিটি গাঢ় ও হালকা, PNG 1500x500 ও SVG। "Template" চিহ্নিত। Arc ও Circle শুধু সাধারণ লেখা, তাদের অফিসিয়াল লোগো অংশীদারের কাছ থেকে নিতে হবে (আমি বানাইনি)
- [x] ডাউনলোড বান্ডেল: `public/brand/tactora-brand-kit.zip` (এখন ১৩৬টি ফাইল, প্রায় ২২ MB: মোবাইল ও ডেস্কটপ স্ক্রিনশট সহ)। ফাইলটি git-এ নেই (`.gitignore`), Docker-এ web ইমেজ বানানোর সময় `bun scripts/brand/make-zip.ts` দিয়ে তৈরি হয়

## Phase 3: Landing page, নেভিগেশন, নতুন পেজ

- [x] Landing page: Hero, লাইভ দাম, অর্ডারের ধরন, নতুন "Everything around the order" গ্রিড (Agent, Strategy Builder, Execution engine, Bridge, Passkey wallet, Dashboard), Liquidity Hub, "Build on it" (Docs, API, SDK), trust, FAQ। রং নতুন প্যালেটে (`#5131FA`, `#E0A3FF`, `#0D0828`)
- [x] Liquidity Hub সেকশন (`#liquidity-hub`): "Coming soon" ব্যাজ, "এখনো চালু নয়" স্পষ্ট লেখা, কোনো হার, ভলিউম বা তারিখ নেই, নকল "notify" ফর্ম নেই
- [x] Header: নতুন "Resources" ড্রপডাউন (Docs, API reference, SDK, Changelog, Announcements, Brand kit, Liquidity Hub "Soon" নিষ্ক্রিয়); ট্যাবলেটে জায়গা নেই বলে মেনু বাটনে একই লিংক। Footer: Product, Resources, Community, Legal চার কলাম; Footer এখন তথ্য-পেজগুলোতেও দেখা যায়
- [x] পেজ: Announcements (`/announcements`, "Demo data" ব্যাজ ও নোটিস, ৪টি নমুনা)
- [x] পেজ: Changelog (`/changelog`, ট্যাগ ফিল্টার, ৮টি এন্ট্রি `AGENTS.md`-এর বাস্তব তারিখ থেকে, সর্বশেষ 2026-12-20)
- [x] পেজ: User Docs (`/docs`, `/docs/<topic>`, ১০টি বিষয়, সাইডবার, আগের ও পরের লিংক)
- [x] পেজ: SDK (`/sdk`): "Preview, not published" ব্যাজ ও সতর্কতা। `@tactora/sdk` প্যাকেজ নেই, পেজ তা স্পষ্ট বলে এবং REST API-তে পাঠায়
- [x] পেজ: API Reference (`/api-reference`): ৭টি বাস্তব রুট (health, price, quote, tokens, market/token, market/candles, agent-chat), নমুনা উত্তর "Sample responses" চিহ্নিত, সীমা ও এরর কোড
- [x] Mock ডেটা চিহ্নিত: Announcements "Demo data", SDK "Preview", API নমুনা "Sample responses"। Leaderboard নেই

## Phase 4: Mobile responsive ও bottom navigation

- [x] মোবাইল লেআউট: bottom bar ৭টি ট্যাব থেকে ৫টি, হেডার ও পেজ সংকীর্ণ স্ক্রিনে যাচাই। ভিউপোর্ট ৩৭৫, ৭৬৮ ও ১০২৪ এ আনুভূমিক scroll নেই। ট্যাবলেটে হেডার উপচে পড়ছিল (Resources যোগ করার পর), ঠিক করা হয়েছে: ট্যাবলেটে Resources ও Settings আইকন মেনু বাটনে
- [x] Coin carousel (price tape, `MarketTicker`) `lg` এর নিচে (ফোন ও ট্যাবলেট) লুকানো, ডেস্কটপে থাকছে। একই কম্পোনেন্ট Trade ও Markets দুই পেজে, তাই দুই জায়গাতেই লুকিয়েছে। টেপের জন্য রাখা নিচের ফাঁক (`pb-14`) এখন শুধু ডেস্কটপে
- [x] Bottom menu নতুন ডিজাইন: Markets, Trade, Agent, Dashboard (ভিজিটরের জন্য Home) ও More। Bridge, Settings, রিসোর্স পেজ ও থিম "More" শিটে
- [x] Active-state অ্যানিমেশন: সক্রিয় ট্যাব নামসহ পিল হয়ে বড় হয়, বাকিগুলো শুধু আইকন, flex-grow এর ০.৩ সেকেন্ডের মসৃণ পরিবর্তন (স্ক্রিপ্ট ছাড়া), Settings > Motion বন্ধ বা `prefers-reduced-motion` হলে বন্ধ। প্রতিটি টার্গেট ৪৮px, safe-area মানা
- [x] Brand Kit-এর সেকশন নেভিগেশন এখন স্ক্রল থেকে সক্রিয় সেকশন বের করে (আগের IntersectionObserver বড় লাফে ভুল ট্যাব দেখাত) এবং ফোনে সক্রিয় ট্যাবকে দৃশ্যমান রাখে
- [x] ৩৭৫ ও ৭৬৮ প্রস্থে যাচাই: সব পেজে (home, markets, trade, dashboard, agent, bridge, settings, docs, api, sdk, changelog, announcements, brand-kit) বাইরে-উপচে-পড়া উপাদান নেই। এই পরীক্ষায় Docs ও API-র গ্রিড ট্র্যাক ফোনে ৯০০px এ ফুলে যাচ্ছিল, `minmax(0,1fr)` দিয়ে ঠিক করা
- [x] মোবাইল স্ক্রিনশট ও মকআপ সেকশন (শর্তসাপেক্ষ ধাপ, Phase 4 যাচাইয়ের পর): ব্যাকএন্ড চালু রেখে `scripts/brand/capture-mobile.ts` দিয়ে আসল অ্যাপের ৫টি স্ক্রিন (Home, Markets, Trade, Agent, More) হালকা ও গাঢ় থিমে তোলা (৩৯০x৮৪৪, ২x), `build-mobile.ts` দিয়ে দুটি showcase ছবি (২৪০০x১৩৫০), Brand Kit-এ নতুন "Mobile" সেকশন (`BrandMobile.tsx`), zip-এ `mobile/`। স্ক্রিনশটগুলো আসল (Arc Testnet, ওয়ালেট সংযুক্ত নয়, তোলার সময়ের লাইভ দাম) এবং পেজে তা স্পষ্ট লেখা। ডেস্কটপের জন্য Phase 6 দেখুন

## Phase 5: যাচাই ও ডকুমেন্ট

- [x] `bun run typecheck` পাস, `bunx oxlint .` শুধু আগের একটি warning (`server/indexer/runtime.ts:13`), ডকস লিংক চেকার ০ ভাঙা
- [x] `bun test`: ১৪৩০ পাস, ২৫ skip (Redis ও Postgres), ০ ব্যর্থ। প্রথম চালানোয় `tests/csp-hosts.test.ts` ধরেছিল যে নতুন পেজগুলোতে `https://fonts.google.com` লিংক ও দুটি `https://...` প্লেসহোল্ডার আছে; ফন্ট-লিংক লিংক-মাত্র হোস্ট হিসেবে তালিকায় যোগ ও প্লেসহোল্ডার বদলানো হয়েছে
- [x] ব্রাউজারে প্রতিটি নতুন পেজ খোলা হয়েছে, console এ আমাদের কোডের কোনো নতুন error নেই (শুধু ব্যাকএন্ড বন্ধ থাকায় `/api/health` 500)। Docs পেজে একটি effect-এর ভুল ধরা পড়েছিল ও ঠিক হয়েছে
- [x] `docs/`, `DESIGN.md`, `AGENTS.md` হালনাগাদ (`docs/brand-kit.md` নতুন)
- [x] চূড়ান্ত রিপোর্ট (বাংলায়, চ্যাটে)

## Phase 6: অ্যাপের রং নতুন প্যালেটে, ডেস্কটপ স্ক্রিনশট, Docker (2026-12-20)

- [x] অ্যাপের নিজস্ব রং টোকেন নতুন প্যালেটে: হালকা থিমে `--brand` Indigo `81 49 250` (কার্ডের ওপর ৬.৬:১), গাঢ় থিমে `--brand` ও `--ring` Periwinkle `127 160 250` (কার্ডের ওপর ৭.৪:১)। গাঢ় থিমের পৃষ্ঠতল আগের মতো নিরপেক্ষ obsidian, কারণ সেটা আগের সিদ্ধান্ত
- [x] Settings-এর অ্যাকসেন্ট: Ink, Indigo, Violet, Lilac, Periwinkle। সংরক্ষিত কী (`primary`, `violet`, `lavender`, `glow`) বদলায়নি, তাই আগে বেছে রাখা পছন্দ নষ্ট হয়নি। `DESIGN.md`, `palette.ts`, `cover.tsx`, `Footer.tsx` ও Settings-এর ব্যাখ্যা-লেখা মিলিয়ে দেওয়া হয়েছে
- [x] ডেস্কটপ স্ক্রিনশট: `scripts/brand/cdp.ts` (ভাগ করা DevTools সহায়ক, মোবাইল ক্যাপচারও এখন এটাই ব্যবহার করে), `capture-desktop.ts` দিয়ে ৪টি স্ক্রিন (Home, Markets, Trade, Agent) হালকা ও গাঢ় থিমে, ১৪৪০x৯০০, ১.৫x। Trade Arc **Mainnet**-এ তোলা, কারণ চার্টের আসল পুল সেখানেই; বাকিগুলো Arc Testnet। পেজে এটা স্পষ্ট লেখা। ওয়ালেট সংযুক্ত নয়, তোলার সময়ের লাইভ দাম
- [x] `build-desktop.ts` দিয়ে দুটি showcase ছবি (২৪০০x১৩৫০): দুটি ব্রাউজার উইন্ডো, সাধারণ ঠিকানা-বার, কোনো সাজানো ট্রাফিক-লাইট ডট নেই। Brand Kit-এ নতুন "Desktop" সেকশন (`BrandDesktop.tsx`), zip-এ `desktop/` (এখন ১৩৬টি ফাইল, প্রায় ২২ MB)
- [x] Docker `tactora-local` নতুন কোডে: `docker compose --env-file .env.stack -f docker-compose.yml -f docker-compose.local.yml -p tactora-local up -d --build`। web ইমেজের `make-zip.ts` ধাপ পাস (১৩৬টি ফাইল, ২২.১৪ MB), `vite build` পাস। ছয়টি কনটেইনার নতুন ইমেজে আবার চালু, Postgres ও Redis আগের ডেটাসহ অপরিবর্তিত, সব আটটি healthy। `http://localhost:8080` এ নতুন Brand kit (Desktop ট্যাব), zip (লোকাল বিল্ডের সাথে বাইট-বাইট একই আকার), `/api/health` 200। নতুন লগে কোনো error নেই

## সিদ্ধান্ত ও টীকা

- ব্রাঞ্চ: আগের ব্রাঞ্চ `feat/m1-1-alerting-watchdog` এ ৭টি কমিট আছে যেগুলোর কোনো PR নেই। সেগুলো সেখানেই থাকছে, এই কাজ আলাদা ব্রাঞ্চে যাতে ডিজাইন PR আলাদা থাকে।
- ফন্ট ডাউনলোড: আমি কোনো ফন্ট ফাইল ডাউনলোড করছি না। বর্তমান সাইট যেভাবে DM Sans আনে (Google Fonts, `index.html`) সেভাবেই নতুন ফন্ট আসবে। CSP আগের মতোই।
- কমিট বা push: ব্যবহারকারী না বলা পর্যন্ত করা হবে না।

## আপডেট ২০২৬-১২-২০: শুধু Indigo প্যালেট (রাউটিং ও ইন্ডিগো কাজের ধাপ ২)

- [x] বেগুনি পুরোপুরি বাদ: Violet, Orchid, Lilac ও তাদের মধ্যকার গ্রেডিয়েন্ট প্যালেট, টোকেন, লোগো ও সব ছবি থেকে সরানো হয়েছে। এখন একটাই রঙ (Indigo `#5131FA`), তার স্কেল (৫০ থেকে ৯৫০, Tailwind-এ `tactora-indigo-50` থেকে `-950`), পাশে ঠান্ডা হালকা নীল Periwinkle `#7FA0FA`, আর Deep `#0A0A29`, Ink, Mist।
- [x] লোগো: একই চার ব্লেড, কিন্তু রঙ শুধু Indigo-র চার টোনে (ওপরের ব্লেড ব্র্যান্ড রং, কান্ড এক শেড গাঢ়, ভাঁজ সবচেয়ে গাঢ়, শার্ড ঠান্ডা হালকা নীল)। হালকা ও গাঢ় জমির জন্য আলাদা টোন সেট; `Logo.tsx` থিম দেখে নিজেই বেছে নেয়। ফেভিকন ও অ্যাপ আইকন নতুন করে তৈরি (`make-ico.ts`)।
- [x] "Stacked, dark" টাইল ও ফাইল মুছে ফেলা হয়েছে। Stacked এখন হালকা জমিতে রঙিন, আর Indigo জমিতে সাদা।
- [x] ভিড় কমানো: স্ট্যাটিক ইমেজ ৭ থেকে ৩ (প্যাটার্ন, ম্যাক্রো বার, স্কোয়ার, স্টোরি বাদ), অ্যাভাটার ১২ থেকে ৬, মোশন ক্লিপ ৬ থেকে ৪ (pulse ও drift বাদ)। হিরো থেকে গ্লো/গ্রেডিয়েন্ট সরিয়ে সমতল Deep জমি।
- [x] Colour সেকশনে গ্রেডিয়েন্টের জায়গায় "Indigo scale", Typography সেকশনে "Type colours" (Ink, Indigo, Periwinkle, কন্ট্রাস্টসহ)।
- [ ] Mobile ও Desktop সেকশনের স্ক্রিনশটে এখনও আগের লোগো দেখা যায়; ল্যান্ডিং পেজ নতুন করে সাজানোর পর সব স্ক্রিনশট একসাথে আবার তোলা হবে।

### ধাপ ৩: ব্র্যান্ড ভিডিও (২০২৬-১২-২০)

- [x] চারটি ব্র্যান্ড ফিল্ম: `hero-loop` (1600x500, ৮ সেকেন্ড), `lockup-dark` (৫ সেকেন্ড), `blades-light` (১০ সেকেন্ড), `mark-indigo` (720x720, ৬ সেকেন্ড)। প্রতিটির WebM, MP4 ও পোস্টার `public/brand/video/` এ; আকার ১৭০ থেকে ৭০০ KB।
- [x] কোনো ডাউনলোড বা ffmpeg লাগেনি: ফ্রেম ক্যানভাসে লোগোর জ্যামিতি থেকে আঁকা, হেডলেস Chrome এর WebCodecs এনকোড করে, দুটি ছোট muxer ফাইল লেখে। বানাতে: `bun scripts/brand/video/build-video.ts`।
- [x] `/markets` এর hero এখন `hero-loop` চালায়; পুরনো `markets-hero*.webp` ছবি মুছে ফেলা হয়েছে।
- [x] Brand kit এর Motion সেকশনে "Films" অংশ (প্লেয়ার, ডাউনলোড, embed কোড) ও জিপে `video/` ফোল্ডার।
- [ ] আসল iPhone Safari তে MP4 চালিয়ে দেখা হয়নি (Chrome এ ডিকোড যাচাই হয়েছে)।

### ধাপ ৪ ও ৫: ফুটার ও ল্যান্ডিং পেজ (২০২৬-১২-২০)

- [x] ফুটার নতুন করে বানানো: সমতল গাঢ় ইন্ডিগো কার্ড, Font Awesome Free আইকন (অফিসিয়াল `@fortawesome` npm প্যাকেজ, bundle এর ভেতরে, CDN নয়), গোল সোশ্যাল বাটন, প্রতিটি লিংকের সামনে ছোট আইকন, নিজেদের পেজের লিংক আসল ঠিকানা।
- [x] ল্যান্ডিং পেজ এডিটোরিয়াল ধাঁচে নতুন করে সাজানো: বড় লেখা, বক্সের বদলে সরু রেখা, একটাই ইন্ডিগো অ্যাকসেন্ট, ব্যাকগ্রাউন্ড অপরিবর্তিত। হিরো, ব্লেডস-লাইট ও মার্ক-ইন্ডিগো ভিডিও ব্যবহার হয়েছে।
- [x] একটি পুরনো ভুল ঠিক হয়েছে: হিরোর প্রম্পট "buy ... when the price drops 5%" কে Market buy দেখাত; এখন Agent এর মতোই Limit buy দেখায়।
- [ ] Mobile ও Desktop সেকশনের স্ক্রিনশট নতুন লোগো দিয়ে আবার তোলা বাকি (ধাপ ৬)।

### ধাপ ৬: চূড়ান্ত যাচাই (২০২৬-১২-২০)

- [x] Mobile ও Desktop সেকশনের সব স্ক্রিনশট নতুন লোগো দিয়ে আবার তোলা হয়েছে (ফোন ১০টি, ডেস্কটপ ৮টি) এবং চারটি শোকেস ছবি আবার বানানো হয়েছে; জিপ নতুন করে তৈরি।
- [x] টাইপচেক, দুই ধরনের lint, ১৪৩৯টি টেস্ট পাস, লিংক চেক ০টি ভাঙা।
- [x] `/`, `/markets`, `/brand-kit` ও ফুটারসহ পেজ ডেস্কটপ (১২৮০) ও ফোন (৩৯০) মাপে দেখা হয়েছে; অনুভূমিক ওভারফ্লো নেই, ব্যর্থ রিকোয়েস্ট নেই।
- [ ] আসল iPhone Safari তে ভিডিও ও ফুটার দেখা হয়নি।
