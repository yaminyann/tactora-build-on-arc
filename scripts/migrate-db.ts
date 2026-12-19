/**
 * Brings the indexer database to the schema this build expects, and says how long it took. The API and the workers do the same on
 * start, so running this is only needed to choose the moment: a step that rewrites a big table (step 8 on Postgres) holds the
 * table for about 30 seconds per million events, and every container that starts meanwhile waits for it.
 *
 *   bun scripts/migrate-db.ts           run the steps that are missing
 *   bun scripts/migrate-db.ts --check   only say which version the database is at, change nothing
 *
 * DATABASE_URL picks the database (default sqlite://./data/indexer.db). The address is never printed, it can hold a password.
 */
import { SQL } from 'bun'
import fs from 'node:fs'
import { MIGRATIONS, SCHEMA_VERSION, defaultDatabaseUrl, isPostgresUrl, openDb, schemaVersion } from '../server/indexer/db'

const url = defaultDatabaseUrl()
const kind = isPostgresUrl(url) ? 'Postgres' : 'SQLite'
const check = process.argv.includes('--check')

async function meta(): Promise<number | null> {
  // Opening a SQLite file that is not there would create it, and --check must change nothing.
  if (!isPostgresUrl(url) && url.startsWith('sqlite://') && !url.includes(':memory:') && !fs.existsSync(url.slice('sqlite://'.length))) return null
  const db = new SQL(url)
  try {
    return await schemaVersion(db)
  } catch {
    // No meta table yet: a database that was never set up.
    return null
  } finally {
    await db.close()
  }
}

const before = await meta()
console.log(`${kind} database is at schema version ${before ?? 'none (empty)'}; this build needs ${SCHEMA_VERSION}.`)
if (check) process.exit(0)
const pending = MIGRATIONS.filter((m) => m.version > (before ?? 0))
if (pending.length === 0) {
  console.log('Nothing to do.')
  process.exit(0)
}
for (const m of pending) console.log(`  step ${m.version}: ${m.name}`)
const t0 = performance.now()
const db = await openDb(url)
const now = await schemaVersion(db)
await db.close()
console.log(`Done: schema version ${now} after ${Math.round(performance.now() - t0)} ms.`)
