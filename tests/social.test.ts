import { describe, expect, test } from 'bun:test'
import { oauthHeader, selectDue, type Creds } from '../scripts/social/publish'
import { buildSchedule } from '../scripts/social/schedule'
import { POSTS } from '../scripts/social/posts'

describe('60-day plan', () => {
  const entries = buildSchedule()
  test('covers 60 days with one or two posts a day', () => {
    expect(new Set(POSTS.map((p) => p.day)).size).toBe(60)
    for (let d = 1; d <= 60; d++) {
      const slots = POSTS.filter((p) => p.day === d).map((p) => p.slot)
      expect(slots[0], `day ${d}`).toBe('A')
      expect(slots.length, `day ${d}`).toBeLessThanOrEqual(2)
    }
    expect(entries.length).toBe(POSTS.length)
    expect(POSTS.length).toBeGreaterThanOrEqual(90)
  })
  test('every caption fits in a post and every image has alt text', () => {
    for (const e of entries) {
      // chars is the length as X counts it (a link costs 23), and long captions are the point: at least 200
      expect(e.chars, e.id).toBeLessThanOrEqual(280)
      expect(e.chars, e.id).toBeGreaterThanOrEqual(200)
      expect(e.alt_text.length, e.id).toBeGreaterThan(10)
    }
  })
  test('no em dashes, no emoji, ids are unique', () => {
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length)
    for (const e of entries) {
      expect(e.text.includes('—'), e.id).toBe(false)
      expect(/\p{Extended_Pictographic}/u.test(e.text), e.id).toBe(false)
    }
  })
  test('dates run on consecutive days at the two UTC slots', () => {
    expect(entries[0].datetime_utc).toBe('2026-11-30T08:00:00.000Z')
    expect(entries[entries.length - 1].date_utc).toBe('2027-01-28')
    expect(entries.find((e) => e.slot === 'B')?.time_utc).toBe('15:00')
  })
})

describe('publisher', () => {
  test('OAuth 1.0a signature matches the worked example in X documentation', () => {
    const creds: Creds = { consumerKey: 'xvz1evFS4wEEPTGEFPHBog', consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE' }
    const h = oauthHeader('POST', 'https://api.twitter.com/1.1/statuses/update.json', creds, { include_entities: 'true', status: 'Hello Ladies + Gentlemen, a signed OAuth request!' }, 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', '1318622958')
    expect(h).toContain('oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"')
  })
  test('only posts that are due, recent and not yet posted are selected, two at most', () => {
    const entries = buildSchedule()
    const at = (iso: string) => Date.parse(iso)
    expect(selectDue(entries, {}, at('2026-11-30T07:59:00Z'))).toHaveLength(0)
    expect(selectDue(entries, {}, at('2026-11-30T08:05:00Z')).map((e) => e.id)).toEqual(['day-01-A'])
    const b = entries.find((e) => e.slot === 'B')!
    const before = Object.fromEntries(entries.filter((e) => e.datetime_utc < b.datetime_utc).map((e) => [e.id, '1']))
    expect(selectDue(entries, before, Date.parse(b.datetime_utc) + 5 * 60_000).map((e) => e.id)).toEqual([b.id])
    // a long outage does not trigger a flood of old posts
    expect(selectDue(entries, {}, at('2026-12-10T12:00:00Z')).every((e) => e.date_utc >= '2026-12-09')).toBe(true)
    expect(selectDue(entries, {}, at('2026-12-02T09:00:00Z')).length).toBeLessThanOrEqual(2)
  })
})
