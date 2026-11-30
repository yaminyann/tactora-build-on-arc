// Small read-only capture: the open Testnet tools panel (it sits below the fold, so it is scrolled into view first).
import { OUT, openSession, wait } from './session'

const s = await openSession(1600, 900, 2)
try {
  await s.go('#/trade', 6000)
  await s.c.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Testnet tools/.test(x.textContent)); if (b) b.click(); return Boolean(b) })()`)
  await wait(1500)
  await s.c.eval(`[...document.querySelectorAll('button')].find((x) => /Testnet tools/.test(x.textContent)).closest('.glass').scrollIntoView({ block: 'center' }); true`)
  await wait(1200)
  const clip = await s.c.eval(`(() => { const e = [...document.querySelectorAll('button')].find((x) => /Testnet tools/.test(x.textContent)).closest('.glass'); const r = e.getBoundingClientRect(); return { x: r.x - 16, y: r.y + scrollY - 16, width: r.width + 32, height: r.height + 32, scale: 1 } })()`)
  await s.c.shot(OUT + 'c-testnet-tools.png', { clip: clip as Record<string, number> })
  console.log('clip', JSON.stringify(clip))
} finally {
  await s.close()
}
