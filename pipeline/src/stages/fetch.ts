// Stage 2, fetch and store. Every source through fetchSource (at most 6 requests in flight,
// 2 per host, conditional GET where the host supports it). A failed source is recorded and the
// run goes on. Items are validated before they reach SQLite; each source is stored in its own
// transaction, so one bad item fails its own source and nothing else.
// Items are upserted: first_seen never moves; edited content updates the hash.
// A source's items, its state row and its fetch-log row are written in one transaction; if any
// of it fails, the transaction rolls back, a fixed failure is recorded for that source on its
// own, and the loop goes on to the next source.
// At the end the stage snapshots the run's window (id, source, canonical URL, noise class): the
// counts of this run are computed from that snapshot, never again from the mutable item rows.
import { openDb, tx } from '../db.ts'
import { fetchContained } from '../fetchSource.ts'
import { httpStats, saveMeta } from '../http.ts'
import { itemProblem } from '../itemCheck.ts'
import { windowItems, getItem, type ItemRow } from '../items.ts'
import { sha256 } from '../util.ts'
import { writeInboxState } from '../inbox.ts'
import { beginXSession, prunePostText } from '../x.ts'
import { beginListingBudget, resolvedMeta } from '../media.ts'
import { resolvedForRefresh } from '../texts.ts'
import type { RunCtx } from '../run.ts'
import type { Item, SourceResult } from '../types.ts'

export { itemProblem }

/** One item of the run's window as it was counted. */
export interface WindowSnap {
  id: string
  source_id: string
  canonical_url: string
  noise: string | null
  row?: string // digest of the row's content when snapshotted: a resumed run checks it
}

/**
 * The parts of an item row later stages read: title, links, dates, version, body. The meta as the
 * source gave it: a page's resolution to a post or a video (src/media.ts applyResolved, made by a
 * later stage of the same run or restored at a refresh) comes from its text, which the run binds by
 * digest, so it never makes a snapshotted row look changed.
 */
function rowDigest(r: ItemRow): string {
  return sha256(JSON.stringify([r.title, r.url, r.canonical_url, r.published, r.date_precision, r.product, r.version, r.content_hash, r.summary_text, r.content_text, r.links, r.noise, r.prerelease, feedMetaOf(r.meta ?? null)]))
}
function feedMetaOf(meta: string | null): string | null {
  if (!meta || !meta.includes('"resolved"')) return meta
  try {
    const m = JSON.parse(meta)
    return m && typeof m === 'object' && 'resolved' in m ? (m.feedMeta ?? null) : meta
  } catch {
    return meta
  }
}
export function snapshotRow(r: ItemRow): WindowSnap {
  return { id: r.id, source_id: r.source_id, canonical_url: r.canonical_url, noise: r.noise, row: rowDigest(r) }
}
/** Ids of snapshotted items whose row is gone or changed since (or that the snapshot cannot vouch for). */
export function rowsChangedSinceSnapshot(snap: WindowSnap[]): string[] {
  return snap.filter((w) => {
    const r = getItem(w.id)
    return !r || !w.row || rowDigest(r) !== w.row
  }).map((w) => w.id)
}

export interface FetchOut {
  sources: { id: string; ok: boolean; status?: number; notModified?: boolean; error?: string; items: number; newItems: number; invalid: number; ms: number; capped: boolean }[]
  window: WindowSnap[] // the run's window, snapshotted after the fetch
  ok: number
  failed: number
  items: number
  newItems: number
  requests: number
  notModified: number
  paths?: { x: any[]; youtube: { channels: number; ok: number; videos: number; notStarted: number }; inbox: { links: number; new: number; read: number; failed: Record<string, number>; deferred?: number; badLines?: number } | null; prunedPosts?: number }
}

/** Store one source's result in its own transaction. Returns what happened; never throws. */
export function storeSource(ctx: RunCtx, r: SourceResult): FetchOut['sources'][number] {
  const db = openDb()
  const now = ctx.now.toISOString()
  const src = ctx.sourceById.get(r.id)
  let newItems = 0
  let invalid = typeof r.extra?.invalid === 'number' ? r.extra.invalid : 0
  let ok = r.ok
  let error = r.error
  const valid: Item[] = []
  const seen = new Set<string>()
  for (const it of r.items) {
    if (itemProblem(it)) {
      invalid++
      continue
    }
    if (seen.has(it.id)) continue // one source listing the same entry twice
    seen.add(it.id)
    valid.push(it)
  }
  // a source that may be quiet (an inbox with nothing new, a day without an AI News issue) is ok empty
  if (r.ok && !valid.length && !(r.extra as any)?.emptyOk) {
    ok = false
    error = `no valid items (${invalid} invalid)`
  }
  const capped = src?.method === 'github-api' && r.items.length >= 30
  // the source summary comes from the valid items, never from the parser's raw values
  const newest = valid.map((i) => i.published).filter((p): p is string => typeof p === 'string').sort().at(-1) ?? null
  const status = Number.isInteger(r.http?.status) ? r.http!.status : null
  const notModified = r.http?.notModified ? 1 : 0
  const ms = Number.isFinite(r.ms) ? Math.round(r.ms) : null
  const writeState = (okNow: boolean, err: string | null, count: number, fresh: number) => {
    db.prepare(
      `UPDATE sources SET first_fetched_at = COALESCE(first_fetched_at, CASE WHEN ? THEN ? END), last_run_id = ?, last_ok_at = CASE WHEN ? THEN ? ELSE last_ok_at END,
       last_status = ?, last_error = ?, consecutive_failures = CASE WHEN ? THEN 0 ELSE consecutive_failures + 1 END, item_count = ?, newest = COALESCE(?, newest) WHERE id = ?`,
    ).run(okNow ? 1 : 0, now, ctx.runId, okNow ? 1 : 0, now, status, err, okNow ? 1 : 0, count, okNow ? newest : null, r.id)
    db.prepare(`INSERT OR REPLACE INTO fetch_log (run_id, source_id, ok, status, not_modified, error, ms, items, new_items, capped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      ctx.runId, r.id, okNow ? 1 : 0, status, notModified, err, ms, count, fresh, capped ? 1 : 0,
    )
  }
  try {
    tx(() => {
      const exists = db.prepare('SELECT 1 FROM items WHERE id = ?')
      const insert = db.prepare(`INSERT INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position, meta)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      const update = db.prepare(`UPDATE items SET title = ?, url = ?, canonical_url = ?, published = COALESCE(?, published), date_precision = COALESCE(?, date_precision), last_seen = ?, content_hash = ?,
        summary_text = ?, content_text = ?, inline_is_primary = ?, links = ?, product = ?, version = ?, prerelease = ?, noise = ?, position = ?, meta = ? WHERE id = ? AND source_id = ?`)
      valid.forEach((it, pos) => {
        it.id = keepAssignedId(it, r.id, seen)
        // a page that redirected to a post or a video keeps what its text found (author, kind,
        // evidence) through an unchanged refresh: the feed's copy never makes it an article again
        const feedMeta = it.meta ? JSON.stringify(it.meta) : null
        const res = resolvedForRefresh(it.id, it.url, it.contentHash ?? null)
        const metaStr = res ? resolvedMeta(res.mediaMeta, res.resolvedUrl, feedMeta) : feedMeta
        const row = [it.title, it.url, it.canonicalUrl, it.published ?? null, it.datePrecision ?? null, now, it.contentHash ?? null, it.summaryText ?? null, it.contentText ?? null, it.inlineIsPrimary ? 1 : 0, JSON.stringify(it.links ?? []), it.product ?? null, it.version ?? null, it.prerelease ? 1 : 0, it.noise ?? null, pos, metaStr] as const
        if (exists.get(it.id)) update.run(...row, it.id, r.id)
        else {
          newItems++
          insert.run(it.id, r.id, it.title, it.url, it.canonicalUrl, it.published ?? null, it.datePrecision ?? null, now, now, it.contentHash ?? null, it.summaryText ?? null, it.contentText ?? null, it.inlineIsPrimary ? 1 : 0, JSON.stringify(it.links ?? []), it.product ?? null, it.version ?? null, it.prerelease ? 1 : 0, it.noise ?? null, pos, metaStr)
        }
      })
      writeState(ok, error ?? null, valid.length, newItems)
      // a source's own rows that must land with its items, or not at all (the inbox's pending links)
      r.commit?.(new Set(valid.map((it) => it.id)))
    })
  } catch (e: any) {
    // rolled back: nothing of this source was stored. Record a fixed failure on its own.
    ok = false
    newItems = 0
    error = `store failed: ${String(e?.code ?? e?.name ?? 'error').replace(/[^\w-]/g, '').slice(0, 40)}`
    try {
      tx(() => writeState(false, error!, 0, 0))
    } catch {}
  }
  return { id: r.id, ok, status: status ?? undefined, notModified: !!notModified, error, items: ok ? valid.length : 0, newItems, invalid, ms: ms ?? 0, capped }
}

/**
 * A markdown entry keeps the id it was first stored under. One with an explicit anchor is found
 * by its URL (the anchor); one whose id came from its heading text, when only its heading
 * changed, by its body: same source, same date, same body hash.
 */
function keepAssignedId(it: Item & { idFrom?: string }, sourceId: string, batch: Set<string>): string {
  const from = it.idFrom
  delete it.idFrom
  if (from !== 'heading' && from !== 'anchor') return it.id
  const db = openDb()
  if (db.prepare('SELECT 1 FROM items WHERE id = ?').get(it.id)) return it.id
  if (from === 'anchor') {
    // the anchor is in the URL: an entry stored before anchors were preferred keeps its id
    const byUrl = db.prepare('SELECT id FROM items WHERE source_id = ? AND url = ? ORDER BY first_seen LIMIT 1').get(sourceId, it.url) as any
    return byUrl?.id && !batch.has(byUrl.id) ? byUrl.id : it.id
  }
  if (!it.contentHash) return it.id
  const prev = db.prepare('SELECT id FROM items WHERE source_id = ? AND content_hash = ? AND COALESCE(published, \'\') = ? ORDER BY first_seen LIMIT 1').get(sourceId, it.contentHash, it.published ?? '') as any
  return prev?.id && !batch.has(prev.id) ? prev.id : it.id
}

export async function fetchStage(ctx: RunCtx) {
  const db = openDb()
  // one X budget for the whole run, whoever asks; post text past its retention goes first
  beginXSession()
  beginListingBudget()
  const pruned = prunePostText(ctx.now, ctx.cfg.windowHours)
  const before = { ...httpStats }
  const results: SourceResult[] = await Promise.all(ctx.sources.map((s) => fetchContained(s, { window: ctx.window, now: ctx.now })))
  saveMeta()
  const ins = db.prepare('INSERT INTO sources (id) VALUES (?) ON CONFLICT(id) DO NOTHING')
  for (const s of ctx.sources) ins.run(s.id)
  const out: FetchOut = { sources: [], window: [], ok: 0, failed: 0, items: 0, newItems: 0, requests: httpStats.requests - before.requests, notModified: httpStats.notModified - before.notModified }
  for (const r of results) {
    let s: FetchOut['sources'][number]
    try {
      s = storeSource(ctx, r)
    } catch (e: any) {
      // storeSource records its own failures; this only guards the loop
      s = { id: String(r?.id ?? 'unknown'), ok: false, error: 'store failed', items: 0, newItems: 0, invalid: 0, ms: 0, capped: false }
    }
    out.sources.push(s)
    if (s.ok) out.ok++
    else out.failed++
    out.items += s.items
    out.newItems += s.newItems
  }
  out.window = windowItems(ctx).map(snapshotRow)
  // posts, videos and sent links: what each path did, for the run line and provenance
  const ex = (m: string) => results.filter((r) => r.method === m)
  const x = ex('x-links').map((r) => r.extra as any).filter(Boolean)
  const yt = ex('youtube')
  const ib = ex('inbox').map((r) => r.extra as any).filter(Boolean)
  out.paths = {
    x: x.map((e) => ({ issues: e.issues, links: e.links, inWindow: e.inWindow, cached: e.cached, fetched: e.fetched, failed: e.failed, failedCodes: e.failedCodes, deferred: e.deferred, routes: e.routes })),
    youtube: { channels: yt.length, ok: yt.filter((r) => r.ok).length, videos: yt.reduce((n, r) => n + r.items.length, 0), notStarted: yt.reduce((n, r) => n + ((r.extra as any)?.notStarted ?? 0), 0) },
    inbox: ib[0] ? { links: ib[0].links, new: ib[0].new, read: ib[0].read, failed: ib[0].failed, deferred: ib[0].deferred, badLines: ib[0].badLines } : null,
    prunedPosts: pruned,
  }
  const stateError = writeInboxState()
  if (stateError) console.error(`could not write data/inbox/state.json (${stateError})`)
  const failed = out.sources.filter((s) => !s.ok).map((s) => `${s.id} (${s.error})`)
  const invalid = out.sources.reduce((n, s) => n + s.invalid, 0)
  const p = out.paths!
  const xl = p.x.map((e) => `X: ${e.issues} AI News issues, ${e.links} post links, ${e.inWindow} made in the window: ${e.cached} cached, ${e.fetched} fetched, ${e.failed} failed${e.deferred ? `, ${e.deferred} left for the next run` : ''} (${Object.entries(e.routes ?? {}).map(([k, v]: any) => `${k} ${v.ok} ok/${v.failed} failed${v.rested ? `/${v.rested} rests` : ''}`).join(', ')})`).join('; ')
  const yl = `YouTube: ${p.youtube.ok}/${p.youtube.channels} channels, ${p.youtube.videos} videos listed${p.youtube.notStarted ? `, ${p.youtube.notStarted} not started` : ''}`
  const il = p.inbox ? `inbox: ${p.inbox.links} links, ${p.inbox.new} new, ${p.inbox.read} read, ${Object.values(p.inbox.failed ?? {}).reduce((a: number, b: any) => a + b, 0)} failed${p.inbox.deferred ? `, ${p.inbox.deferred} waiting for X budget` : ''}${p.inbox.badLines ? `, ${p.inbox.badLines} bad lines` : ''}${p.prunedPosts ? `; ${p.prunedPosts} old posts lost their text (retention)` : ''}` : 'inbox off'
  return {
    out,
    line: `${out.ok}/${ctx.sources.length} sources ok, ${out.items} items (${out.newItems} new${invalid ? `, ${invalid} invalid dropped` : ''}), ${out.requests} requests, ${out.notModified} answered 304, ${out.window.length} items in the window${failed.length ? `; failed: ${failed.join(', ')}` : ''}\n         ${[xl, yl, il].filter(Boolean).join('\n         ')}`,
  }
}
