// Small read-only capture: each Settings section (the sidebar buttons carry a second line of text, so match the first line).
import { openSession, wait } from './session'

const s = await openSession(1600, 900, 2)
try {
  await s.go('#/settings', 5000)
  for (const [label, name] of [
    ['General', 'd-settings-general'],
    ['Look', 'd-settings-look'],
    ['Trading', 'd-settings-trading'],
    ['Chart', 'd-settings-chart'],
    ['Agent', 'd-settings-agent'],
  ] as const) {
    const ok = await s.c.eval(
      `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim().split(String.fromCharCode(10))[0].trim() === ${JSON.stringify(label)}); if (b) b.click(); return Boolean(b) })()`,
    )
    await wait(1000)
    await s.shot(name)
    console.log(label, ok)
  }
} finally {
  await s.close()
}
