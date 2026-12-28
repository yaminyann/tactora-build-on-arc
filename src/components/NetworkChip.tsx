import { useAccount, useSwitchChain } from 'wagmi'
import * as Tooltip from '@radix-ui/react-tooltip'
import { clsx } from 'clsx'
import type { NetworkConfig } from '@/trading/networks'
import { ChainIcon } from './ChainIcon'

/**
 * Which chain the app trades on: its logo, name and a live dot, with the real-funds warning in the tooltip. A wallet on
 * another chain turns it into the button that switches, and that shows on phones too.
 */
export function NetworkChip({ network, className }: { network: NetworkConfig; className?: string }) {
  const { isConnected, chainId } = useAccount()
  const { switchChain, isPending } = useSwitchChain()
  if (isConnected && chainId !== network.chainId) {
    return (
      <button type="button" onClick={() => switchChain({ chainId: network.chainId })} disabled={isPending} className="press h-8 shrink-0 whitespace-nowrap rounded-full bg-down px-3 text-xs font-semibold text-white">
        Switch to {network.label}
      </button>
    )
  }
  return (
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button type="button" aria-label={`Network: ${network.label}. Real funds.`} className={clsx('h-8 shrink-0 cursor-default items-center gap-1.5 rounded-full border border-line bg-panel/70 px-1.5 text-xs font-semibold text-ink xl:pr-2.5', className ?? 'inline-flex')}>
            <span className="relative">
              <ChainIcon chain="arc" size={20} />
              <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-panel bg-up" aria-hidden="true" />
            </span>
            <span className="hidden xl:inline">{network.label}</span>
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={8} className="anim-pop z-50 max-w-[15rem] rounded-2xl bg-ink px-3 py-2 text-xs font-medium text-panel shadow-hard">
            Real funds: trades here use real USDC on {network.label} and cannot be undone.
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
