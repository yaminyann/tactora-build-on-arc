/**
 * Publishes the posts that are due, from brand/social/schedule.json, to X with OAuth 1.0a user keys.
 *
 *   bun run scripts/social/publish.ts            dry run: prints what would be posted (default)
 *   bun run scripts/social/publish.ts --live     posts for real (needs the four X_* secrets)
 *
 * A post is due when its UTC time has passed, it is less than CATCH_UP_HOURS old and it is not in
 * brand/social/state/posted.json. At most MAX_PER_RUN posts go out per run. State is written after each post, so a
 * crash never double-posts. Secrets come from the environment only: X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN,
 * X_ACCESS_SECRET. The X endpoints below were written from X's public documentation and have not been run against
 * the live API from this repository: do one dry run and one live post before trusting the schedule.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Entry } from './schedule'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const DIR = path.resolve(HERE, '../../brand/social')
const STATE = path.join(DIR, 'state', 'posted.json')
export const CATCH_UP_HOURS = 36
export const MAX_PER_RUN = 2

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())

export interface Creds {
  consumerKey: string
  consumerSecret: string
  token: string
  tokenSecret: string
}

/** OAuth 1.0a Authorization header. `params` are the query and urlencoded body parameters that belong in the signature. */
export function oauthHeader(method: string, url: string, creds: Creds, params: Record<string, string> = {}, nonce = crypto.randomBytes(16).toString('hex'), timestamp = String(Math.floor(Date.now() / 1000))): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: timestamp,
    oauth_token: creds.token,
    oauth_version: '1.0',
  }
  const all = { ...params, ...oauth }
  const paramString = Object.keys(all)
    .map((k) => [enc(k), enc(all[k])] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const base = [method.toUpperCase(), enc(url), enc(paramString)].join('&')
  const key = `${enc(creds.consumerSecret)}&${enc(creds.tokenSecret)}`
  const signature = crypto.createHmac('sha1', key).update(base).digest('base64')
  const header = { ...oauth, oauth_signature: signature }
  return 'OAuth ' + Object.keys(header).sort().map((k) => `${enc(k)}="${enc((header as Record<string, string>)[k])}"`).join(', ')
}

export function selectDue(entries: Entry[], posted: Record<string, string>, now = Date.now()): Entry[] {
  return entries
    .filter((e) => {
      const t = Date.parse(e.datetime_utc)
      return t <= now && now - t < CATCH_UP_HOURS * 3600_000 && !posted[e.id]
    })
    .sort((a, b) => Date.parse(a.datetime_utc) - Date.parse(b.datetime_utc))
    .slice(0, MAX_PER_RUN)
}

function loadState(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8')) as Record<string, string>
  } catch {
    return {}
  }
}
function saveState(s: Record<string, string>) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true })
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2) + '\n')
}

async function uploadImage(file: string, alt: string, creds: Creds): Promise<string> {
  const url = process.env.X_MEDIA_UPLOAD_URL ?? 'https://upload.twitter.com/1.1/media/upload.json'
  const form = new FormData()
  form.append('media', new Blob([fs.readFileSync(file)], { type: 'image/png' }), path.basename(file))
  // Multipart bodies are not part of the OAuth signature.
  const res = await fetch(url, { method: 'POST', headers: { Authorization: oauthHeader('POST', url, creds) }, body: form })
  if (!res.ok) throw new Error(`media upload failed: ${res.status} ${(await res.text()).slice(0, 200)}`)
  const j = (await res.json()) as { media_id_string?: string }
  if (!j.media_id_string) throw new Error('media upload returned no id')
  const meta = 'https://upload.twitter.com/1.1/media/metadata/create.json'
  const r2 = await fetch(meta, { method: 'POST', headers: { Authorization: oauthHeader('POST', meta, creds), 'content-type': 'application/json' }, body: JSON.stringify({ media_id: j.media_id_string, alt_text: { text: alt.slice(0, 1000) } }) })
  if (!r2.ok) console.warn('alt text not saved:', r2.status)
  return j.media_id_string
}

async function createPost(text: string, mediaId: string, creds: Creds): Promise<string> {
  const url = 'https://api.twitter.com/2/tweets'
  const res = await fetch(url, { method: 'POST', headers: { Authorization: oauthHeader('POST', url, creds), 'content-type': 'application/json' }, body: JSON.stringify({ text, media: { media_ids: [mediaId] } }) })
  if (!res.ok) throw new Error(`post failed: ${res.status} ${(await res.text()).slice(0, 300)}`)
  const j = (await res.json()) as { data?: { id?: string } }
  if (!j.data?.id) throw new Error('post returned no id')
  return j.data.id
}

if (import.meta.main) {
  const live = process.argv.includes('--live')
  const entries = JSON.parse(fs.readFileSync(path.join(DIR, 'schedule.json'), 'utf8')) as Entry[]
  const posted = loadState()
  const due = selectDue(entries, posted)
  const env = process.env
  const creds: Creds | null = env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET ? { consumerKey: env.X_API_KEY, consumerSecret: env.X_API_SECRET, token: env.X_ACCESS_TOKEN, tokenSecret: env.X_ACCESS_SECRET } : null
  console.log(`${due.length} post(s) due; ${Object.keys(posted).length} already posted; mode: ${live ? 'LIVE' : 'dry run'}`)
  if (live && !creds) {
    console.log('No X_* secrets set. Nothing was posted.')
    process.exit(0)
  }
  for (const e of due) {
    console.log(`- ${e.id} (${e.datetime_utc}): ${e.text.split('\n')[0].slice(0, 80)}`)
    if (!live || !creds) continue
    const mediaId = await uploadImage(path.join(DIR, e.image), e.alt_text, creds)
    const id = await createPost(e.text, mediaId, creds)
    posted[e.id] = id
    saveState(posted)
    console.log(`  posted: ${id}`)
  }
}
