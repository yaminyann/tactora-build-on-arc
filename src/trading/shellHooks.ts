/**
 * The few reads that the header, the settings panel and the landing page need. A file of their own, so the pages that only
 * show these do not carry the order contract's ABI and the order reads (hooks.ts) with them.
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePublicClient } from 'wagmi'
import { erc20Abi, type Address } from 'viem'
import type { NetworkConfig } from './networks'
import { fetchHealth } from './aggregator'
import { useTokenList } from './tokens'

export function useBalances(network: NetworkConfig, owner: Address | undefined) {
  const client = usePublicClient({ chainId: network.chainId })
  // Every token the terminal lists, so a held token shows up whether or not it is tradable here.
  const listed = useTokenList(network).tokens
  const tokens = [network.quote, ...network.bases, ...listed.filter((t) => !network.bases.some((b) => b.address === t.address))]
  return useQuery({
    queryKey: ['balances', network.key, owner, tokens.length],
    enabled: Boolean(client && owner),
    refetchInterval: 15_000,
    queryFn: async () => {
      if (!client || !owner) return {}
      // One Multicall3 request for every token instead of one RPC call per token. A token whose
      // balanceOf reverts counts as zero instead of hiding every other balance.
      const res = await client.multicall({
        contracts: tokens.map((t) => ({ address: t.address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [owner] as const })),
        allowFailure: true,
        batchSize: 0,
      })
      // A request that fails as a whole comes back as a failure per call, not as an error. USDC (first) cannot
      // revert, so its failure means nothing was read: throw, which keeps the last good figures instead of zeros.
      if (res[0].status !== 'success') throw res[0].error
      return Object.fromEntries(tokens.map((t, i) => [t.address.toLowerCase(), res[i].status === 'success' ? res[i].result : 0n]))
    },
  })
}

/** Current unix time in seconds, refreshed on an interval so renders stay pure. */
export function useNowSeconds(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

export function useBackendHealth() {
  // Several components read this at once (header, footer, forms). staleTime stops each one from refetching when it mounts.
  return useQuery({ queryKey: ['backend-health'], queryFn: fetchHealth, refetchInterval: 20_000, staleTime: 15_000, retry: false })
}
