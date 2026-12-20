import { describe, expect, test } from 'bun:test'
import { PAGE_SLUG, legacyHashToPath, pageFromPath, pagePath, parsePath, type Page } from '../src/lib/route'
import { subPath } from '../src/lib/subpath'
import { PAGES } from '../src/trading/settings'
import { CONTENT_PAGES, RESOURCES } from '../src/content/nav'
import { DOCS } from '../src/content/docs'
import { ANNOUNCEMENTS } from '../src/content/announcements'

describe('clean addresses', () => {
  test('every page has an address that reads back to the same page', () => {
    for (const page of Object.keys(PAGE_SLUG) as Page[]) expect(pageFromPath(pagePath(page))).toBe(page)
    expect(PAGES.length).toBe(Object.keys(PAGE_SLUG).length)
  })

  test('home is the root, and the API reference is not under /api (that prefix is the backend)', () => {
    expect(pagePath('home')).toBe('/')
    expect(pagePath('api')).toBe('/api-reference')
    for (const slug of Object.values(PAGE_SLUG)) expect(/^api(\/|$)/.test(slug)).toBe(false)
  })

  test('parts after the page are kept, and an unknown first part is no page', () => {
    expect(parsePath('/docs/orders')).toEqual({ page: 'docs', sub: ['orders'] })
    expect(parsePath('/admin/users/0xabc')).toEqual({ page: 'admin', sub: ['users', '0xabc'] })
    expect(parsePath('/')).toEqual({ page: 'home', sub: [] })
    expect(parsePath('/home')).toEqual({ page: 'home', sub: [] })
    expect(parsePath('/nothing/here')).toEqual({ page: null, sub: [] })
    expect(subPath('/docs/orders')).toEqual(['orders'])
    expect(subPath('/docs')).toEqual([])
    expect(pagePath('docs', 'orders')).toBe('/docs/orders')
  })

  test('static files are not pages, so a click on them is left to the browser', () => {
    for (const p of ['/brand/tactora-brand-kit.zip', '/icon-512.png', '/env.js', '/manifest.webmanifest', '/assets/index-abc.js', '/api/price']) expect(pageFromPath(p)).toBeNull()
  })

  test('a hash-era address becomes its clean path, and anything else is left alone', () => {
    expect(legacyHashToPath('#/markets')).toBe('/markets')
    expect(legacyHashToPath('#/docs/orders')).toBe('/docs/orders')
    expect(legacyHashToPath('#/trade?x=1')).toBe('/trade?x=1')
    expect(legacyHashToPath('#/home')).toBe('/')
    expect(legacyHashToPath('#/api')).toBe('/api-reference')
    expect(legacyHashToPath('#/admin/users/0xabc')).toBe('/admin/users/0xabc')
    expect(legacyHashToPath('#/lending')).toBeNull()
    expect(legacyHashToPath('#main')).toBeNull()
    expect(legacyHashToPath('#liquidity-hub')).toBeNull()
    expect(legacyHashToPath('')).toBeNull()
  })
})

describe('no address in the content or the menus uses a hash', () => {
  test('docs links point at real docs pages', () => {
    const slugs = new Set(DOCS.map((d) => d.slug))
    for (const d of DOCS) {
      for (const m of d.body.matchAll(/\]\(([^)\s]+)\)/g)) {
        const href = m[1]!
        expect(href.startsWith('#')).toBe(false)
        if (href.startsWith('/docs/')) expect(slugs.has(href.slice('/docs/'.length))).toBe(true)
      }
    }
  })

  test('announcement links are clean paths that name a page', () => {
    for (const a of ANNOUNCEMENTS) {
      if (!a.link) continue
      expect(a.link.href.startsWith('#')).toBe(false)
      if (a.link.href.startsWith('/')) expect(pageFromPath(a.link.href)).not.toBeNull()
    }
  })

  test('every resources page is a real page', () => {
    for (const r of RESOURCES) expect(PAGES.includes(r.page)).toBe(true)
    expect(CONTENT_PAGES.length).toBe(RESOURCES.length)
  })
})
