// SQLite through node:sqlite at data/stet.db. One file, no server.
import { DatabaseSync } from 'node:sqlite'
import { paths } from './config.ts'
import { permalink, canonicalUrl } from './util.ts'

let db: DatabaseSync | null = null

export function openDb(file = paths.db): DatabaseSync {
  if (db) return db
  db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 10000;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,            -- ISO start time
      date TEXT NOT NULL,             -- edition date
      started_at TEXT NOT NULL,
      finished_at TEXT,
      stages TEXT                     -- JSON: per-stage counts and ms
    );
    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      first_fetched_at TEXT,
      last_run_id TEXT,
      last_ok_at TEXT,
      last_status INTEGER,
      last_error TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      item_count INTEGER,
      newest TEXT
    );
    CREATE TABLE IF NOT EXISTS fetch_log (
      run_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      ok INTEGER NOT NULL,
      status INTEGER,
      not_modified INTEGER,
      error TEXT,
      ms INTEGER,
      items INTEGER,
      new_items INTEGER,
      capped INTEGER,                 -- the source returned a full page (GitHub: 30), so counts are floors
      PRIMARY KEY (run_id, source_id)
    );
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,            -- stable id (spikes/feeds/REPORT.md "Item identity")
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      published TEXT,
      date_precision TEXT,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      content_hash TEXT,
      summary_text TEXT,
      content_text TEXT,
      inline_is_primary INTEGER,
      links TEXT,                     -- JSON array
      product TEXT,
      version TEXT,
      prerelease INTEGER,
      noise TEXT,
      position INTEGER                -- order in the source on its last fetch (0 = newest)
    );
    CREATE INDEX IF NOT EXISTS items_source ON items(source_id);
    CREATE INDEX IF NOT EXISTS items_published ON items(published);
    CREATE TABLE IF NOT EXISTS texts (
      item_id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      ok INTEGER NOT NULL,
      method TEXT,
      reason TEXT,
      status INTEGER,
      chars INTEGER,
      file TEXT,                      -- under data/texts/, named by digest
      digest TEXT,                    -- sha256 of the body
      evidence TEXT,                  -- full | partial | listing
      content_hash TEXT,              -- the item's hash when fetched; refetch when it changes
      page_title TEXT,
      page_date TEXT,
      links TEXT,
      fetched_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hn (
      url TEXT PRIMARY KEY,
      hn_id TEXT,
      points INTEGER,
      comments INTEGER,
      checked_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS model_cache (
      key TEXT PRIMARY KEY,           -- kind + input hash
      kind TEXT NOT NULL,             -- edit | write
      output TEXT NOT NULL,           -- JSON
      model TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS x_posts (
      id TEXT PRIMARY KEY,            -- the post id asked for
      ok INTEGER NOT NULL,
      json TEXT,                      -- the post as read (src/x.ts XPost); kept forever
      error TEXT,                     -- a fixed code when no route could read it
      route TEXT,
      fetched_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,           -- e.g. youtube channel ids resolved from a URL
      value TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS inbox (
      url TEXT PRIMARY KEY,           -- as the reader sent it
      added_at TEXT NOT NULL,
      status TEXT NOT NULL,           -- read | failed
      item_id TEXT,
      error TEXT,                     -- a fixed code when failed
      edition TEXT,                   -- the date of the first edition it reached
      processed_at TEXT NOT NULL
    );
    -- the reader's links (src/inbox.ts): each valid line once by URL, malformed lines by offset,
    -- and one outcome per post id, video id or permalink, shared by every alias of it
    CREATE TABLE IF NOT EXISTS inbox_links (url TEXT PRIMARY KEY, key TEXT NOT NULL, added_at TEXT, note TEXT, line_offset INTEGER);
    CREATE TABLE IF NOT EXISTS inbox_bad (line_offset INTEGER PRIMARY KEY, code TEXT NOT NULL, url TEXT);
    CREATE TABLE IF NOT EXISTS inbox_keys (key TEXT PRIMARY KEY, status TEXT NOT NULL, item_id TEXT, error TEXT, edition TEXT, where_ TEXT, story_id TEXT, trim_id TEXT, read_at TEXT, done_at TEXT);
    CREATE TABLE IF NOT EXISTS editions (
      date TEXT PRIMARY KEY,          -- one number per edition date, reserved before publishing
      number INTEGER NOT NULL UNIQUE,
      generated_at TEXT NOT NULL,
      file TEXT NOT NULL,             -- empty while only reserved
      hash TEXT NOT NULL,
      run_id TEXT
    );
  `)
  // columns added after the first release of this schema
  const addColumn = (table: string, col: string, type: string) => {
    const cols = (db!.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name)
    if (!cols.includes(col)) db!.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`)
  }
  addColumn('texts', 'digest', 'TEXT')
  addColumn('texts', 'evidence', 'TEXT')
  addColumn('editions', 'run_id', 'TEXT')
  addColumn('items', 'meta', 'TEXT') // JSON ItemMeta: kind, author, evidence of posts, videos, sent links
  migrate(db)
  return db
}

/**
 * Version 2: URLs stored before the permalink policy (account and tracking parameters) are
 * rewritten to their public permalink, so no later lookup, prompt or page sees the old form.
 */
function migrate(d: DatabaseSync) {
  migrate2(d)
  migrate3(d)
}

/**
 * Version 3: canonical URLs follow the current rules (doubled slashes, trailing slash, default
 * port, host case, index.html), so two stored rows for one page share one canonical URL.
 */
function migrate3(d: DatabaseSync) {
  const v = (d.prepare('PRAGMA user_version').get() as any).user_version as number
  if (v >= 3) return
  d.exec('BEGIN IMMEDIATE')
  try {
    const upd = d.prepare('UPDATE items SET url = ?, canonical_url = ? WHERE id = ?')
    const delT = d.prepare('DELETE FROM texts WHERE item_id = ?')
    for (const r of d.prepare('SELECT id, url, canonical_url FROM items').all() as any[]) {
      // the permalink rule now drops fragments that are not public entry anchors
      const url = permalink(r.url) ?? r.url
      const keep = String(r.canonical_url).includes('#') && url.includes('#')
      const c = canonicalUrl(url, undefined, keep)
      if (url !== r.url || c !== r.canonical_url) upd.run(url, c, r.id)
      if (url !== r.url) delT.run(r.id)
    }
    for (const t of d.prepare('SELECT item_id, url FROM texts').all() as any[]) if (permalink(t.url) !== t.url) delT.run(t.item_id)
    d.exec('PRAGMA user_version = 3')
    d.exec('COMMIT')
  } catch (e) {
    d.exec('ROLLBACK')
    throw e
  }
}

function migrate2(d: DatabaseSync) {
  const v = (d.prepare('PRAGMA user_version').get() as any).user_version as number
  if (v >= 2) return
  d.exec('BEGIN IMMEDIATE')
  try {
    const rows = d.prepare('SELECT id, url, canonical_url FROM items').all() as any[]
    const upd = d.prepare('UPDATE items SET url = ?, canonical_url = ? WHERE id = ?')
    for (const r of rows) {
      const p = permalink(r.url)
      if (!p || p === r.url) continue
      upd.run(p, canonicalUrl(p, undefined, String(r.canonical_url).includes('#')), r.id)
    }
    // a text fetched through the old URL may hold what that personal link showed: it is dropped,
    // and fetched again anonymously from the permalink on the next run
    const texts = d.prepare('SELECT item_id, url FROM texts').all() as any[]
    const delT = d.prepare('DELETE FROM texts WHERE item_id = ?')
    for (const t of texts) if (permalink(t.url) !== t.url) delT.run(t.item_id)
    const hn = d.prepare('SELECT url FROM hn').all() as any[]
    const delH = d.prepare('DELETE FROM hn WHERE url = ?')
    for (const h of hn) if (permalink(h.url) !== h.url) delH.run(h.url)
    d.exec('PRAGMA user_version = 2')
    d.exec('COMMIT')
  } catch (e) {
    d.exec('ROLLBACK')
    throw e
  }
}

export function tx<T>(fn: () => T, mode: 'DEFERRED' | 'IMMEDIATE' = 'DEFERRED'): T {
  const d = openDb()
  d.exec(`BEGIN ${mode}`)
  try {
    const r = fn()
    d.exec('COMMIT')
    return r
  } catch (e) {
    d.exec('ROLLBACK')
    throw e
  }
}
