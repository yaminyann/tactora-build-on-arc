/**
 * Browser check of the Agent page layout, Strategy History (filter, pages, activity log) and the database copy of strategies.
 *   SITE=http://localhost:5173 ~/.bun/bin/bun --env-file=.env.stack --env-file=.env.v4 run scripts/verify-agent-history.ts
 * Needs the API running with a database (the default SQLite file is enough). The test wallet signs in once; its strategies are written
 * to the database, the browser copy is wiped, and the page must still show them after a reload (read back from the database).
 */
import { openSession, wait, type Session } from './social/session'

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const until = async (fn: () => Promise<boolean>, ms = 30_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn().catch(() => false)) return true
    await wait(300)
  }
  return false
}
const SET = (sel: string, v: string) =>
  `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input', { bubbles: true })); return true })()`

/** The strategies of the test wallet now live in the database too, so a fresh browser gets them back. Start every run from an empty account. */
async function wipeAccount(evalFn: (code: string) => Promise<unknown>) {
  await evalFn(`(async () => {
    const all = JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')
    const t = Object.values(all)[0]?.token
    if (!t) return false
    const h = { authorization: 'Bearer ' + t, 'content-type': 'application/json' }
    for (let i = 0; i < 40; i++) {
      const r = await (await fetch('/api/strategies?chainId=5042002&limit=50', { headers: h })).json()
      if (!r.items || r.items.length === 0) break
      for (const it of r.items) {
        if (!['draft', 'completed', 'cancelled'].includes(it.status)) await fetch('/api/strategies', { method: 'POST', headers: h, body: JSON.stringify({ chainId: 5042002, strategies: [{ ...it.strategy, status: 'cancelled', updatedAt: Date.now() }] }) })
        await fetch('/api/strategies/' + it.id, { method: 'DELETE', headers: h })
      }
    }
    for (const k of Object.keys(localStorage)) if (k.startsWith('tactora-strategies-v1') || k.startsWith('tactora-strategy-logs-v1') || k.startsWith('tactora-strategies-gone-v1')) localStorage.removeItem(k)
    return true
  })()`)
}

const s: Session = await openSession(1280, 900, 1)
const ev = async <T>(code: string) => (await s.c.eval(code)) as T
const has = (sel: string) => ev<boolean>(`Boolean(document.querySelector(${JSON.stringify(sel)}))`)
const text = (sel: string) => ev<string>(`(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '').replace(/\\s+/g, ' ')`)
const clickSel = (sel: string) => ev<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (e) e.click(); return Boolean(e) })()`)
const view = (id: string) => clickSel(`[role=tab][data-view=${id}]`)
const filter = (id: string) => clickSel(`[role=tab][data-filter=${id}]`)
const rows = () => ev<number>(`document.querySelectorAll('[data-strategy-history] [data-strategy]').length`)
const pagerText = () => ev<string>(`(document.querySelector('nav[aria-label="Page controls"]')?.innerText ?? '').replace(/\\s+/g, ' ')`)
const clickPager = (label: string) => ev<boolean>(`(() => { const b = [...document.querySelectorAll('nav[aria-label="Page controls"] button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (b && !b.disabled) b.click(); return Boolean(b && !b.disabled) })()`)
const syncState = () => ev<string>(`document.querySelector('[data-sync]')?.dataset.sync ?? ''`)
const say = async (message: string) => {
  await set('#agent-command', message)
  await wait(150)
  await ev(`document.querySelector('button[aria-label=Send]').click(); true`)
}
const set = (sel: string, v: string) => ev<boolean>(SET(sel, v))
const token = () => ev<string>(`(() => { const all = JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}'); return Object.values(all)[0]?.token ?? '' })()`)
const api = (path: string) => ev<{ total: number; items: { id: string; status: string; name: string }[]; counts: Record<string, number> }>(`(async () => { const t = ${JSON.stringify('')} || (() => { const all = JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}'); return Object.values(all)[0]?.token ?? '' })(); const r = await fetch('/api/strategies${path}', { headers: { authorization: 'Bearer ' + t } }); return await r.json() })()`)
const countOf = (id: string) => ev<number>(`Number(/(\\d+)\\s*$/.exec(document.querySelector('[role=tab][data-filter=${id}]')?.innerText ?? '')?.[1] ?? NaN)`)
const sentences = (n: number) =>
  Array.from({ length: n }, (_, i) => `Buy ${5 + i} USDC of tBTC if it drops ${3 + (i % 5)}%, take profit at +${10 + i}%, stop loss at -${4 + (i % 3)}%`)

try {
  await s.go('#/agent', 6000)
  check('one wallet signature opens the conversation', await until(async () => (await token()).length > 10, 30_000))
  check('four sections: Agent Chat, Strategy Builder, Strategy History and Options', (await ev<string[]>(`[...document.querySelectorAll('[role=tab][data-view]')].map((x) => x.dataset.view)`)).join(',') === 'chat,builder,history,options')
  check('on a wide screen the Options tab is hidden and its column is beside the chat', (await ev<boolean>(`getComputedStyle(document.querySelector('[role=tab][data-view=options]')).display === 'none'`)) && (await ev<boolean>(`getComputedStyle(document.querySelector('aside[aria-label="Permission and commands"]')).display !== 'none'`)))
  check('the chat log, the options column scroll on their own', (await ev<boolean>(`['overflow-y'].every(() => getComputedStyle(document.querySelector('[role=log]')).overflowY === 'auto' && getComputedStyle(document.querySelector('aside[aria-label="Permission and commands"] > div')).overflowY === 'auto')`)))

  await wipeAccount((code) => s.c.eval(code))
  await s.go('#/agent', 500)
  await ev(`location.reload(); true`)
  await wait(3500)
  // Counts below are relative to what the account holds (nothing, after the wipe).
  await view('history')
  await until(() => has('[data-strategy-history]'), 8000)
  const base = { all: await countOf('all'), draft: await countOf('draft') }
  await view('chat')
  // Eight strategies from plain sentences: they are saved as drafts at once.
  for (const t of sentences(8)) {
    const before = await ev<number>(`document.querySelectorAll('[data-strategy-card]').length`)
    await say(t)
    await until(async () => (await ev<number>(`document.querySelectorAll('[data-strategy-card]').length`)) > before, 25_000)
  }
  await view('history')
  check('Strategy History opens with its filters', await until(() => has('[data-strategy-history]'), 8000))
  const total = base.all + 8
  const pages = Math.ceil(total / 6)
  const walk = async (label: string) => {
    for (let i = 1; i < pages; i++) {
      await clickPager(label)
      await wait(250)
    }
  }
  check('the eight new drafts are listed six to a page', (await rows()) === 6 && new RegExp(`Page 1 of ${pages}`).test(await pagerText()), `${await rows()} rows, ${await pagerText()}`)
  check('the All and Draft filters count them', (await countOf('all')) === total && (await countOf('draft')) === base.draft + 8, `${await countOf('all')} / ${await countOf('draft')}`)
  await walk('Next')
  check('Next moves to the last page and shows what is left', (await until(async () => (await rows()) === total - 6 * (pages - 1), 5000)) && new RegExp(`Page ${pages} of ${pages}`).test(await pagerText()), `${await rows()} rows`)
  await walk('Previous')
  check('Previous goes back', await until(async () => (await rows()) === 6, 5000))
  check('a filter with nothing in it shows a plain line and no pager', (await filter('paused')) && (await until(() => has('[data-empty]'), 4000)) && (await pagerText()) === '')
  check('the Draft filter lists them again from page 1', (await filter('draft')) && (await until(async () => (await rows()) === 6, 4000)) && /Page 1 of/.test(await pagerText()))
  await s.shot('verify-agent-history-desktop')
  check('the list panel scrolls on its own', await ev<boolean>(`getComputedStyle(document.querySelector('[data-strategy-history]')).overflowY === 'auto'`))

  // Database copy.
  check('the strategies are saved to the account', await until(async () => (await syncState()) === 'synced', 20_000), await syncState())
  const remote = await until(async () => (await api(`?chainId=5042002&limit=50`)).total >= total, 15_000)
  const dbAll = await api(`?chainId=5042002&limit=50`)
  check("the database holds all eight new ones, with counts", remote && dbAll.counts.all >= total, JSON.stringify(dbAll.counts))
  const paged = await api(`?chainId=5042002&status=draft&limit=5&page=2`)
  check('the database pages and filters by status', paged.items.length >= 3 && paged.items.every((x) => x.status === 'draft'))

  // Activity log of one strategy.
  check('Activity opens a log for a strategy', (await ev<boolean>(`(() => { const b = [...document.querySelectorAll('[data-strategy-history] [data-strategy] button')].find((x) => x.textContent.trim() === 'Activity'); if (b) b.click(); return Boolean(b) })()`)) && (await until(() => has('[data-activity]'), 8000)))
  check('the log has its Created line, read from the account', (await until(async () => /Created/.test(await text('[data-activity]')) && /From your account/.test(await text('[data-activity]')), 15_000)), (await text('[data-activity]')).slice(0, 120))

  // The browser copy is wiped: the database brings everything back.
  await ev(`(() => { localStorage.removeItem('tactora-strategies-v1:5042002'); localStorage.removeItem('tactora-strategy-logs-v1:5042002'); sessionStorage.clear(); return true })()`)
  await s.go('#/agent', 1500)
  await ev(`location.reload(); true`)
  await wait(3500)
  await until(async () => (await token()).length > 10, 30_000)
  await view('history')
  check('after wiping the browser copy and reloading, the strategies come back from the database', await until(async () => (await rows()) >= 6 && (await countOf('all')) === total, 25_000), await text('[role=tablist][aria-label="Filter by status"]'))

  // Options on the phone.
  const phone: Session = await openSession(390, 844, 2)
  try {
    await phone.go('#/agent', 6000)
    const pev = async <T>(code: string) => (await phone.c.eval(code)) as T
    await until(async () => (await pev<boolean>(`Object.keys(JSON.parse(localStorage.getItem('tactora-chat-sessions-v2') || '{}')).length > 0`)), 30_000)
    check('phone: all four tabs are reachable in one row', (await pev<string[]>(`[...document.querySelectorAll('[role=tab][data-view]')].map((x) => x.dataset.view)`)).join(',') === 'chat,builder,history,options')
    await pev(`document.querySelector('[role=tab][data-view=options]').click(); true`)
    await wait(600)
    check('phone: Options shows the permission and commands', await pev<boolean>(`/Permission/.test(document.querySelector('aside[aria-label="Permission and commands"]')?.innerText ?? '') && getComputedStyle(document.querySelector('aside[aria-label="Permission and commands"]')).display !== 'none'`))
    await phone.shot('verify-agent-options-phone')
    await pev(`document.querySelector('[role=tab][data-view=history]').click(); true`)
    await wait(600)
    await phone.shot('verify-agent-history-phone')
    check('phone: History fits the screen without sideways scrolling', await pev<boolean>(`document.documentElement.scrollWidth <= window.innerWidth + 1`))
    check('phone: the filter row scrolls sideways by itself, the page does not', await pev<boolean>(`getComputedStyle(document.querySelector('[role=tablist][aria-label="Filter by status"]')).overflowX === 'auto'`))
  } finally {
    await phone.close()
  }
} finally {
  await s.close()
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
