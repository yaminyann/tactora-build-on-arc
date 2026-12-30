import { useSettings } from '@/trading/settings'

/**
 * Whether scroll-driven motion may run: Settings > Motion is Full and the device does not ask for less motion. Otherwise
 * pages scroll natively, sections appear as they are and films stand on their poster.
 */
export function useCinematic(): boolean {
  const { animate, motion } = useSettings()
  return animate && motion === 'full'
}
