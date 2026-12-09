import { describe, expect, test } from 'bun:test'
import { deployTxFor, keeperKeyEnvFor, netByChainId, NETS, ordersAddressFor, parseNetKey, scoped, wsUrlFor } from '../server/networks'
import { loadKeeperKey } from '../server/keeper-core'

type H = `0x${string}`
const A = `0x${'a'.repeat(40)}` as H
const B = `0x${'b'.repeat(40)}` as H
const K1 = `0x${'11'.repeat(32)}` as H
const K2 = `0x${'22'.repeat(32)}` as H
const K3 = `0x${'33'.repeat(32)}` as H
const TX = `0x${'c'.repeat(64)}` as H

describe('networks run side by side', () => {
  test('each network reads only its own contract and deployment transaction', () => {
    const env = { VITE_ORDERS_ADDRESS_ARC_TESTNET: A, VITE_ORDERS_ADDRESS_ARC: B, VITE_ORDERS_DEPLOY_TX_ARC: TX }
    expect(ordersAddressFor('arc-testnet', env)).toBe(A)
    expect(ordersAddressFor('arc', env)).toBe(B)
    expect(deployTxFor('arc-testnet', env)).toBeUndefined()
    expect(deployTxFor('arc', env)).toBe(TX)
  })

  test('the documented mainnet names are read: VITE_ORDERS_ADDRESS_ARC_MAINNET and VITE_ORDERS_DEPLOY_TX_ARC_MAINNET', () => {
    // docker-compose, the docs and the web app all use these. The keeper and the indexer used to look only for the shorter name.
    const env = { VITE_ORDERS_ADDRESS_ARC_TESTNET: A, VITE_ORDERS_ADDRESS_ARC_MAINNET: B, VITE_ORDERS_DEPLOY_TX_ARC_MAINNET: TX }
    expect(ordersAddressFor('arc', env)).toBe(B)
    expect(deployTxFor('arc', env)).toBe(TX)
    expect(ordersAddressFor('arc-testnet', env)).toBe(A)
    // When both are set, the documented one wins; the testnet never reads a mainnet name.
    expect(ordersAddressFor('arc', { VITE_ORDERS_ADDRESS_ARC_MAINNET: B, VITE_ORDERS_ADDRESS_ARC: A })).toBe(B)
    expect(ordersAddressFor('arc-testnet', { VITE_ORDERS_ADDRESS_ARC_MAINNET: B, VITE_ORDERS_ADDRESS_ARC: A })).toBeUndefined()
  })

  test('changing the mainnet contract leaves the testnet settings untouched', () => {
    const before = { VITE_ORDERS_ADDRESS_ARC_TESTNET: A, VITE_ORDERS_ADDRESS_ARC: undefined }
    const after = { ...before, VITE_ORDERS_ADDRESS_ARC: B }
    expect(ordersAddressFor('arc', before)).toBeUndefined()
    expect(ordersAddressFor('arc-testnet', after)).toBe(ordersAddressFor('arc-testnet', before))
  })

  test('a malformed address is treated as not set, not passed on', () => {
    expect(ordersAddressFor('arc', { VITE_ORDERS_ADDRESS_ARC: '0x123' })).toBeUndefined()
    expect(ordersAddressFor('arc', { VITE_ORDERS_ADDRESS_ARC: 'not an address' })).toBeUndefined()
  })

  test('keeper keys are per network, and the shared key is only a fallback', () => {
    const env = { KEEPER_PRIVATE_KEY_ARC_TESTNET: K1, KEEPER_PRIVATE_KEY_ARC: K2, KEEPER_PRIVATE_KEY: K3 }
    expect(keeperKeyEnvFor('arc-testnet', env).value).toBe(K1)
    expect(keeperKeyEnvFor('arc', env).value).toBe(K2)
    expect(keeperKeyEnvFor('arc', { KEEPER_PRIVATE_KEY: K3 }).value).toBe(K3)
  })

  test('loadKeeperKey picks the network key, and a key file for one network wins only there', () => {
    const env = { KEEPER_PRIVATE_KEY_ARC_TESTNET: K1, KEEPER_PRIVATE_KEY_ARC: K2, KEEPER_PRIVATE_KEY_FILE_ARC: '/run/secrets/m' }
    const read = () => K3 + '\n'
    expect(loadKeeperKey(env, read, 'arc-testnet').key).toBe(K1)
    expect(loadKeeperKey(env, read, 'arc').key).toBe(K3)
    expect(loadKeeperKey({ KEEPER_PRIVATE_KEY: K1 }, read).key).toBe(K1)
    expect(loadKeeperKey({}, read, 'arc').error).toContain('not set')
  })

  test('workers are named by kind and network, so locks and heartbeats never collide', () => {
    expect(scoped('keeper', 'arc')).toBe('keeper@arc')
    expect(scoped('keeper', 'arc-testnet')).not.toBe(scoped('keeper', 'arc'))
    expect(scoped('indexer', 'arc')).not.toBe(scoped('keeper', 'arc'))
  })

  test('chain ids, names and the websocket fallback', () => {
    expect(netByChainId(5042)?.key).toBe('arc')
    expect(netByChainId(5042002)?.key).toBe('arc-testnet')
    expect(netByChainId(1)).toBeNull()
    expect(parseNetKey('arc')).toBe('arc')
    expect(parseNetKey('bogus')).toBe('arc-testnet')
    expect(NETS.arc.chainId).toBe(5042)
    expect(wsUrlFor('arc', { KEEPER_WS_URL: 'wss://x', KEEPER_WS_URL_ARC: 'wss://m' })).toBe('wss://m')
    expect(wsUrlFor('arc-testnet', { KEEPER_WS_URL: 'wss://x' })).toBe('wss://x')
    // A shared URL that names the other network is not used as a fallback.
    expect(wsUrlFor('arc-testnet', { KEEPER_WS_URL: 'wss://rpc.mainnet.arc.io' })).toBeUndefined()
    expect(wsUrlFor('arc', { KEEPER_WS_URL: 'wss://rpc.testnet.arc.io' })).toBeUndefined()
    expect(wsUrlFor('arc-testnet', { KEEPER_WS_URL: 'wss://rpc.mainnet.arc.io', KEEPER_WS_URL_ARC_TESTNET: 'wss://rpc.testnet.arc.io' })).toBe('wss://rpc.testnet.arc.io')
  })
})
