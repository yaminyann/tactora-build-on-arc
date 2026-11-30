/**
 * Regenerates src/trading/ordersAbi.ts from the Foundry artifact. Run after any contract change:
 *   forge build && ~/.bun/bin/bun run scripts/gen-abi.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const artifact = path.join(ROOT, 'contracts', 'out', 'ArcTradeOrders.sol', 'ArcTradeOrders.json')
const target = path.join(ROOT, 'src', 'trading', 'ordersAbi.ts')

const json = JSON.parse(fs.readFileSync(artifact, 'utf8')) as { abi?: unknown[] }
if (!Array.isArray(json.abi) || json.abi.length === 0) throw new Error('The artifact has no ABI. Run forge build first.')
fs.writeFileSync(target, `// Generated from contracts/out/ArcTradeOrders.sol. Do not edit by hand.\nexport const ordersAbi = ${JSON.stringify(json.abi)} as const\n`)
console.log(`wrote ${path.relative(ROOT, target)} with ${json.abi.length} entries`)
