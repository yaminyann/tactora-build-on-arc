/**
 * Regenerates src/trading/ordersAbi.ts, forwarderAbi.ts and bridgeReceiverAbi.ts from the Foundry artifacts. Run after any contract change:
 *   forge build && ~/.bun/bin/bun run scripts/gen-abi.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function generate(contract: string, exportName: string, file: string) {
  const artifact = path.join(ROOT, 'contracts', 'out', `${contract}.sol`, `${contract}.json`)
  const target = path.join(ROOT, 'src', 'trading', file)
  const json = JSON.parse(fs.readFileSync(artifact, 'utf8')) as { abi?: unknown[] }
  if (!Array.isArray(json.abi) || json.abi.length === 0) throw new Error(`The ${contract} artifact has no ABI. Run forge build first.`)
  fs.writeFileSync(target, `// Generated from contracts/out/${contract}.sol. Do not edit by hand.\nexport const ${exportName} = ${JSON.stringify(json.abi)} as const\n`)
  console.log(`wrote ${path.relative(ROOT, target)} with ${json.abi.length} entries`)
}

generate('ArcTradeOrders', 'ordersAbi', 'ordersAbi.ts')
generate('ArcForwarder', 'forwarderAbi', 'forwarderAbi.ts')
generate('ArcBridgeReceiver', 'bridgeReceiverAbi', 'bridgeReceiverAbi.ts')
