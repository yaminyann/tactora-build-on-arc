/**
 * Checks every CCTP address in src/trading/cctp.ts against the chains themselves (USDC symbol and decimals, the local CCTP domain, and that
 * the token messenger points at the message transmitter). Public RPCs, no keys, no transactions.
 *   ~/.bun/bin/bun run scripts/verify-cctp-addresses.ts
 */
import { createPublicClient, http, parseAbi } from 'viem'
const abi = parseAbi(['function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function localDomain() view returns (uint32)', 'function localMessageTransmitter() view returns (address)', 'function localMinter() view returns (address)'])
const rows: [string, string, string, string, string][] = [
  ['Ethereum Sepolia', 'https://ethereum-sepolia-rpc.publicnode.com', '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA', '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275'],
  ['Base Sepolia', 'https://base-sepolia-rpc.publicnode.com', '0x036CbD53842c5426634e7929541eC2318f3dCF7e', '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA', '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275'],
  ['Arbitrum Sepolia', 'https://arbitrum-sepolia-rpc.publicnode.com', '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA', '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275'],
  ['OP Sepolia', 'https://optimism-sepolia-rpc.publicnode.com', '0x5fd84259d66Cd46123540766Be93DFE6D43130D7', '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA', '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275'],
  ['Arc Testnet', 'https://rpc.testnet.arc.io', '0x3600000000000000000000000000000000000000', '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA', '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275'],
  ['Ethereum', 'https://ethereum-rpc.publicnode.com', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'],
  ['Base', 'https://base-rpc.publicnode.com', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'],
  ['Arbitrum', 'https://arbitrum-one-rpc.publicnode.com', '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'],
  ['OP Mainnet', 'https://optimism-rpc.publicnode.com', '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'],
  ['Polygon', 'https://polygon-bor-rpc.publicnode.com', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'],
  ['Arc', 'https://rpc.mainnet.arc.io', '0x3600000000000000000000000000000000000000', '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'],
]
for (const [label, rpc, usdc, tm, mt] of rows) {
  const c = createPublicClient({ transport: http(rpc, { timeout: 15000 }) })
  const out: string[] = []
  const t = async (what: string, f: () => Promise<unknown>) => { try { out.push(`${what}=${String(await f())}`) } catch (e) { out.push(`${what}=ERR(${String((e as Error).message).split('\n')[0].slice(0, 40)})`) } }
  await t('usdc', async () => `${await c.readContract({ address: usdc as `0x${string}`, abi, functionName: 'symbol' })}/${await c.readContract({ address: usdc as `0x${string}`, abi, functionName: 'decimals' })}`)
  await t('domain', () => c.readContract({ address: mt as `0x${string}`, abi, functionName: 'localDomain' }))
  await t('tmMT-ok', async () => ((await c.readContract({ address: tm as `0x${string}`, abi, functionName: 'localMessageTransmitter' })) as string).toLowerCase() === mt.toLowerCase())
  console.log(label.padEnd(18), out.join('  '))
}
