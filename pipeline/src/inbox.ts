// Links the reader sent. The app appends them to data/inbox/links.jsonl (one InboxLink per line).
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
// Outcomes: an item and its "pending" row are committed together with the source's items (the
// fetch stage's transaction). A pending item stays in the run window until a published edition
// records where it ended: in a story, in the cuts, or (a video) in the deeper layer. Those
// outcomes are written into the edition's provenance before the manifest switches, applied after
// it, and replayed from the live manifest's provenance at the start of every run and tick, so a
// crash between the switch and the database write loses nothing.
import { existsSync, openSync, readSync, closeSync, fstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, INBOX_SOURCE } from './config.ts'
import { openDb, tx } from './db.ts'
import { fetchFullText } from './fullText.ts'
import { getPosts, parseStatusUrl, postToItem, type Getter, type XSession } from './x.ts'
import { youtubeVideoId, readVideoListing, listedVideoItem } from './youtube.ts'
import { mediaOf } from './media.ts'
import { canonicalUrl, permalink, sha1, writeDurable } from './util.ts'
import { errorCode } from './codes.ts'
import { validateInboxLink, isPublicHttpUrl, type InboxLink, type InboxState } from '../../shared/settings.ts'
import type { Item, Source, SourceResult } from './types.ts'

export { INBOX_SOURCE, youtubeVideoId }
export const MAX_INBOX_PER_RUN = 30
export const SCAN_BYTES = 256 * 1024
export const MAX_LINE = 8192
export const inboxFile = () => join(DATA_DIR, 'inbox', 'links.jsonl')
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
  const p = permalink(url)
  return p ? `url:${canonicalUrl(p)}` : null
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

/** One old row of the first inbox table becomes the new tables' rows, once. */
function migrateOld() {
  const db = openDb()
  if ((db.prepare('SELECT COUNT(*) AS n FROM inbox_keys').get() as any).n) return
  const old = db.prepare('SELECT url, added_at, status, item_id, error, edition, processed_at FROM inbox').all() as any[]
  if (!old.length) return
  tx(() => {
    for (const r of old) {
      const key = linkKey(r.url)
      if (!key) continue
      db.prepare('INSERT OR IGNORE INTO inbox_links (url, key, added_at, note, line_offset) VALUES (?, ?, ?, NULL, NULL)').run(r.url, key, r.added_at)
      // the first table never recorded where a link ended: one whose item is still stored waits
      // for the next published edition to record it; one without an item stays as it was
      const stored = r.item_id && db.prepare('SELECT 1 FROM items WHERE id = ?').get(r.item_id)
      const status = r.status === 'failed' ? 'failed' : stored ? 'pending' : 'done'
      db.prepare('INSERT OR IGNORE INTO inbox_keys (key, status, item_id, error, edition, read_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(key, status, r.item_id, r.error, status === 'done' ? r.edition : null, r.processed_at, status === 'done' ? r.processed_at : null)
    }
  })
}

/**
 * Read what was appended to the file since the last scan: about `maxBytes` a call (never more than
 * one line past it), whole lines only. A line still being written waits; a line longer than
 * MAX_LINE is one bad record and the rest of it is skipped. Never throws on the file's content.
 */
export function scanInbox(file = inboxFile(), maxBytes = SCAN_BYTES): { valid: number; bad: number; bytes: number } {
  migrateOld()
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
}

/** One link to an item, a fixed failure code, or "deferred" (over the run's X budget). Never throws. */
export async function readLink(l: InboxLink, now: Date, deps: InboxDeps = {}, hops = 0): Promise<{ item: Item } | { error: string } | { deferred: true }> {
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
      const v = await readVideoListing(l.url, deps.get)
      if ('error' in v) return { error: v.error }
      return { item: listedVideoItem(v, id, INBOX_SOURCE.id, { ...sentMeta, note: 'Not transcribed; sent by you' }) }
    }
    // an article, read like any feed entry's page
    const ft = await (deps.article ?? fetchFullText)({ id, sourceId: INBOX_SOURCE.id, title: '', url, canonicalUrl: canonicalUrl(url), published: null, links: [] }, INBOX_SOURCE)
    // it redirected to a post or a video: that reader reads it, once
    if (!ft.ok && ft.mediaUrl && hops === 0) {
      const r = await readLink({ ...l, url: ft.mediaUrl }, now, deps, 1)
      return 'item' in r ? { item: { ...r.item, id } } : r
    }
    if (!ft.ok || !ft.text) return { error: errorCode(ft.reason ?? 'no-text') }
    let host = ''
    try {
      host = new URL(url).hostname.replace(/^www\./, '')
    } catch {}
    const title = (ft.pageTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || host
    return {
      item: {
        id,
        sourceId: INBOX_SOURCE.id,
        title,
        url,
        canonicalUrl: canonicalUrl(url),
        published: ft.pageDate ?? null,
        datePrecision: ft.pageDate ? 'time' : null,
        summaryText: ft.text.slice(0, 500),
        contentText: ft.text,
        inlineIsPrimary: true,
        links: (ft.links ?? []).slice(0, 60),
        contentHash: sha1(ft.text).slice(0, 12),
        meta: { kind: 'blog', name: host, evidence: ft.evidence ?? 'partial', ...sentMeta },
      },
    }
  } catch (e: any) {
    return { error: errorCode(String(e?.code ?? e?.message ?? 'error')) }
  }
}

// ---------- the source ----------

type KeyRow = { key: string; status: 'pending' | 'failed'; item_id: string | null; error: string | null }

/**
 * The inbox as a source: new keys read once, at most 30 a run. The items and their rows are
 * committed together by the fetch stage (SourceResult.commit, inside its transaction).
 */
export async function fetchInbox(source: Source, ctx: { window: { from: Date; to: Date }; now: Date }, deps: InboxDeps & { file?: string } = {}): Promise<SourceResult> {
  const t0 = performance.now()
  const db = openDb()
  const scanned = scanInbox(deps.file)
  const todo = db
    .prepare('SELECT l.key AS key, l.url AS url, l.added_at AS added_at, l.note AS note FROM inbox_links l WHERE l.key NOT IN (SELECT key FROM inbox_keys) AND l.line_offset = (SELECT MIN(x.line_offset) FROM inbox_links x WHERE x.key = l.key) ORDER BY l.line_offset LIMIT ?')
    .all(MAX_INBOX_PER_RUN) as any[]
  // keys migrated without an offset are already in inbox_keys; a link whose offset is null and key
  // unknown cannot occur
  const items: Item[] = []
  const rows: KeyRow[] = []
  const failed: Record<string, number> = {}
  let deferred = 0
  for (const l of todo) {
    const r = await readLink({ url: l.url, addedAt: l.added_at, ...(l.note ? { note: l.note } : {}) }, ctx.now, deps)
    if ('deferred' in r) deferred++
    else if ('item' in r) {
      items.push(r.item)
      rows.push({ key: l.key, status: 'pending', item_id: r.item.id, error: null })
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
    commit: (stored: Set<string>) => {
      const put = db.prepare('INSERT OR IGNORE INTO inbox_keys (key, status, item_id, error, read_at) VALUES (?, ?, ?, ?, ?)')
      for (const r of rows) {
        if (r.status === 'pending' && !stored.has(r.item_id!)) put.run(r.key, 'failed', null, 'invalid-item', at)
        else put.run(r.key, r.status, r.item_id, r.error, at)
      }
    },
  }
}

/** Ids of sent items whose outcome no published edition has recorded yet: they stay in the window. */
export function pendingItemIds(): Set<string> {
  return new Set((openDb().prepare("SELECT item_id FROM inbox_keys WHERE status = 'pending' AND item_id IS NOT NULL").all() as any[]).map((r) => r.item_id as string))
}

// ---------- outcomes ----------

export interface InboxOutcome {
  key: string
  itemId: string
  where: 'story' | 'cut' | 'rest'
  storyId?: string
  trimId?: string
}

/**
 * Where each pending sent item ended in an edition, from the run's candidates. A sent item of the
 * window that reached no candidate (counted as routine) ended in the cuts, with no trim of its own.
 */
export function inboxOutcomes(candidates: { storyId: string; members: string[]; attached: string[] }[], published: Set<string>, isListing: (itemId: string) => boolean, windowIds: string[] = []): InboxOutcome[] {
  const byItem = new Map((openDb().prepare("SELECT key, item_id FROM inbox_keys WHERE status = 'pending' AND item_id IS NOT NULL").all() as any[]).map((r) => [r.item_id as string, r.key as string]))
  const out: InboxOutcome[] = []
  const done = new Set<string>()
  // a story first: an item in a published story ended there, even if a cut cluster also holds it
  for (const pass of ['story', 'other'] as const) {
    for (const c of candidates) {
      const inStory = published.has(c.storyId)
      if ((pass === 'story') !== inStory) continue
      for (const id of [...c.members, ...c.attached]) {
        const key = byItem.get(id)
        if (!key || done.has(key)) continue
        done.add(key)
        if (inStory) out.push({ key, itemId: id, where: 'story', storyId: c.storyId })
        else out.push({ key, itemId: id, where: isListing(id) ? 'rest' : 'cut', trimId: `trim-${c.storyId}` })
      }
    }
  }
  for (const id of windowIds) {
    const key = byItem.get(id)
    if (!key || done.has(key)) continue
    done.add(key)
    out.push({ key, itemId: id, where: isListing(id) ? 'rest' : 'cut' })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** Record outcomes for an edition. Idempotent: a key already done keeps its first edition. */
export function applyInboxOutcomes(date: string, outcomes: InboxOutcome[], at = new Date()) {
  const db = openDb()
  const upd = db.prepare("UPDATE inbox_keys SET status = 'done', edition = ?, where_ = ?, story_id = ?, trim_id = ?, done_at = ? WHERE key = ? AND status = 'pending'")
  tx(() => {
    for (const o of outcomes) upd.run(date, o.where, o.storyId ?? null, o.trimId ?? null, at.toISOString(), o.key)
  })
}

/** Replay the outcomes the live edition's provenance carries (after a crash past the switch). */
export function replayInboxOutcomes(editionsDir: string, manifest: { date: string; provenance: { file: string } } | null): number {
  if (!manifest) return 0
  try {
    const pv = JSON.parse(readFileSync(join(editionsDir, manifest.provenance.file), 'utf8'))
    const outs: InboxOutcome[] = Array.isArray(pv?.inbox) ? pv.inbox : []
    applyInboxOutcomes(manifest.date, outs)
    return outs.length
  } catch {
    return 0
  }
}

// ---------- the state the app reads ----------

/** data/inbox/state.json from the database alone: every link the reader sent, keyed as sent. */
export function inboxState(): InboxState {
  migrateOld()
  const db = openDb()
  const keys = new Map((db.prepare('SELECT * FROM inbox_keys').all() as any[]).map((r) => [r.key as string, r]))
  const state: InboxState = { links: {} }
  for (const l of db.prepare('SELECT url, key FROM inbox_links ORDER BY line_offset').all() as any[]) {
    const k = keys.get(l.key)
    if (!k || k.status === 'pending') state.links[l.url] = { status: 'waiting' }
    else if (k.status === 'done')
      state.links[l.url] = { status: 'read', ...(k.edition ? { edition: k.edition } : {}), ...(k.where_ ? { where: k.where_ } : {}), ...(k.story_id ? { storyId: k.story_id } : {}), ...(k.trim_id ? { trimId: k.trim_id } : {}) } as any
    else state.links[l.url] = { status: 'failed', error: k.error ?? 'failed' }
  }
  for (const b of db.prepare('SELECT url, code FROM inbox_bad WHERE url IS NOT NULL ORDER BY line_offset').all() as any[]) if (!state.links[b.url]) state.links[b.url] = { status: 'failed', error: b.code }
  return state
}

/** Write data/inbox/state.json. Returns a fixed code when it could not, so the run can say so. */
export function writeInboxState(): string | null {
  try {
    writeDurable(stateFile(), JSON.stringify(inboxState(), null, 1) + '\n')
    return null
  } catch {
    return 'inbox-state-write-failed'
  }
}
