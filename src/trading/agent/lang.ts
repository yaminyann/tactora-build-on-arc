/**
 * Language support for the Agent chat: English, Bangla, Banglish (Bangla in Latin letters), Hindi and Hinglish.
 *
 * Everything here is fixed text and fixed word lists, so it runs on the device, costs nothing and cannot invent a fact:
 *   - detectLanguage()   picks the language of a message from its script and a few hundred common words
 *   - normalizeForRules() rewrites known Bangla and Hindi words (and digits) to the English words the command rules know
 *   - readLookup()       turns a plain request to see balance, orders, history, fees or a price into a read-only intent
 *   - tr()               the reply templates; numbers, prices and fees are slotted in by code from live data, never written here
 *
 * A phrase with no translation falls back to English, so a missing entry never shows a blank.
 */
import type { Intent } from './parser'

export type Lang = 'en' | 'bn' | 'banglish' | 'hi' | 'hinglish'

const BENGALI = /[ঀ-৿]/
const DEVANAGARI = /[ऀ-ॿ]/

const BANGLISH_WORDS = new Set(
  'ami amar amader tumi tomar apni apnar koto kemon kothay keno kibhabe dekhao dekhau dekhan dekhi koro korbo korun kore dao daw den dite lagbe lagche ache achhe nai nei hobe hoy holo hoyeche taka kinbo kinte kinun kena bikri bechbo kharoch khoroch jeno shudhu ekta kichu bolo bolun amake bujhi bujhlam kintu ebar tahole dam ekhon ekhono pathao pathan theke jonno er ke ta gula guli sob shob kon kono'.split(' '),
)
const HINGLISH_WORDS = new Set(
  'kya mera meri mere mujhe mujhko aap aapka apka kitna kitni kitne dikhao dikhaiye dikha batao bataiye bata hai hain nahi nahin karo kijiye karna chahiye kharido kharidna kharidu bechna paisa rupaye kaise kyun abhi sab thoda ka ki ke ko se mein par aur lekin kab kahan wala wali'.split(' '),
)

/** Which language a message is written in. Script wins; Latin text is scored against the Bangla and Hindi word lists. */
export function detectLanguage(text: string): Lang {
  if (BENGALI.test(text)) return 'bn'
  if (DEVANAGARI.test(text)) return 'hi'
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean)
  let bn = 0
  let hi = 0
  for (const w of words) {
    if (BANGLISH_WORDS.has(w)) bn += 1
    if (HINGLISH_WORDS.has(w)) hi += 1
  }
  if (bn === 0 && hi === 0) return 'en'
  // Shared short words ("ki", "ke") score for both; the more specific list decides, and a tie stays English.
  if (bn > hi) return 'banglish'
  if (hi > bn) return 'hinglish'
  return 'en'
}

// ---------- understanding other languages ----------

const DIGITS: Record<string, string> = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9', '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' }

/** Word (any script) to the English rule word. Only words whose meaning is certain are listed. */
const WORDS: [RegExp, string][] = [
  // buy / sell
  [/(কিনব|কিনবো|কিনতে|কিনুন|কিনে|কিনি)/g, ' buy '],
  [/(বিক্রি|বেচব|বেচবো|বেচতে|বেচুন)/g, ' sell '],
  [/(खरीदो|खरीदना|खरीदूं|खरीदें|खरीद)/g, ' buy '],
  [/(बेचो|बेचना|बेचूं|बेचें|बेच)/g, ' sell '],
  [/\b(kinbo|kinte|kinun|kena|kino)\b/g, ' buy '],
  [/\b(bechbo|bikri|bikroy)\b/g, ' sell '],
  [/\b(kharido|kharidna|kharidu|khareedo|khareed|kharid)\b/g, ' buy '],
  [/\b(bechna|bechu|bechiye)\b/g, ' sell '],
  // quote currency
  [/(ডলার|ইউএসডিসি)/g, ' usdc '],
  [/(डॉलर|यूएसडीसी)/g, ' usdc '],
]

/** Digits to ASCII and known buy, sell and currency words to English, so the normal rules can read the message. */
export function normalizeForRules(text: string): string {
  let t = text.replace(/[০-৯०-९]/g, (d) => DIGITS[d] ?? d)
  for (const [re, to] of WORDS) t = t.replace(re, to)
  return t.replace(/\s+/g, ' ').trim()
}

const has = (t: string, words: string[]) => words.some((w) => t.includes(w))

const BALANCE = ['balance', 'bal ', 'wallet', 'holdings', 'ব্যালেন্স', 'ব্যালান্স', 'बैलेंस', 'बैलेन्स', 'koto taka', 'kitna paisa', 'kitne paise', 'ki ache', 'কত টাকা', 'কত আছে', 'कितना पैसा', 'कितने पैसे']
const ORDERS = ['my orders', 'open orders', 'orders', 'order list', ' order ', 'অর্ডার', 'অর্ডারগুলো', 'ऑर्डर', 'आर्डर']
const HISTORY = ['history', 'transactions', 'transaction', 'past trades', 'my trades', 'trade log', 'activity', 'itihash', 'itihas', 'লেনদেন', 'ইতিহাস', 'হিস্ট্রি', 'इतिहास', 'हिस्ट्री', 'लेनदेन']
const FEES = ['fees', 'fee', 'charges', 'charge', 'platform fee', 'kharoch', 'khoroch', 'shulk', 'ফি', 'ফী', 'খরচ', 'চার্জ', 'फीस', 'शुल्क', 'चार्ज']
const PNL = ['pnl', 'profit', 'loss', 'win rate', 'performance', 'how am i doing', 'labh', 'lav ', 'loksan', 'munafa', 'nuksan', 'লাভ', 'ক্ষতি', 'মুনাফা', 'লস', 'मुनाफ़ा', 'मुनाफा', 'नफा', 'नुकसान', 'फायदा']
const VOLUME = ['volume', 'turnover', 'ভলিউম', 'वॉल्यूम']
const ALLOCATION = ['allocation', 'portfolio split', 'my portfolio', 'অ্যালোকেশন', 'अलोकेशन', 'एलोकेशन', 'portfolio']
const PRICE_WORDS = ['price', 'dam ', 'daam', 'kimat', 'bhav', 'দাম', 'মূল্য', 'কত দাম', 'कीमत', 'भाव', 'दाम', 'क़ीमत']
const SHOW = ['show', 'see', 'list', 'how much', 'dekhao', 'dekhau', 'dekhan', 'dekhi', 'dikhao', 'dikhaiye', 'dikha', 'batao', 'bataiye', 'koto', 'kitna', 'kitne', 'দেখাও', 'দেখান', 'দেখি', 'কত', 'दिखाओ', 'दिखाइए', 'बताओ', 'बताइए', 'कितना', 'কি কি', 'my ', 'amar', 'amader', 'mera', 'meri', 'আমার', 'मेरा', 'मेरी', 'मेरे']

/**
 * A request to read something, in any supported language, as a read-only intent. Returns null for anything else, so only
 * look-ups are ever answered this way; every action still goes through the strict grammar, the readback and the wallet.
 * `tokens` are the listed symbols, used to find which token a price question is about.
 */
export function readLookup(raw: string, tokens: string[]): Intent | null {
  const t = ` ${normalizeForRules(raw).toLowerCase()} `
  if (t.length > 160) return null
  // An action word means the user wants to do something, not look something up.
  if (/\b(buy|sell|limit|stop|take profit|dca|oco|trailing|cancel|pause|resume)\b/.test(t)) return null
  const asks = has(t, SHOW) || t.trim().split(/\s+/).length <= 3
  if (has(t, HISTORY)) return { kind: 'history', page: pageOf(t) }
  if (has(t, FEES)) return { kind: 'fees', page: pageOf(t) }
  if (has(t, PNL)) return { kind: 'pnl' }
  if (has(t, VOLUME)) return { kind: 'volume' }
  if (has(t, ALLOCATION)) return { kind: 'allocation' }
  if (has(t, PRICE_WORDS)) {
    const sym = tokens.find((s) => new RegExp(`(^|[^a-z0-9])${s.toLowerCase()}([^a-z0-9]|$)`).test(t))
    if (sym) return { kind: 'price', token: sym }
    return null
  }
  if (asks && has(t, BALANCE)) return { kind: 'balance' }
  if (asks && has(t, ORDERS)) return { kind: 'orders' }
  return null
}

function pageOf(t: string): number {
  const m = /(?:page|পেজ|पेज|pg)\s*(\d{1,4})/.exec(t)
  return m ? Math.max(1, Number(m[1])) : 1
}

// ---------- reply templates ----------

type Entry = Partial<Record<Lang, string>> & { en: string }

const P = {
  connectBalance: { en: 'Connect your wallet to see balances.', bn: 'ব্যালেন্স দেখতে আপনার ওয়ালেট কানেক্ট করুন।', banglish: 'Balance dekhte apnar wallet connect korun.', hi: 'बैलेंस देखने के लिए अपना वॉलेट कनेक्ट करें।', hinglish: 'Balance dekhne ke liye apna wallet connect karein.' },
  connectOrders: { en: 'Connect your wallet to see your orders.', bn: 'অর্ডার দেখতে আপনার ওয়ালেট কানেক্ট করুন।', banglish: 'Order dekhte apnar wallet connect korun.', hi: 'ऑर्डर देखने के लिए अपना वॉलेट कनेक्ट करें।', hinglish: 'Order dekhne ke liye apna wallet connect karein.' },
  connectHistory: { en: 'Connect your wallet to see your history.', bn: 'ইতিহাস দেখতে আপনার ওয়ালেট কানেক্ট করুন।', banglish: 'History dekhte apnar wallet connect korun.', hi: 'इतिहास देखने के लिए अपना वॉलेट कनेक्ट करें।', hinglish: 'History dekhne ke liye apna wallet connect karein.' },
  noOrders: { en: 'You have no open orders or DCA plans.', bn: 'আপনার কোনো খোলা অর্ডার বা DCA প্ল্যান নেই।', banglish: 'Apnar kono open order ba DCA plan nei.', hi: 'आपके कोई खुले ऑर्डर या DCA प्लान नहीं हैं।', hinglish: 'Aapke koi open order ya DCA plan nahin hain.' },
  accountValue: { en: 'Account value', bn: 'অ্যাকাউন্টের মূল্য', banglish: 'Account value', hi: 'खाते का मूल्य', hinglish: 'Account value' },
  available: { en: 'Available', bn: 'ব্যবহারযোগ্য', banglish: 'Available', hi: 'उपलब्ध', hinglish: 'Available' },
  inOrders: { en: 'In orders', bn: 'অর্ডারে আটকে', banglish: 'Order-e aatke', hi: 'ऑर्डर में', hinglish: 'Orders mein' },
  historyTitle: { en: 'Your trades, newest first', bn: 'আপনার ট্রেড, নতুনগুলো আগে', banglish: 'Apnar trade, notun gulo age', hi: 'आपके ट्रेड, नए पहले', hinglish: 'Aapke trades, naye pehle' },
  feesTitle: { en: 'What your trades cost, newest first', bn: 'আপনার ট্রেডে কত খরচ হয়েছে, নতুনগুলো আগে', banglish: 'Apnar trade-e koto khoroch hoyeche, notun gulo age', hi: 'आपके ट्रेड पर कितना खर्च हुआ, नए पहले', hinglish: 'Aapke trades par kitna kharch hua, naye pehle' },
  noTrades: { en: 'No trades yet. Filled orders, DCA buys and market swaps will appear here.', bn: 'এখনো কোনো ট্রেড নেই। পূর্ণ হওয়া অর্ডার, DCA ক্রয় আর মার্কেট সোয়াপ এখানে দেখা যাবে।', banglish: 'Ekhono kono trade nei. Fill hoye jawa order, DCA buy ar market swap ekhane dekha jabe.', hi: 'अभी कोई ट्रेड नहीं है। पूरे हुए ऑर्डर, DCA खरीद और मार्केट स्वैप यहाँ दिखेंगे।', hinglish: 'Abhi koi trade nahin hai. Fill hue orders, DCA buys aur market swaps yahan dikhenge.' },
  historyDown: { en: 'I cannot load your history right now: the history service is not available. I will not guess numbers, so please try again in a moment.', bn: 'এই মুহূর্তে ইতিহাস আনতে পারছি না: হিস্ট্রি সার্ভিস পাওয়া যাচ্ছে না। আমি অনুমানে সংখ্যা বলব না, একটু পরে আবার চেষ্টা করুন।', banglish: 'Ekhon history ante parchi na: history service paowa jacche na. Ami anuman kore songkha bolbo na, ektu pore abar chesta korun.', hi: 'अभी इतिहास नहीं ला पा रहा हूँ: हिस्ट्री सेवा उपलब्ध नहीं है। मैं अंदाज़े से संख्याएँ नहीं बताऊँगा, थोड़ी देर बाद फिर कोशिश करें।', hinglish: 'Abhi history nahin la pa raha: history service available nahin hai. Main andaze se numbers nahin bataunga, thodi der baad dobara try karein.' },
  pageOf: { en: 'Page {page} of {pages}, {total} in total.', bn: 'পেজ {page}/{pages}, মোট {total}টি।', banglish: 'Page {page}/{pages}, mot {total} ta.', hi: 'पेज {page}/{pages}, कुल {total}।', hinglish: 'Page {page}/{pages}, kul {total}.' },
  gasNote: { en: 'Gas is the filling transaction\'s. The keeper pays it and the flat fee covers it, so it is not added to your total. A dash means the logs cannot say.', bn: 'গ্যাস হলো ফিল করা ট্রানজ্যাকশনের। কিপার দেয় আর ফ্ল্যাট ফি তা মেটায়, তাই আপনার মোটে যোগ হয়নি। ড্যাশ মানে লগ থেকে জানা যায় না।', banglish: 'Gas holo fill kora transaction er. Keeper ta dey ar flat fee ta metay, tai apnar total-e jog hoyni. Dash mane log theke jana jay na.', hi: 'गैस भरने वाले ट्रांज़ैक्शन की है। कीपर देता है और फ्लैट फीस उसे कवर करती है, इसलिए आपके कुल में नहीं जुड़ी। डैश का मतलब लॉग से पता नहीं चलता।', hinglish: 'Gas fill karne wale transaction ki hai. Keeper deta hai aur flat fee use cover karti hai, isliye aapke total mein nahin judi. Dash ka matlab logs se pata nahin chalta.' },
  noPrice: { en: 'I could not read a price for {symbol} right now.', bn: 'এই মুহূর্তে {symbol} এর দাম পড়তে পারছি না।', banglish: 'Ekhon {symbol} er dam porte parchi na.', hi: 'अभी {symbol} की कीमत नहीं पढ़ पा रहा हूँ।', hinglish: 'Abhi {symbol} ki price nahin padh pa raha.' },
  // Order confirmation card
  reviewTitle: { en: 'Review before you sign', bn: 'সাইন করার আগে দেখে নিন', banglish: 'Sign korar age dekhe nin', hi: 'साइन करने से पहले देख लें', hinglish: 'Sign karne se pehle dekh lein' },
  proposalNote: { en: 'This is a proposal. Nothing has been sent, and nothing runs until you approve it in your wallet.', bn: 'এটি একটি প্রস্তাব। কিছুই পাঠানো হয়নি, আর আপনি ওয়ালেটে অনুমোদন না করা পর্যন্ত কিছুই চলবে না।', banglish: 'Eta ekta proposal. Kichu pathano hoyni, ar apni wallet-e approve na korle kichu cholbe na.', hi: 'यह एक प्रस्ताव है। कुछ भेजा नहीं गया है, और आपके वॉलेट में मंज़ूरी देने तक कुछ नहीं चलेगा।', hinglish: 'Yeh ek proposal hai. Kuch bheja nahin gaya, aur aapke wallet mein approve karne tak kuch nahin chalega.' },
  confirmSign: { en: 'Confirm and sign', bn: 'নিশ্চিত করে সাইন করুন', banglish: 'Confirm kore sign korun', hi: 'पुष्टि करें और साइन करें', hinglish: 'Confirm karke sign karein' },
  cancel: { en: 'Cancel', bn: 'বাতিল', banglish: 'Cancel', hi: 'रद्द करें', hinglish: 'Cancel' },
  edit: { en: 'Edit', bn: 'সম্পাদনা', banglish: 'Edit', hi: 'बदलें', hinglish: 'Edit' },
  feeBreakdown: { en: 'Fee breakdown', bn: 'ফি-এর হিসাব', banglish: 'Fee-er hishab', hi: 'फीस का हिसाब', hinglish: 'Fee ka hisaab' },
  protocolFee: { en: 'Protocol fee', bn: 'প্রটোকল ফি', banglish: 'Protocol fee', hi: 'प्रोटोकॉल फीस', hinglish: 'Protocol fee' },
  flatFee: { en: 'Flat keeper fee', bn: 'ফ্ল্যাট কিপার ফি', banglish: 'Flat keeper fee', hi: 'फ्लैट कीपर फीस', hinglish: 'Flat keeper fee' },
  totalFees: { en: 'Total fees', bn: 'মোট ফি', banglish: 'Mot fee', hi: 'कुल फीस', hinglish: 'Kul fee' },
  smallOrder: { en: 'Small order: the fees are about {pct} of it, more than your slippage limit of {slip}. This order may never fill. Raise the slippage in Settings or use a larger amount.', bn: 'ছোট অর্ডার: ফি প্রায় {pct}, যা আপনার স্লিপেজ সীমা {slip} এর চেয়ে বেশি। এই অর্ডার হয়তো কখনোই ফিল হবে না। সেটিংসে স্লিপেজ বাড়ান অথবা বড় অঙ্ক দিন।', banglish: 'Choto order: fee prai {pct}, ja apnar slippage limit {slip} er cheye beshi. Ei order hoyto kokhono fill hobe na. Settings-e slippage baran othoba boro amount din.', hi: 'छोटा ऑर्डर: फीस लगभग {pct} है, जो आपकी स्लिपेज सीमा {slip} से ज़्यादा है। यह ऑर्डर शायद कभी भरे ही नहीं। सेटिंग्स में स्लिपेज बढ़ाएँ या बड़ी रकम रखें।', hinglish: 'Chhota order: fee lagbhag {pct} hai, jo aapki slippage limit {slip} se zyada hai. Yeh order shayad kabhi fill na ho. Settings mein slippage badhayein ya bada amount rakhein.' },
  cancelled: { en: 'Cancelled. Nothing was sent.', bn: 'বাতিল করা হয়েছে। কিছুই পাঠানো হয়নি।', banglish: 'Cancel kora hoyeche. Kichu pathano hoyni.', hi: 'रद्द किया गया। कुछ भेजा नहीं गया।', hinglish: 'Cancel kiya gaya. Kuch bheja nahin gaya.' },
  nothingWaiting: { en: 'There is nothing waiting for a yes. Send a command first.', bn: 'হ্যাঁ বলার মতো কিছু অপেক্ষায় নেই। আগে একটি কমান্ড পাঠান।', banglish: 'Haan bolar moto kichu opekkhay nei. Age ekta command pathan.', hi: 'हाँ कहने के लिए कुछ इंतज़ार में नहीं है। पहले कोई कमांड भेजें।', hinglish: 'Haan kehne ke liye kuch intezaar mein nahin hai. Pehle koi command bhejein.' },
  oldProposal: { en: 'Earlier proposal. Ask again for a fresh quote.', bn: 'আগের প্রস্তাব। নতুন কোটের জন্য আবার বলুন।', banglish: 'Ager proposal. Notun quote-er jonno abar bolun.', hi: 'पहले का प्रस्ताव। नया कोट पाने के लिए फिर से कहें।', hinglish: 'Pehle ka proposal. Naya quote paane ke liye dobara kahein.' },
  modelOff: { en: 'I can only answer in English for this one because the language model is off. Commands and look-ups work in your language.', bn: 'ল্যাঙ্গুয়েজ মডেল বন্ধ থাকায় এটির উত্তর শুধু ইংরেজিতে দিতে পারছি। কমান্ড আর দেখার অনুরোধ আপনার ভাষাতেই চলে।', banglish: 'Language model bondho thakay eta shudhu English-e uttor dite parchi. Command ar dekhar request apnar bhashatei cholbe.', hi: 'लैंग्वेज मॉडल बंद होने से इसका जवाब सिर्फ़ अंग्रेज़ी में दे सकता हूँ। कमांड और देखने के अनुरोध आपकी भाषा में चलते हैं।', hinglish: 'Language model band hone se iska jawab sirf English mein de sakta hoon. Commands aur dekhne ke requests aapki bhasha mein chalte hain.' },
  // Voice
  voiceConfirm: { en: 'I heard that as a yes, but a spoken yes cannot sign anything. Tap Confirm and sign on the card to approve it.', bn: 'আমি এটাকে হ্যাঁ শুনেছি, কিন্তু মুখের হ্যাঁ দিয়ে কিছু সাইন হয় না। অনুমোদন করতে কার্ডের Confirm and sign চাপুন।', banglish: 'Ami eta ke haan shunechi, kintu mukher haan diye kichu sign hoy na. Approve korte card-er Confirm and sign chapun.', hi: 'मैंने इसे हाँ सुना, लेकिन बोलकर दी गई हाँ से कुछ साइन नहीं होता। मंज़ूरी के लिए कार्ड पर Confirm and sign दबाएँ।', hinglish: 'Maine ise haan suna, lekin bolkar di gayi haan se kuch sign nahin hota. Approve karne ke liye card par Confirm and sign dabayein.' },
  voiceEmpty: { en: 'I did not hear anything. Tap the microphone and try again.', bn: 'কিছু শুনতে পাইনি। মাইক্রোফোন চেপে আবার বলুন।', banglish: 'Kichu shunte pai ni. Microphone chepe abar bolun.', hi: 'कुछ सुनाई नहीं दिया। माइक्रोफ़ोन दबाकर फिर बोलें।', hinglish: 'Kuch sunai nahin diya. Microphone dabakar phir bolein.' },
  voiceDenied: { en: 'The browser blocked the microphone. Allow it for this site in the address bar, then try again. Typing still works.', bn: 'ব্রাউজার মাইক্রোফোন আটকে দিয়েছে। অ্যাড্রেস বার থেকে এই সাইটের জন্য অনুমতি দিয়ে আবার চেষ্টা করুন। টাইপ করা চলবে।', banglish: 'Browser microphone atke diyeche. Address bar theke ei site-er jonno permission diye abar chesta korun. Type kora cholbe.', hi: 'ब्राउज़र ने माइक्रोफ़ोन रोक दिया है। एड्रेस बार में इस साइट के लिए अनुमति देकर फिर कोशिश करें। टाइप करना चालू है।', hinglish: 'Browser ne microphone rok diya hai. Address bar mein is site ke liye permission dekar dobara try karein. Typing chalu hai.' },
  voiceFailed: { en: 'Voice input did not work this time. Typing still works.', bn: 'এবার ভয়েস ইনপুট কাজ করেনি। টাইপ করা চলবে।', banglish: 'Ebar voice input kaj kore ni. Type kora cholbe.', hi: 'इस बार वॉइस इनपुट काम नहीं किया। टाइप करना चालू है।', hinglish: 'Is baar voice input kaam nahin kiya. Typing chalu hai.' },
  voiceUnsupported: { en: 'This browser cannot record audio. Typing still works.', bn: 'এই ব্রাউজার অডিও রেকর্ড করতে পারে না। টাইপ করা চলবে।', banglish: 'Ei browser audio record korte pare na. Type kora cholbe.', hi: 'यह ब्राउज़र ऑडियो रिकॉर्ड नहीं कर सकता। टाइप करना चालू है।', hinglish: 'Yeh browser audio record nahin kar sakta. Typing chalu hai.' },
  spokenTable: { en: 'Here are {count} of your {total} entries, page {page} of {pages}. The details are on screen.', bn: 'আপনার মোট {total}টির মধ্যে {count}টি দেখাচ্ছি, পেজ {page}/{pages}। বিস্তারিত স্ক্রিনে আছে।', banglish: 'Apnar mot {total} tir moddhe {count} ti dekhachchi, page {page}/{pages}. Details screen-e ache.', hi: 'आपकी कुल {total} में से {count} दिखा रहा हूँ, पेज {page}/{pages}। ब्योरा स्क्रीन पर है।', hinglish: 'Aapki kul {total} mein se {count} dikha raha hoon, page {page}/{pages}. Details screen par hai.' },
  spokenProposal: { en: '{title}. Total fees {fees}. Review the card and tap Confirm and sign to approve.', bn: '{title}। মোট ফি {fees}। কার্ড দেখে অনুমোদন করতে Confirm and sign চাপুন।', banglish: '{title}. Mot fee {fees}. Card dekhe approve korte Confirm and sign chapun.', hi: '{title}। कुल फीस {fees}। कार्ड देखकर मंज़ूरी के लिए Confirm and sign दबाएँ।', hinglish: '{title}. Kul fee {fees}. Card dekhkar approve karne ke liye Confirm and sign dabayein.' },
  spokenProposalNoFees: { en: '{title}. Review the card and tap Confirm and sign to approve.', bn: '{title}। কার্ড দেখে অনুমোদন করতে Confirm and sign চাপুন।', banglish: '{title}. Card dekhe approve korte Confirm and sign chapun.', hi: '{title}। कार्ड देखकर मंज़ूरी के लिए Confirm and sign दबाएँ।', hinglish: '{title}. Card dekhkar approve karne ke liye Confirm and sign dabayein.' },
  // Reports: KPI cards, charts and breakdowns
  chipPnl: { en: 'My profit and loss', bn: 'আমার লাভ-ক্ষতি', banglish: 'Amar labh-khoti', hi: 'मेरा मुनाफ़ा-नुकसान', hinglish: 'Mera munafa-nuksan' },
  chipVolume: { en: 'Trading volume', bn: 'ট্রেড ভলিউম', banglish: 'Trade volume', hi: 'ट्रेड वॉल्यूम', hinglish: 'Trade volume' },
  kpiTotalPnl: { en: 'Total PnL', bn: 'মোট লাভ-ক্ষতি', banglish: 'Mot labh-khoti', hi: 'कुल मुनाफ़ा-नुकसान', hinglish: 'Kul munafa-nuksan' },
  kpiRealized: { en: 'Realized', bn: 'অর্জিত', banglish: 'Realized', hi: 'वास्तविक', hinglish: 'Realized' },
  kpiUnrealized: { en: 'Unrealized', bn: 'অনর্জিত', banglish: 'Unrealized', hi: 'अवास्तविक', hinglish: 'Unrealized' },
  kpiWinRate: { en: 'Win rate', bn: 'জেতার হার', banglish: 'Jetar har', hi: 'जीत दर', hinglish: 'Jeet dar' },
  kpiVolume: { en: 'Volume', bn: 'ভলিউম', banglish: 'Volume', hi: 'वॉल्यूम', hinglish: 'Volume' },
  kpiFees: { en: 'Net fees', bn: 'মোট ফি', banglish: 'Mot fee', hi: 'कुल फीस', hinglish: 'Kul fee' },
  kpiTrades: { en: 'Trades', bn: 'ট্রেড', banglish: 'Trade', hi: 'ट्रेड', hinglish: 'Trades' },
  kpiProtocol: { en: 'Protocol fee', bn: 'প্রটোকল ফি', banglish: 'Protocol fee', hi: 'प्रोटोकॉल फीस', hinglish: 'Protocol fee' },
  kpiFlat: { en: 'Flat keeper fee', bn: 'ফ্ল্যাট কিপার ফি', banglish: 'Flat keeper fee', hi: 'फ्लैट कीपर फीस', hinglish: 'Flat keeper fee' },
  kpiGas: { en: 'Gas', bn: 'গ্যাস', banglish: 'Gas', hi: 'गैस', hinglish: 'Gas' },
  reportPnl: { en: 'Your profit and loss', bn: 'আপনার লাভ-ক্ষতি', banglish: 'Apnar labh-khoti', hi: 'आपका मुनाफ़ा-नुकसान', hinglish: 'Aapka munafa-nuksan' },
  reportVolume: { en: 'Your trading volume', bn: 'আপনার ট্রেড ভলিউম', banglish: 'Apnar trade volume', hi: 'आपका ट्रेड वॉल्यूम', hinglish: 'Aapka trade volume' },
  reportFees: { en: 'Where your fees went', bn: 'আপনার ফি কোথায় গেছে', banglish: 'Apnar fee kothay gechhe', hi: 'आपकी फीस कहाँ गई', hinglish: 'Aapki fee kahan gayi' },
  reportAllocation: { en: 'Your allocation', bn: 'আপনার অ্যালোকেশন', banglish: 'Apnar allocation', hi: 'आपका अलोकेशन', hinglish: 'Aapka allocation' },
  chartCurve: { en: 'Realized PnL, running total by day (USDC)', bn: 'অর্জিত লাভ-ক্ষতি, দিনভিত্তিক ক্রমযোজিত (USDC)', banglish: 'Realized labh-khoti, din onujayi jog (USDC)', hi: 'वास्तविक मुनाफ़ा-नुकसान, दिन के हिसाब से जोड़ (USDC)', hinglish: 'Realized munafa-nuksan, din ke hisaab se jod (USDC)' },
  chartDaily: { en: 'Daily volume (USDC)', bn: 'দৈনিক ভলিউম (USDC)', banglish: 'Dainik volume (USDC)', hi: 'दैनिक वॉल्यूम (USDC)', hinglish: 'Daily volume (USDC)' },
  chartByToken: { en: 'Realized PnL by token', bn: 'টোকেন অনুযায়ী অর্জিত লাভ-ক্ষতি', banglish: 'Token onujayi realized labh-khoti', hi: 'टोकन के हिसाब से वास्तविक मुनाफ़ा-नुकसान', hinglish: 'Token ke hisaab se realized munafa-nuksan' },
  chartFeeSplit: { en: 'Fee breakdown (USDC)', bn: 'ফি ব্রেকডাউন (USDC)', banglish: 'Fee breakdown (USDC)', hi: 'फीस ब्रेकडाउन (USDC)', hinglish: 'Fee breakdown (USDC)' },
  chartHoldings: { en: 'Share of your portfolio value', bn: 'পোর্টফোলিওর মূল্যের অংশ', banglish: 'Portfolio value-er ongsho', hi: 'पोर्टफोलियो मूल्य का हिस्सा', hinglish: 'Portfolio value ka hissa' },
  reportEmpty: { en: 'There is nothing to chart yet: no filled trades were found for this wallet.', bn: 'এখনো চার্ট করার মতো কিছু নেই: এই ওয়ালেটের কোনো সম্পন্ন ট্রেড পাওয়া যায়নি।', banglish: 'Ekhono chart korar moto kichu nei: ei wallet-er kono complete trade paoa jayni.', hi: 'चार्ट करने लायक अभी कुछ नहीं है: इस वॉलेट का कोई पूरा ट्रेड नहीं मिला।', hinglish: 'Chart karne layak abhi kuch nahin hai: is wallet ka koi poora trade nahin mila.' },
  reportDown: { en: 'I cannot load your trade data right now: the history service is not available. I will not guess numbers, so please try again in a moment.', bn: 'এই মুহূর্তে আপনার ট্রেড ডেটা আনতে পারছি না: হিস্ট্রি সার্ভিস পাওয়া যাচ্ছে না। আমি অনুমানে সংখ্যা বলব না, একটু পরে আবার চেষ্টা করুন।', banglish: 'Ekhon apnar trade data ante parchi na: history service paowa jacche na. Ami anuman kore songkha bolbo na, ektu pore abar chesta korun.', hi: 'अभी आपका ट्रेड डेटा नहीं ला पा रहा हूँ: हिस्ट्री सेवा उपलब्ध नहीं है। मैं अंदाज़े से संख्याएँ नहीं बताऊँगा, थोड़ी देर बाद फिर कोशिश करें।', hinglish: 'Abhi aapka trade data nahin la pa raha: history service available nahin hai. Main andaze se numbers nahin bataunga, thodi der baad dobara try karein.' },
  noteUnpriced: { en: '{n} token(s) have no price feed, so their open value is left out of Unrealized.', bn: '{n}টি টোকেনের প্রাইস ফিড নেই, তাই তাদের খোলা মূল্য Unrealized থেকে বাদ।', banglish: '{n} ta token-er price feed nei, tai tader open value Unrealized theke baad.', hi: '{n} टोकन का प्राइस फ़ीड नहीं है, इसलिए उनका खुला मूल्य Unrealized से बाहर है।', hinglish: '{n} token ka price feed nahin hai, isliye unka open value Unrealized se bahar hai.' },
  noteUnmatched: { en: '{n} sell(s) were of coins this log never saw bought, so they count in volume but not in profit or win rate.', bn: '{n}টি বিক্রি এমন কয়েনের যার কেনা এই লগে নেই, তাই ভলিউমে ধরা হয়েছে কিন্তু লাভ বা জেতার হারে নয়।', banglish: '{n} ta bikri emon coin-er jar kena ei log-e nei, tai volume-e dhora hoyeche kintu labh ba jetar har-e noy.', hi: '{n} बिक्री ऐसे कॉइन की है जिसकी खरीद इस लॉग में नहीं दिखी, इसलिए वॉल्यूम में गिनी गई, मुनाफ़े या जीत दर में नहीं।', hinglish: '{n} bikri aise coin ki hai jiski kharid is log mein nahin dikhi, isliye volume mein gini gayi, munafe ya jeet dar mein nahin.' },
  noteTruncated: { en: 'Only the newest trades were read, so older ones are missing from these totals.', bn: 'শুধু নতুন ট্রেডগুলো পড়া হয়েছে, তাই পুরোনোগুলো এই মোটে নেই।', banglish: 'Shudhu notun trade gulo pora hoyeche, tai purono gulo ei mot-e nei.', hi: 'सिर्फ़ नए ट्रेड पढ़े गए, इसलिए पुराने इन कुल में नहीं हैं।', hinglish: 'Sirf naye trades padhe gaye, isliye purane in totals mein nahin hain.' },
  noteFeesUnknown: { en: 'For {n} trade(s) the chain logs cannot give the fee (a batch, or a swap with the fee inside its price), so Net fees is at least this much.', bn: '{n}টি ট্রেডের ফি চেইন লগ থেকে জানা যায় না (ব্যাচ, বা দামের ভেতরে ফি থাকা সোয়াপ), তাই মোট ফি অন্তত এতটা।', banglish: '{n} ta trade-er fee chain log theke jana jay na (batch, ba damer bhetore fee thaka swap), tai mot fee ontoto eto.', hi: '{n} ट्रेड की फीस चेन लॉग से पता नहीं चलती (बैच, या कीमत के अंदर फीस वाला स्वैप), इसलिए कुल फीस कम से कम इतनी है।', hinglish: '{n} trade ki fee chain log se pata nahin chalti (batch, ya price ke andar fee wala swap), isliye kul fee kam se kam itni hai.' },
  spokenPnl: { en: 'Your total profit and loss is {total}, with a win rate of {rate}. The charts are on screen.', bn: 'আপনার মোট লাভ-ক্ষতি {total}, জেতার হার {rate}। চার্ট স্ক্রিনে আছে।', banglish: 'Apnar mot labh-khoti {total}, jetar har {rate}. Chart screen-e ache.', hi: 'आपका कुल मुनाफ़ा-नुकसान {total} है, जीत दर {rate}। चार्ट स्क्रीन पर हैं।', hinglish: 'Aapka kul munafa-nuksan {total} hai, jeet dar {rate}. Charts screen par hain.' },
  spokenVolume: { en: 'Your total trading volume is {total} over {trades} trades. The chart is on screen.', bn: 'আপনার মোট ট্রেড ভলিউম {total}, {trades}টি ট্রেডে। চার্ট স্ক্রিনে আছে।', banglish: 'Apnar mot trade volume {total}, {trades} ta trade-e. Chart screen-e ache.', hi: 'आपका कुल ट्रेड वॉल्यूम {total} है, {trades} ट्रेड में। चार्ट स्क्रीन पर है।', hinglish: 'Aapka kul trade volume {total} hai, {trades} trades mein. Chart screen par hai.' },
  spokenFeesTotal: { en: 'Fees so far: {total}. The breakdown is on screen.', bn: 'এ পর্যন্ত মোট ফি {total}। ব্রেকডাউন স্ক্রিনে আছে।', banglish: 'Ei porjonto mot fee {total}. Breakdown screen-e ache.', hi: 'अब तक कुल फीस {total}। ब्रेकडाउन स्क्रीन पर है।', hinglish: 'Ab tak kul fee {total}. Breakdown screen par hai.' },
  spokenAllocation: { en: 'Your largest holding is {name} at {share} of your portfolio. The breakdown is on screen.', bn: 'আপনার সবচেয়ে বড় হোল্ডিং {name}, পোর্টফোলিওর {share}। ব্রেকডাউন স্ক্রিনে আছে।', banglish: 'Apnar shobcheye boro holding {name}, portfolio-r {share}. Breakdown screen-e ache.', hi: 'आपकी सबसे बड़ी होल्डिंग {name} है, पोर्टफोलियो का {share}। ब्रेकडाउन स्क्रीन पर है।', hinglish: 'Aapki sabse badi holding {name} hai, portfolio ka {share}. Breakdown screen par hai.' },
  // Suggestion chips
  chipBalance: { en: 'Show my balance', bn: 'আমার ব্যালেন্স দেখাও', banglish: 'Amar balance dekhao', hi: 'मेरा बैलेंस दिखाओ', hinglish: 'Mera balance dikhao' },
  chipOrders: { en: 'My open orders', bn: 'আমার খোলা অর্ডার', banglish: 'Amar open order', hi: 'मेरे खुले ऑर्डर', hinglish: 'Mere open orders' },
  chipHistory: { en: 'Trade history', bn: 'ট্রেড ইতিহাস', banglish: 'Trade history', hi: 'ट्रेड इतिहास', hinglish: 'Trade history' },
  chipFees: { en: 'What did I pay in fees?', bn: 'ফি কত দিয়েছি?', banglish: 'Fee koto diyechi?', hi: 'मैंने कितनी फीस दी?', hinglish: 'Maine kitni fee di?' },
  chipPrice: { en: 'Price of {symbol}', bn: '{symbol} এর দাম', banglish: '{symbol} er dam', hi: '{symbol} की कीमत', hinglish: '{symbol} ki price' },
  chipNextPage: { en: 'Next page', bn: 'পরের পেজ', banglish: 'Porer page', hi: 'अगला पेज', hinglish: 'Agla page' },
  chipHelp: { en: 'What can you do?', bn: 'তুমি কী কী করতে পারো?', banglish: 'Tumi ki ki korte paro?', hi: 'तुम क्या-क्या कर सकते हो?', hinglish: 'Tum kya kya kar sakte ho?' },
} satisfies Record<string, Entry>

export type PhraseKey = keyof typeof P

/** The phrase in the user's language with `{name}` slots filled from `vars`; English when that language has no entry. */
export function tr(lang: Lang, key: PhraseKey, vars: Record<string, string | number> = {}): string {
  const e = P[key] as Entry
  const text = e[lang] ?? e.en
  return text.replace(/\{(\w+)\}/g, (_m, k: string) => (k in vars ? String(vars[k]) : `{${k}}`))
}
