// Small read-only capture: the agent answering a price question (the balance reply lists the test-token account value, so it is not used).
import { openSession, wait } from './session'

const s = await openSession(1600, 900, 2)
try {
  await s.go('#/agent', 5000)
  await s.c.eval(`document.getElementById('agent-command').focus(); true`)
  for (const ch of 'price tBTC') {
    await s.c.send('Input.insertText', { text: ch })
    await wait(25)
  }
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await s.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await wait(4500)
  await s.shot('d-agent-price')
  console.log((await s.text()).replace(/\s+/g, ' ').slice(0, 500))
} finally {
  await s.close()
}
