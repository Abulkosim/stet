// SQLite through node:sqlite at data/stet.db. One file, no server.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
    -- the reader's links (src/inbox.ts): each valid line once by URL, malformed lines by offset,
    -- and one outcome per post id, video id or permalink, shared by every alias of it
    CREATE TABLE IF NOT EXISTS inbox_links (url TEXT PRIMARY KEY, key TEXT NOT NULL, added_at TEXT, note TEXT, line_offset INTEGER);
    CREATE TABLE IF NOT EXISTS inbox_bad (line_offset INTEGER PRIMARY KEY, code TEXT NOT NULL, url TEXT);
    CREATE TABLE IF NOT EXISTS inbox_keys (key TEXT PRIMARY KEY, status TEXT NOT NULL, item_id TEXT, error TEXT, resolved TEXT, edition TEXT, edition_sha TEXT, where_ TEXT, story_id TEXT, trim_id TEXT, rest_id TEXT, read_at TEXT, done_at TEXT);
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
  addColumn('texts', 'page_site', 'TEXT')
  addColumn('texts', 'page_byline', 'TEXT')
  // a page that redirected to a post or a video: the item's URL it was asked for (texts.url is
  // then the post's or video's own), and what that reader found (kind, author, evidence)
  addColumn('texts', 'resolved_from', 'TEXT')
  addColumn('texts', 'media_meta', 'TEXT')
  // a body's byline and site name, by body digest: the byline of a later, different body is never
  // given for an older body a story is bound to (src/texts.ts textRecForDigest)
  db.exec('CREATE TABLE IF NOT EXISTS text_meta (item_id TEXT NOT NULL, digest TEXT NOT NULL, page_byline TEXT, page_site TEXT, page_title TEXT, at TEXT, PRIMARY KEY (item_id, digest))')
  addColumn('editions', 'run_id', 'TEXT')
  addColumn('items', 'meta', 'TEXT') // JSON ItemMeta: kind, author, evidence of posts, videos, sent links
  for (const c of ['resolved', 'edition_sha', 'rest_id']) addColumn('inbox_keys', c, 'TEXT')
  migrate(db)
  formats(db)
  return db
}

/**
 * Formats of what is cached, each versioned on its own (kv "format:<name>"). On a change the
 * cached rows of that format are dropped and read again; nothing old is converted.
 * - posts: x_posts rows and every post item with its text (the author's own words apart from a
 *   quoted post's since posts 2), so a post is always fetched and parsed by the current reader
 * - texts: extracted texts (anchor sections, site name and byline since texts 2)
 * - inbox: the links read from data/reader/links.jsonl (3: an unplaced link's old item row goes too). Every link whose outcome no published
 *   edition's provenance records is read again; recorded outcomes are restored from provenance.
 */
export const FORMATS = { posts: 2, texts: 2, inbox: 3 } as const
function formats(d: DatabaseSync) {
  const get = (k: string) => (d.prepare('SELECT value FROM kv WHERE key = ?').get(`format:${k}`) as any)?.value
  const set = (k: string, v: number) => d.prepare('INSERT OR REPLACE INTO kv (key, value, at) VALUES (?, ?, ?)').run(`format:${k}`, String(v), new Date().toISOString())
  for (const [name, version] of Object.entries(FORMATS)) {
    if (get(name) === String(version)) continue
    d.exec('BEGIN IMMEDIATE')
    try {
      if (name === 'posts') {
        // posts and threads, and every row whose URL is a post or a video (an older feed row may
        // hold one as an article, with the feed's copy as its text): read again by their readers
        const ids = (d.prepare("SELECT id FROM items WHERE json_extract(meta, '$.kind') IN ('post', 'thread', 'video') OR url LIKE 'https://x.com/%/status/%' OR url LIKE 'https://twitter.com/%/status/%' OR url LIKE '%youtube.com/watch%' OR url LIKE '%youtu.be/%' OR url LIKE '%youtube.com/shorts/%'").all() as any[]).map((r) => r.id as string)
        for (const id of ids) {
          d.prepare('DELETE FROM texts WHERE item_id = ?').run(id)
          d.prepare('DELETE FROM items WHERE id = ?').run(id)
        }
        d.exec('DELETE FROM x_posts')
      }
      if (name === 'texts') d.exec('DELETE FROM texts')
      if (name === 'inbox') resetInbox(d)
      set(name, version)
      d.exec('COMMIT')
    } catch (e) {
      d.exec('ROLLBACK')
      throw e
    }
  }
}

/** Start the inbox again from the file; keep only what published editions recorded. */
function resetInbox(d: DatabaseSync) {
  d.exec("DELETE FROM inbox_links; DELETE FROM inbox_bad; DELETE FROM inbox_keys; DELETE FROM kv WHERE key LIKE 'inbox:%'; DROP TABLE IF EXISTS inbox")
  const placed = new Set<string>()
  const put0 = d.prepare("INSERT OR REPLACE INTO inbox_keys (key, status, item_id, edition, edition_sha, where_, story_id, trim_id, rest_id, read_at, done_at) VALUES (?, 'done', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
  for (const p of publishedProvenance()) {
    for (const o of Array.isArray(p.body?.inbox) ? p.body.inbox : []) {
      if (typeof o?.key !== 'string' || !['story', 'cut', 'rest'].includes(o.where)) continue
      put0.run(o.key, o.itemId ?? null, p.date, p.sha ?? null, o.where, o.storyId ?? null, o.trimId ?? null, o.restId ?? null, p.date, p.date)
      if (typeof o.itemId === 'string') placed.add(o.itemId)
    }
  }
  // an older read of a link no edition placed is read again: its old row would stand beside the
  // new one as a second candidate for the same link
  for (const r of d.prepare("SELECT id FROM items WHERE source_id = 'inbox'").all() as any[]) {
    if (placed.has(r.id)) continue
    d.prepare('DELETE FROM texts WHERE item_id = ?').run(r.id)
    d.prepare('DELETE FROM items WHERE id = ?').run(r.id)
  }
}

/** The provenance of every edition the manifest names, oldest first; unreadable ones skipped. */
export function publishedProvenance(): { date: string; sha: string | null; body: any }[] {
  try {
    const m = JSON.parse(readFileSync(join(paths.editions, 'manifest.json'), 'utf8'))
    const entries = [m, ...(Array.isArray(m?.previous) ? m.previous : [])].filter((e) => e?.provenance?.file && e?.date)
    return entries
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .flatMap((e) => {
        try {
          return [{ date: e.date as string, sha: (e.edition?.sha256 as string) ?? null, body: JSON.parse(readFileSync(join(paths.editions, e.provenance.file), 'utf8')) }]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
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
