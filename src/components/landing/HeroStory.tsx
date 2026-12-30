import { motion } from 'framer-motion'
import { useCinematic } from '@/lib/useCinematic'

/*
 * The story the hero art tells, drawn on the phonograph in the art's own 1200 x 1200 coordinates: what you say goes to the horn,
 * the Agent prints it on a slip, you sign it. The sentence and the slip match what the app's own parser reads it as (a buy of BTC
 * below the price is a limit buy of cirBTC), so keep them in step with it.
 */

const SAID = ['“Buy $100 of BTC', 'if it drops 5%”']
const SIGNATURE = 'M835 608C857 558 889 550 881 588C875 618 859 630 867 606C883 564 921 558 915 590C911 614 927 612 947 584C961 564 975 572 967 596C961 616 987 610 1005 588C1027 560 1049 554 1041 584C1033 614 1073 608 1135 572'

/** A slip torn off a printer: a zigzag along the top and the bottom. */
function slip(left: number, right: number, top: number, bottom: number, tooth = 30): string {
  const teeth = Math.round((right - left) / tooth)
  return `M${left} ${top}${`l${tooth / 2} -11l${tooth / 2} 11`.repeat(teeth)}V${bottom}${`l${-tooth / 2} 11l${-tooth / 2} -11`.repeat(teeth)}Z`
}

export function HeroStory() {
  const cinematic = useCinematic()
  const rise = (delay: number, from: number) =>
    cinematic ? { initial: { opacity: 0, y: from }, animate: { opacity: 1, y: 0 }, transition: { delay, duration: 0.7, ease: [0.22, 1, 0.36, 1] as const } } : {}

  return (
    <svg viewBox="0 0 1200 1200" className="absolute inset-0 h-full w-full overflow-visible" role="img" aria-label="Example: you say “Buy $100 of BTC if it drops 5%”. The Agent writes it up as a limit buy of cirBTC, spending 100 USDC at 5% lower, and you sign it.">
      <g fill="currentColor" fontSize="56" fontWeight="500">
        {SAID.map((line, i) => (
          <motion.text key={line} x="390" y={72 + i * 70} {...rise(0.5 + i * 0.25, 14)}>
            {line}
          </motion.text>
        ))}
      </g>
      <motion.g {...rise(1.3, 60)}>
        <g transform="rotate(-3 995 450)">
          <path d={slip(790, 1200, 200, 700)} className="fill-white" />
          <g className="fill-tactora-indigo">
            <text x="820" y="258" fontSize="44" fontWeight="500">
              From the Agent
            </text>
            <text x="820" y="336" fontSize="58" fontWeight="600">
              Limit buy
            </text>
            <text x="820" y="386" fontSize="46" fontWeight="500">
              cirBTC
            </text>
            <text x="820" y="466" fontSize="44" fontWeight="600">
              Spend 100 USDC
            </text>
            <text x="820" y="522" fontSize="44">
              at 5% lower
            </text>
            <text x="820" y="674" fontSize="44">
              Signed by you
            </text>
          </g>
          <g className="stroke-tactora-indigo" fill="none" strokeLinecap="round">
            <path d="M820 280H1170M820 412H1170M820 628H1170" strokeWidth="3" strokeOpacity="0.3" />
            <motion.path d={SIGNATURE} strokeWidth="6" strokeLinejoin="round" initial={cinematic ? { pathLength: 0, opacity: 0 } : false} animate={{ pathLength: 1, opacity: 1 }} transition={{ delay: 2.2, duration: 1.1, ease: 'easeInOut', opacity: { delay: 2.2, duration: 0.05 } }} />
          </g>
        </g>
      </motion.g>
    </svg>
  )
}
