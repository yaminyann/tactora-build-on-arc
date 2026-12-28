/**
 * Which messages go to the AI when it is on. The rules keep what they are good at: typed commands, buttons and plain trade
 * or look-up sentences, which run at once and for free. Questions that ask for an explanation or an opinion go to the AI even
 * when a command word sits inside them ("why is BTC falling", "explain slippage", "should I sell my ETH?"), and so does
 * everything the rules could only answer with words. With the AI off or unreachable the rules answer as before.
 */

/** The app's own command shapes that contain a question word. Buttons send these, so they stay with the rules. */
const EXACT = /^(why( order)?\s+#?\d{1,9}|why order|compare\s+[a-z0-9]{2,16}\s+(and\s+)?[a-z0-9]{2,16}|[a-z0-9]{2,16}\s+vs\.?\s+[a-z0-9]{2,16})$/i

export const isExactCommand = (text: string): boolean => EXACT.test(text.trim().replace(/[?.!]+$/, ''))

// A trade written as a sentence with a figure ("i would like to sell 3 SOL") is a command, whatever else it says.
const ORDER_SENTENCE = /^(\s*(ok|okay|please|pls|then|now|acha|accha|achha)\b,?)*\s*((can|could|will) you\s+|i\s+(want|would like|wanna)\s+to\s+|i'd like to\s+)?(buy|sell|swap|convert|purchase|dca|limit|stop|trail|trailing|take|oco|protect|set)\b[^?？]*\d/i
// Why one of their own orders has not filled has an exact answer from the contract, which the model does not see.
const OWN_ORDER = /\bwhy\b[^.?!]*\b(my|this)\s+(\w+\s+)?orders?\b/i

// "how much" and "how many" ask for a figure the rules already give.
const LATIN = /\b(why|how(?!\s+(much|many)\b)|explain|should|shall|would|could|compare|difference|versus|risk\w*|safe\w*|danger\w*|advice|advise|suggest\w*|recommend\w*|opinion|think|analy[sz]\w*|summar\w*|meaning|mean|understand|help me|worth it|good|bad|best|worst|better|strong\w*|weak\w*|hot|trending|promising|happening|doing|moving|falling|rising|going (up|down)|valo|bhalo|kharap|acha|accha|achha|cholche|colche|chal rah[aei]|keno|kivabe|kibhabe|kemne|bujha\w*|bojha\w*|uchit|jhuki|jhukhi|poramorsho|kyun|kyu|kyon|kaise|samjha\w*|chahiye|salah|jokhim)\b/i
const OTHER_SCRIPT = /কেন|কী করে|কিভাবে|কীভাবে|কেমনে|বোঝা|বুঝা|উচিত|ঝুঁকি|পরামর্শ|মানে কী|মানে কি|ভালো|খারাপ|সেরা|চলছে|উঠছে|নামছে|পড়ছে|বাড়ছে|কমছে|কোনটা|কোনটি|क्यों|कैसे|समझा|चाहिए|सलाह|जोखिम|मतलब|अच्छा|अच्छी|बुरा|चल रहा|चल रही|कौन सा|कौनसा|कौन सी|गिर|बढ़/

/** A question that wants words about something, not a command to run or a single figure to show. */
export function asksForExplanation(text: string): boolean {
  const t = text.trim()
  if (ORDER_SENTENCE.test(t) || OWN_ORDER.test(t)) return false
  if (LATIN.test(t) || OTHER_SCRIPT.test(t)) return true
  // A long question is a conversation even without those words ("what happens to my order if the price gaps down?").
  return /[?？]\s*$/.test(t) && t.split(/\s+/).length >= 7
}
