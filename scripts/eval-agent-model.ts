/**
 * Scores chat models on the Agent's phrase lists, to pick one by accuracy and cost instead of by guess.
 *   OPENROUTER_API_KEY=... ~/.bun/bin/bun run scripts/eval-agent-model.ts google/gemma-3-4b-it openai/gpt-4o-mini
 *   (add --provider openai or gemini for another provider, --limit 60 to score the first 60 phrases only)
 *
 * For every phrase it asks the model exactly as the app does (same prompt, same strict command parser, the same one repair round) and
 * counts the phrase as understood when the command equals the expected one, or when no command was expected and none was made.
 * A phrase with a look-up or a question expected is understood when the model answered with that look-up command, or with a reply
 * that asks for the detail. It prints accuracy per model and the tokens used, so cost per 1,000 messages can be worked out from the
 * model's price. Nothing here is saved, and the key is read from the environment only.
 */
import { askModel } from '../server/agent-chat'
import { slotToConfig } from '../server/agent-llm'
import { parseCommand } from '../src/trading/agent/parser'
import { canonicalizeIntent } from '../src/trading/agent/chat'
import { HELD_OUT, PHRASES, TOKENS } from '../tests/fixtures/agent-phrases'

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args.splice(i, 2)[1] : undefined
}
const provider = (flag('--provider') ?? 'openrouter') as 'openrouter' | 'openai' | 'gemini'
const limit = Number(flag('--limit') ?? 0)
const models = args.filter((a) => !a.startsWith('--'))
if (models.length === 0) {
  console.log('Give at least one model id, for example: google/gemma-3-4b-it')
  process.exit(1)
}

const cases = [...PHRASES, ...HELD_OUT].slice(0, limit > 0 ? limit : undefined)
const symbols = TOKENS.map((t) => t.symbol)
const same = (a: string, b: string) => {
  const x = parseCommand(a)
  const y = parseCommand(b)
  return x.ok && y.ok && JSON.stringify(canonicalizeIntent(x.intent, TOKENS)) === JSON.stringify(canonicalizeIntent(y.intent, TOKENS))
}

for (const model of models) {
  const cfg = slotToConfig({ provider, model }, process.env, 30_000)
  if (!cfg) {
    console.log(`${model}: no key for ${provider} in the environment`)
    continue
  }
  let ok = 0
  let tokensIn = 0
  let tokensOut = 0
  const missed: string[] = []
  const started = Date.now()
  for (const [text, expected] of cases) {
    let command: string | null = null
    let reply = ''
    try {
      const out = await askModel(cfg, { text, tokens: symbols, quote: 'USDC' }, fetch, (u) => {
        tokensIn += u.tokensIn
        tokensOut += u.tokensOut
      })
      command = out?.command ?? null
      reply = out?.reply ?? ''
    } catch {
      missed.push(`${text}   (the model did not answer)`)
      continue
    }
    let good: boolean
    if (expected === 'none') good = command === null || !/^(buy|sell|limit|stop|take|trailing|oco|dca)\b/i.test(command)
    else if (expected === 'ask') good = command === null && /\?|which|how much|how often|what/i.test(reply)
    else if (expected.startsWith('lookup:')) {
      const kind = expected.slice(7)
      const parsed = command ? parseCommand(command) : null
      good = Boolean(parsed?.ok && (parsed.intent as { kind?: string }).kind === kind)
    } else good = command !== null && same(command, expected)
    if (good) ok += 1
    else missed.push(`${text}   =>  ${expected}   (got ${command ?? 'no command'})`)
  }
  const secs = (Date.now() - started) / 1000
  console.log(`\n${model}: understood ${ok} of ${cases.length} (${Math.round((ok / cases.length) * 100)}%), ${Math.round(secs)} s, ${tokensIn} tokens in, ${tokensOut} tokens out`)
  console.log(`  per 1,000 messages: about ${Math.round((tokensIn / cases.length) * 1000)} tokens in and ${Math.round((tokensOut / cases.length) * 1000)} tokens out; multiply by the model's price per token`)
  for (const m of missed.slice(0, 15)) console.log(`  MISS  ${m}`)
  if (missed.length > 15) console.log(`  ... and ${missed.length - 15} more`)
}
