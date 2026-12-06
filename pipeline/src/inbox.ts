// Links the reader sent. The app appends them to data/reader/links.jsonl (one InboxLink per line);
// the pipeline only reads that file.
//
// Reading the file: from a durable byte offset, at most SCAN_BYTES a scan, whole lines only (a
// partial last line waits for the next scan). Each valid line is recorded once by its URL; a
// malformed complete line is recorded by its offset with a fixed code, and never overwrites a valid
// record of the same URL. Nothing ever re-reads the whole file.
//
// Reading a link: once per key, where the key is what the link points at: an X post id, a YouTube
// video id, or the article's permalink (tracking parameters gone). Every alias of one key shares
// its outcome. A link is hostile input: isPublicHttpUrl first, and net.ts checks every address.
// - a post on X through the post reader (src/x.ts), inside the run's X budget; over budget, it waits;
// - a YouTube video through the listing reader (oEmbed: title and channel; never transcribed);
// - anything else as an article, through the normal fetcher; one that redirects to a post or a
//   video is read by that reader instead.
//
// Receipts: an item and its "pending" row are committed together with the source's items (the
// fetch stage's transaction); its text is kept until a published edition places it. A pending
// item stays in the run window until then. Where a link ended is computed from the edition as
// rendered (src/stages/publish.ts placeSentLinks): a story only when its URL is among that story's
// sources, a cut only with the trim that carries it, the deeper layer only with the row that
// carries it, otherwise a trim of its own. The receipts go into the edition's provenance before
// the manifest switches, are applied after it with the edition's digest, and are replayed under
// the run lock from the live manifest at every run and every tick (even one that finds the date
// published), so a crash between the switch and the database write loses nothing. A same-day
// replacement moves a link to where the new edition put it.
import { existsSync, openSync, readSync, closeSync, fstatSync, readFileSync, writeSync, fsyncSync, renameSync, rmSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { DATA_DIR, INBOX_SOURCE } from './config.ts'
import { openDb, tx } from './db.ts'
import { fetchFullText } from './fullText.ts'
import { getPosts, parseStatusUrl, postToItem, type Getter, type XSession } from './x.ts'
import { youtubeVideoId, readVideoListing, listedVideoItem } from './youtube.ts'
import { mediaOf, videoListing } from './media.ts'
import { canonicalUrl, permalink, sha1 } from './util.ts'
import { errorCode } from './codes.ts'
import { validateInboxLink, isPublicHttpUrl, type InboxLink, type InboxState } from '../../shared/settings.ts'
import type { Item, Source, SourceResult } from './types.ts'

export { INBOX_SOURCE, youtubeVideoId }
export const MAX_INBOX_PER_RUN = 30
export const SCAN_BYTES = 256 * 1024
export const MAX_LINE = 8192
export const inboxFile = () => join(DATA_DIR, 'reader', 'links.jsonl')
export const stateFile = () => join(DATA_DIR, 'inbox', 'state.json')

export type LinkKind = 'x' | 'youtube' | 'article'
export function linkKind(url: string): LinkKind {
  const m = mediaOf(url)
  return m?.kind === 'x' ? 'x' : m?.kind === 'video' ? 'youtube' : 'article'
}

/** What a link points at, one key for all its aliases: an X post id, a video id, or a permalink. */
export function linkKey(url: string): string | null {
  if (!isPublicHttpUrl(url)) return null
  const m = mediaOf(url)
  if (m?.kind === 'x') return `x:${m.id}`
  if (m?.kind === 'video') return `yt:${m.videoId}`
  // an entry anchor (#dec-3) names one entry of a page: two entries are two links
  const p = permalink(url)
  return p ? `url:${canonicalUrl(p, undefined, true)}` : null
}
export const itemIdForKey = (key: string) => `inbox:${sha1(key).slice(0, 12)}`

// ---------- the file ----------

const OFFSET = 'inbox:offset'
const SKIP = 'inbox:skip' // the rest of an over-long line is being skipped

function kvGet(k: string): string | null {
  return ((openDb().prepare('SELECT value FROM kv WHERE key = ?').get(k) as any)?.value as string) ?? null
}
function kvSet(k: string, v: string) {
  openDb().prepare('INSERT OR REPLACE INTO kv (key, value, at) VALUES (?, ?, ?)').run(k, v, new Date().toISOString())
}

/**
 * Read what was appended to the file since the last scan: about `maxBytes` a call (never more than
 * one line past it), whole lines only. A line still being written waits; a line longer than
 * MAX_LINE is one bad record and the rest of it is skipped. Never throws on the file's content.
 */
export function scanInbox(file = inboxFile(), maxBytes = SCAN_BYTES): { valid: number; bad: number; bytes: number } {
  const out = { valid: 0, bad: 0, bytes: 0 }
  if (!existsSync(file)) return out
  const db = openDb()
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return out
  }
  const addLink = db.prepare('INSERT INTO inbox_links (url, key, added_at, note, line_offset) VALUES (?, ?, ?, ?, ?) ON CONFLICT(url) DO UPDATE SET line_offset = COALESCE(inbox_links.line_offset, excluded.line_offset)')
  const addBad = db.prepare('INSERT OR IGNORE INTO inbox_bad (line_offset, code, url) VALUES (?, ?, ?)')
  try {
    let offset = Number(kvGet(OFFSET) ?? 0) || 0
    let skipping = kvGet(SKIP) === '1'
    const size = fstatSync(fd).size
    if (size < offset) {
      // the file was replaced: start again (every record is idempotent)
      offset = 0
      skipping = false
    }
    let budget = maxBytes
    while (budget > 0 && offset < size) {
      // at least one whole line of the longest allowed length fits in a read
      const buf = Buffer.alloc(Math.min(size - offset, Math.max(budget, MAX_LINE + 1)))
      const n = readSync(fd, buf, 0, buf.length, offset)
      if (!n) break
      const chunk = buf.subarray(0, n)
      let at = 0
      if (skipping) {
        const nl = chunk.indexOf(0x0a)
        if (nl < 0) {
          offset += n
          budget -= n
          tx(() => kvSet(OFFSET, String(offset)))
          continue
        }
        at = nl + 1
        skipping = false
      }
      const lines: [number, Buffer][] = []
      let used = at
      let full = false
      for (;;) {
        const nl = chunk.indexOf(0x0a, used)
        if (nl < 0) break
        if (lines.length && nl + 1 - at > budget) {
          full = true
          break
        }
        lines.push([offset + used, chunk.subarray(used, nl)])
        used = nl + 1
      }
      let tooLong = false
      if (!lines.length && n - at > MAX_LINE) {
        // no end within MAX_LINE: one bad record, and the rest of the line is skipped
        tooLong = true
        used = n
      }
      tx(() => {
        if (tooLong) {
          addBad.run(offset + at, 'line-too-long', null)
          out.bad++
        }
        for (const [lineOffset, raw] of lines) {
          if (!raw.toString('utf8').trim()) continue
          if (raw.length > MAX_LINE) {
            addBad.run(lineOffset, 'line-too-long', null)
            out.bad++
            continue
          }
          let l: any
          try {
            l = JSON.parse(raw.toString('utf8'))
          } catch {
            addBad.run(lineOffset, 'not-json-line', null)
            out.bad++
            continue
          }
          const url = typeof l?.url === 'string' ? l.url.slice(0, 2000) : null
          const key = url ? linkKey(url) : null
          if (validateInboxLink(l).length || !key) {
            addBad.run(lineOffset, key ? 'bad-link' : 'bad-url', url)
            out.bad++
            continue
          }
          addLink.run(url, key, l.addedAt, typeof l.note === 'string' ? l.note : null, lineOffset)
          out.valid++
        }
        kvSet(OFFSET, String(offset + used))
        kvSet(SKIP, tooLong ? '1' : '0')
      })
      out.bytes += used - at
      budget -= used
      offset += used
      skipping = tooLong
      // a line still being written: wait for the next scan
      if ((!lines.length && !tooLong) || full) break
    }
  } finally {
    closeSync(fd)
  }
  return out
}

// ---------- one link ----------

const sentMeta = { sentByYou: true, note: 'sent by you' }

export interface InboxDeps {
  postGet?: Getter
  session?: XSession
  get?: (url: string) => Promise<{ status: number; body: string; error?: string }>
  article?: typeof fetchFullText
  /** The item already read for a key (another submission resolved to it): not read twice. */
  known?: (key: string) => string | null
}

export type ReadResult = { item: Item; resolved?: string } | { shared: string; resolved: string } | { error: string } | { deferred: true }

/** One link to an item, a fixed failure code, or "deferred" (over the run's X budget). Never throws. */
export async function readLink(l: InboxLink, now: Date, deps: InboxDeps = {}, hops = 0): Promise<ReadResult> {
  if (!isPublicHttpUrl(l.url)) return { error: 'bad-url' }
  const url = permalink(l.url)
  const key = linkKey(l.url)
  if (!url || !key) return { error: 'bad-url' }
  const id = itemIdForKey(key)
  try {
    const m = mediaOf(l.url)
    if (m?.kind === 'x') {
      const r = await getPosts([{ id: m.id, handle: m.handle }], now, { get: deps.postGet, session: deps.session, pauseMs: 0 })
      if (r.deferred) return { deferred: true }
      if (!r.posts.length) return { error: errorCode(r.failed[0]?.error ?? 'x-unreadable') }
      return { item: { ...postToItem(r.posts[0], INBOX_SOURCE, sentMeta), id } }
    }
    if (m?.kind === 'video') {
      const v = await videoListing(m.videoId, now, deps.get)
      if (!v) return { deferred: true }
      if ('error' in v) return { error: v.error }
      return { item: listedVideoItem(v, id, INBOX_SOURCE.id, { ...sentMeta, note: 'Not transcribed; sent by you' }) }
    }
    // an article, read like any feed entry's page
    const ft = await (deps.article ?? fetchFullText)({ id, sourceId: INBOX_SOURCE.id, title: '', url, canonicalUrl: canonicalUrl(url, undefined, true), published: null, links: [] }, INBOX_SOURCE)
    // it redirected to a post or a video: that reader reads it, once, under the post's or video's
    // own key; a submission already read under that key shares its item
    if (!ft.ok && ft.mediaUrl && hops === 0) {
      const resolved = linkKey(ft.mediaUrl)
      const have = resolved ? deps.known?.(resolved) : null
      if (resolved && have) return { shared: have, resolved }
      const r = await readLink({ ...l, url: ft.mediaUrl }, now, deps, 1)
      return 'item' in r ? { item: { ...r.item, id }, ...(resolved ? { resolved } : {}) } : r
    }
    if (!ft.ok || !ft.text) return { error: errorCode(ft.reason ?? 'no-text') }
    let host = ''
    try {
      host = new URL(url).hostname.replace(/^www\./, '')
    } catch {}
    const title = (ft.pageTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || ft.pageSite || host
    return {
      item: {
        id,
        sourceId: INBOX_SOURCE.id,
        title,
        url,
        canonicalUrl: canonicalUrl(url, undefined, true),
        published: ft.pageDate ?? null,
        datePrecision: ft.pageDate ? 'time' : null,
        summaryText: ft.text.slice(0, 500),
        contentText: ft.text,
        inlineIsPrimary: true,
        links: (ft.links ?? []).slice(0, 60),
        contentHash: sha1(ft.text).slice(0, 12),
        // the site's own name and the byline (display data); the host when the page gives none
        meta: { kind: 'blog', name: ft.pageSite || host, host, ...(ft.pageByline ? { byline: ft.pageByline } : {}), evidence: ft.evidence ?? 'partial', ...sentMeta },
      },
    }
  } catch (e: any) {
    return { error: errorCode(String(e?.code ?? e?.message ?? 'error')) }
  }
}

// ---------- the source ----------

type KeyRow = { key: string; status: 'pending' | 'failed'; item_id: string | null; error: string | null; resolved?: string | null }

/**
 * The inbox as a source: new keys read once, at most 30 a run. The items and their rows are
 * committed together by the fetch stage (SourceResult.commit, inside its transaction).
 * Submissions that resolve to one post or video (a short link and the post itself) share one read.
 */
export async function fetchInbox(source: Source, ctx: { window: { from: Date; to: Date }; now: Date }, deps: InboxDeps & { file?: string } = {}): Promise<SourceResult> {
  const t0 = performance.now()
  const db = openDb()
  const scanned = scanInbox(deps.file)
  const todo = db
    .prepare('SELECT l.key AS key, l.url AS url, l.added_at AS added_at, l.note AS note FROM inbox_links l WHERE l.key NOT IN (SELECT key FROM inbox_keys) AND l.line_offset = (SELECT MIN(x.line_offset) FROM inbox_links x WHERE x.key = l.key) ORDER BY l.line_offset LIMIT ?')
    .all(MAX_INBOX_PER_RUN) as any[]
  const items: Item[] = []
  const rows: KeyRow[] = []
  const failed: Record<string, number> = {}
  let deferred = 0
  // an item already read under a key, in the database or in this batch
  const batch = new Map<string, string>()
  const knownOf = db.prepare("SELECT item_id FROM inbox_keys WHERE (key = ? OR resolved = ?) AND item_id IS NOT NULL AND status != 'failed' LIMIT 1")
  const known = (k: string) => batch.get(k) ?? ((knownOf.get(k, k) as any)?.item_id as string | undefined) ?? null
  for (const l of todo) {
    const already = known(l.key)
    if (already) {
      rows.push({ key: l.key, status: 'pending', item_id: already, error: null })
      continue
    }
    const r = await readLink({ url: l.url, addedAt: l.added_at, ...(l.note ? { note: l.note } : {}) }, ctx.now, { ...deps, known })
    if ('deferred' in r) deferred++
    else if ('shared' in r) rows.push({ key: l.key, status: 'pending', item_id: r.shared, error: null, resolved: r.resolved })
    else if ('item' in r) {
      items.push(r.item)
      batch.set(l.key, r.item.id)
      if (r.resolved) batch.set(r.resolved, r.item.id)
      rows.push({ key: l.key, status: 'pending', item_id: r.item.id, error: null, resolved: r.resolved ?? null })
    } else {
      failed[r.error] = (failed[r.error] ?? 0) + 1
      rows.push({ key: l.key, status: 'failed', item_id: null, error: r.error })
    }
  }
  const at = ctx.now.toISOString()
  return {
    id: source.id,
    type: source.type,
    method: source.method,
    ok: true,
    itemCount: items.length,
    keptCount: items.length,
    newestDate: null,
    ms: Math.round(performance.now() - t0),
    extra: { emptyOk: true, links: (db.prepare('SELECT COUNT(*) AS n FROM inbox_links').get() as any).n, new: todo.length, read: items.length, failed, deferred, badLines: scanned.bad },
    items,
    // inside the fetch stage's transaction, after the items: a pending row only for an item stored
    // a new alias of an item a published edition already placed shares that item's disposition: it
    // is read where the item is, and the visible edition need not change for it
    commit: (stored: Set<string>) => {
      const put = db.prepare('INSERT OR IGNORE INTO inbox_keys (key, status, item_id, error, resolved, read_at) VALUES (?, ?, ?, ?, ?, ?)')
      const putDone = db.prepare("INSERT OR IGNORE INTO inbox_keys (key, status, item_id, error, resolved, read_at, edition, edition_sha, where_, story_id, trim_id, rest_id, done_at) VALUES (?, 'done', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      const exists = db.prepare('SELECT 1 FROM items WHERE id = ?')
      const placed = db.prepare("SELECT * FROM inbox_keys WHERE item_id = ? AND status = 'done' AND edition IS NOT NULL ORDER BY edition DESC, done_at DESC LIMIT 1")
      for (const r of rows) {
        if (r.status === 'pending' && !stored.has(r.item_id!) && !exists.get(r.item_id!)) put.run(r.key, 'failed', null, 'invalid-item', null, at)
        else if (r.status === 'pending' && placed.get(r.item_id!)) {
          const d = placed.get(r.item_id!) as any
          putDone.run(r.key, r.item_id, r.resolved ?? null, at, d.edition, d.edition_sha, d.where_, d.story_id, d.trim_id, d.rest_id, d.done_at ?? at)
        } else put.run(r.key, r.status, r.item_id, r.error, r.resolved ?? null, at)
      }
    },
  }
}

/** Ids of sent items whose outcome no published edition has recorded yet: they stay in the window. */
export function pendingItemIds(): Set<string> {
  return new Set((openDb().prepare("SELECT item_id FROM inbox_keys WHERE status = 'pending' AND item_id IS NOT NULL").all() as any[]).map((r) => r.item_id as string))
}

// ---------- receipts ----------

/** Where a sent link can be found in a published edition: a story, a trim, or a row of the deeper layer. */
export interface Receipt {
  key: string
  itemId: string
  where: 'story' | 'cut' | 'rest'
  storyId?: string
  trimId?: string
  restId?: string
}

/** What the publisher needs to place one sent link: the keys and every URL it is known by. */
export interface SentLink {
  key: string
  itemId: string
  urls: string[] // the URLs the reader submitted, and the item's own URL
}

/**
 * The links whose receipts this edition decides: those waiting, and those an earlier edition of
 * the same date placed (a replaced edition is reconciled, never left pointing at its old version);
 * of those, only the ones whose item is in the run's window snapshot (`inWindow`): the edition
 * counts what it places. Any other stays as it is (waiting for an edition that has its item).
 */
export function linksToPlace(date: string, inWindow?: Set<string>): SentLink[] {
  const db = openDb()
  const rows = db.prepare("SELECT k.key AS key, k.item_id AS item_id, i.url AS url FROM inbox_keys k JOIN items i ON i.id = k.item_id WHERE k.item_id IS NOT NULL AND (k.status = 'pending' OR (k.status = 'done' AND k.edition = ?)) ORDER BY k.key").all(date) as any[]
  const subs = db.prepare('SELECT url FROM inbox_links WHERE key = ?')
  return rows.filter((r) => !inWindow || inWindow.has(r.item_id)).map((r) => ({ key: r.key, itemId: r.item_id, urls: [...new Set([r.url, ...(subs.all(r.key) as any[]).map((x) => x.url as string)])] }))
}

/** Ids of items a published edition of this date placed: a same-day replacement keeps them in its window. */
export function placedOnDate(date: string): Set<string> {
  return new Set((openDb().prepare("SELECT item_id FROM inbox_keys WHERE status = 'done' AND edition = ? AND item_id IS NOT NULL").all(date) as any[]).map((r) => r.item_id as string))
}

/** One link's identity for matching against a rendered URL: its canonical form, anchor kept. */
export const urlIdentity = (u: string) => {
  const k = linkKey(u)
  return k ?? canonicalUrl(u, undefined, true)
}

/**
 * Record an edition's receipts. A key already done for an earlier date keeps its first edition.
 * A receipt is the disposition of its item: every key resolved to that item (an alias sent later)
 * shares it. With `whole` (the receipts are a published revision's complete set), a key that an
 * earlier revision of the same date placed and this one does not is waiting again: the live
 * edition does not carry it.
 */
export function applyReceipts(date: string, sha: string | null, receipts: Receipt[], at = new Date(), whole = false) {
  const db = openDb()
  const set = "SET status = 'done', edition = ?, edition_sha = ?, where_ = ?, story_id = ?, trim_id = ?, rest_id = ?, done_at = ?"
  const open = "(status = 'pending' OR (status = 'done' AND edition = ?))"
  const upd = db.prepare(`UPDATE inbox_keys ${set} WHERE key = ? AND ${open}`)
  const updItem = db.prepare(`UPDATE inbox_keys ${set} WHERE item_id = ? AND ${open}`)
  tx(() => {
    const byItem = new Map<string, Receipt>()
    for (const o of receipts) if (typeof o.itemId === 'string' && !byItem.has(o.itemId)) byItem.set(o.itemId, o)
    for (const [itemId, o] of byItem) updItem.run(date, sha, o.where, o.storyId ?? null, o.trimId ?? null, o.restId ?? null, at.toISOString(), itemId, date)
    for (const o of receipts) upd.run(date, sha, o.where, o.storyId ?? null, o.trimId ?? null, o.restId ?? null, at.toISOString(), o.key, date)
    if (whole) {
      const keys = new Set(receipts.map((o) => o.key))
      const stale = db.prepare("SELECT key, item_id FROM inbox_keys WHERE status = 'done' AND edition = ?").all(date) as any[]
      const back = db.prepare("UPDATE inbox_keys SET status = 'pending', edition = NULL, edition_sha = NULL, where_ = NULL, story_id = NULL, trim_id = NULL, rest_id = NULL, done_at = NULL WHERE key = ?")
      for (const k of stale) if (!keys.has(k.key) && !(k.item_id && byItem.has(k.item_id))) back.run(k.key)
    }
  })
}

/**
 * Replay the receipts the live edition's provenance carries (after a crash past the switch).
 * Idempotent. Returns how many it applied, or the fixed reason it could not read them.
 */
export function replayReceipts(editionsDir: string, manifest: { date: string; edition?: { sha256: string }; provenance: { file: string } } | null): { applied: number; error?: string } {
  if (!manifest) return { applied: 0 }
  let pv: any
  try {
    pv = JSON.parse(readFileSync(join(editionsDir, manifest.provenance.file), 'utf8'))
  } catch {
    return { applied: 0, error: 'receipts-unreadable' }
  }
  const outs: Receipt[] = (Array.isArray(pv?.inbox) ? pv.inbox : []).filter((o: any) => typeof o?.key === 'string' && ['story', 'cut', 'rest'].includes(o.where))
  applyReceipts(manifest.date, manifest.edition?.sha256 ?? null, outs, new Date(), true)
  return { applied: outs.length }
}

// ---------- the state the app reads ----------

/**
 * data/inbox/state.json from the database: every link the reader sent, keyed as sent. Written as
 * it is read (one row at a time), so a long history never sits in memory at once.
 */
export const stateIo = { writeSync: writeSync as (fd: number, buf: Buffer, off: number, len: number) => number }

/** Every byte of a buffer, however short each write is; a write that makes no progress throws. */
function writeAll(fd: number, s: string) {
  const buf = Buffer.from(s)
  let off = 0
  while (off < buf.length) {
    const n = stateIo.writeSync(fd, buf, off, buf.length - off)
    if (!(n > 0)) throw Object.assign(new Error('short write'), { code: 'ESHORTWRITE' })
    off += n
  }
}

export function writeInboxState(): string | null {
  const file = stateFile()
  const tmp = `${file}.${process.pid}.tmp`
  let fd: number | null = null
  try {
    mkdirSync(dirname(file), { recursive: true })
    fd = openSync(tmp, 'w')
    const db = openDb()
    writeAll(fd, '{\n "links": {')
    let first = true
    const seen = db.prepare('SELECT 1 FROM inbox_links WHERE url = ?')
    const put = (url: string, v: object) => {
      writeAll(fd!, `${first ? '' : ','}\n  ${JSON.stringify(url)}: ${JSON.stringify(v)}`)
      first = false
    }
    for (const r of db.prepare('SELECT l.url AS url, k.status AS status, k.error AS error, k.edition AS edition, k.where_ AS where_, k.story_id AS story_id, k.trim_id AS trim_id, k.rest_id AS rest_id FROM inbox_links l LEFT JOIN inbox_keys k ON k.key = l.key ORDER BY l.line_offset').iterate() as Iterable<any>) {
      put(r.url, stateOf(r))
    }
    for (const b of db.prepare('SELECT url, code FROM inbox_bad WHERE url IS NOT NULL ORDER BY line_offset').iterate() as Iterable<any>) {
      if (!seen.get(b.url)) put(b.url, { status: 'failed', error: b.code })
    }
    writeAll(fd, '\n }\n}\n')
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tmp, file)
    return null
  } catch {
    if (fd !== null) try { closeSync(fd) } catch {}
    try { rmSync(tmp, { force: true }) } catch {}
    return 'inbox-state-write-failed'
  }
}

function stateOf(k: any): object {
  if (!k?.status || k.status === 'pending') return { status: 'waiting' }
  if (k.status === 'done') return { status: 'read', ...(k.edition ? { edition: k.edition } : {}), ...(k.where_ ? { where: k.where_ } : {}), ...(k.story_id ? { storyId: k.story_id } : {}), ...(k.trim_id ? { trimId: k.trim_id } : {}), ...(k.rest_id ? { restId: k.rest_id } : {}) }
  return { status: 'failed', error: k.error ?? 'failed' }
}

/** The state as an object (tests, small inboxes): read back from the file just written. */
export function inboxState(): InboxState {
  const err = writeInboxState()
  if (err) throw new Error(err)
  return JSON.parse(readFileSync(stateFile(), 'utf8'))
}
