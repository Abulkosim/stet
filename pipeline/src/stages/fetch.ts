// Stage 2, fetch and store. Every source through fetchSource (at most 6 requests in flight,
// 2 per host, conditional GET where the host supports it). A failed source is recorded and the
// run goes on. Items are validated before they reach SQLite; each source is stored in its own
// transaction, so one bad item fails its own source and nothing else.
// Items are upserted: first_seen never moves; edited content updates the hash.
import { openDb, tx } from '../db.ts'
import { fetchSource } from '../fetchSource.ts'
import { httpStats, saveMeta } from '../http.ts'
import { isHttpUrl } from '../util.ts'
import type { RunCtx } from '../run.ts'
import type { Item, SourceResult } from '../types.ts'

export interface FetchOut {
  sources: { id: string; ok: boolean; status?: number; notModified?: boolean; error?: string; items: number; newItems: number; invalid: number; ms: number; capped: boolean }[]
  ok: number
  failed: number
  items: number
  newItems: number
  requests: number
  notModified: number
}

const PRECISIONS = new Set(['time', 'day', 'month', 'lastmod'])

/** Why an item cannot be stored, or null. Checked before any value is bound. */
export function itemProblem(it: Item): string | null {
  if (!it || typeof it !== 'object') return 'not an object'
  if (typeof it.id !== 'string' || !it.id) return 'no id'
  if (typeof it.title !== 'string') return 'no title'
  if (!isHttpUrl(it.url)) return 'no http(s) url'
  if (typeof it.canonicalUrl !== 'string' || !it.canonicalUrl) return 'no canonical url'
  if (it.published != null && (typeof it.published !== 'string' || Number.isNaN(Date.parse(it.published)))) return 'bad published date'
  if (it.datePrecision != null && !PRECISIONS.has(it.datePrecision)) return 'bad date precision'
  for (const k of ['summaryText', 'contentText', 'product', 'version', 'noise', 'contentHash'] as const) if (it[k] != null && typeof it[k] !== 'string') return `bad ${k}`
  if (it.links != null && !Array.isArray(it.links)) return 'bad links'
  return null
}

/** Store one source's result in its own transaction. Returns what happened; never throws. */
export function storeSource(ctx: RunCtx, r: SourceResult): FetchOut['sources'][number] {
  const db = openDb()
  const now = ctx.now.toISOString()
  const src = ctx.sourceById.get(r.id)
  let newItems = 0
  let invalid = 0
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
  if (r.ok && !valid.length) {
    ok = false
    error = `no valid items (${invalid} invalid)`
  }
  const capped = src?.method === 'github-api' && r.items.length >= 30
  try {
    tx(() => {
      const exists = db.prepare('SELECT 1 FROM items WHERE id = ?')
      const insert = db.prepare(`INSERT INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      const update = db.prepare(`UPDATE items SET title = ?, url = ?, canonical_url = ?, published = COALESCE(?, published), date_precision = COALESCE(?, date_precision), last_seen = ?, content_hash = ?,
        summary_text = ?, content_text = ?, inline_is_primary = ?, links = ?, product = ?, version = ?, prerelease = ?, noise = ?, position = ? WHERE id = ? AND source_id = ?`)
      valid.forEach((it, pos) => {
        const row = [it.title, it.url, it.canonicalUrl, it.published ?? null, it.datePrecision ?? null, now, it.contentHash ?? null, it.summaryText ?? null, it.contentText ?? null, it.inlineIsPrimary ? 1 : 0, JSON.stringify(it.links ?? []), it.product ?? null, it.version ?? null, it.prerelease ? 1 : 0, it.noise ?? null, pos] as const
        if (exists.get(it.id)) update.run(...row, it.id, r.id)
        else {
          newItems++
          insert.run(it.id, r.id, it.title, it.url, it.canonicalUrl, it.published ?? null, it.datePrecision ?? null, now, now, it.contentHash ?? null, it.summaryText ?? null, it.contentText ?? null, it.inlineIsPrimary ? 1 : 0, JSON.stringify(it.links ?? []), it.product ?? null, it.version ?? null, it.prerelease ? 1 : 0, it.noise ?? null, pos)
        }
      })
    })
  } catch (e: any) {
    ok = false
    newItems = 0
    error = `store failed: ${String(e?.code ?? e?.name ?? 'error')}`
  }
  // the source's state and this run's fetch log, recorded whether the items were stored or not
  db.prepare(
    `UPDATE sources SET first_fetched_at = COALESCE(first_fetched_at, CASE WHEN ? THEN ? END), last_run_id = ?, last_ok_at = CASE WHEN ? THEN ? ELSE last_ok_at END,
     last_status = ?, last_error = ?, consecutive_failures = CASE WHEN ? THEN 0 ELSE consecutive_failures + 1 END, item_count = ?, newest = ? WHERE id = ?`,
  ).run(ok ? 1 : 0, now, ctx.runId, ok ? 1 : 0, now, r.http?.status ?? null, error ?? null, ok ? 1 : 0, valid.length, r.newestDate, r.id)
  db.prepare(`INSERT OR REPLACE INTO fetch_log (run_id, source_id, ok, status, not_modified, error, ms, items, new_items, capped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    ctx.runId, r.id, ok ? 1 : 0, r.http?.status ?? null, r.http?.notModified ? 1 : 0, error ?? null, r.ms, valid.length, newItems, capped ? 1 : 0,
  )
  return { id: r.id, ok, status: r.http?.status, notModified: r.http?.notModified, error, items: valid.length, newItems, invalid, ms: r.ms, capped }
}

export async function fetchStage(ctx: RunCtx) {
  const db = openDb()
  const before = { ...httpStats }
  const results: SourceResult[] = await Promise.all(ctx.sources.map((s) => fetchSource(s)))
  saveMeta()
  const ins = db.prepare('INSERT INTO sources (id) VALUES (?) ON CONFLICT(id) DO NOTHING')
  for (const s of ctx.sources) ins.run(s.id)
  const out: FetchOut = { sources: [], ok: 0, failed: 0, items: 0, newItems: 0, requests: httpStats.requests - before.requests, notModified: httpStats.notModified - before.notModified }
  for (const r of results) {
    const s = storeSource(ctx, r)
    out.sources.push(s)
    if (s.ok) out.ok++
    else out.failed++
    out.items += s.items
    out.newItems += s.newItems
  }
  const failed = out.sources.filter((s) => !s.ok).map((s) => `${s.id} (${s.error})`)
  const invalid = out.sources.reduce((n, s) => n + s.invalid, 0)
  return {
    out,
    line: `${out.ok}/${ctx.sources.length} sources ok, ${out.items} items (${out.newItems} new${invalid ? `, ${invalid} invalid dropped` : ''}), ${out.requests} requests, ${out.notModified} answered 304${failed.length ? `; failed: ${failed.join(', ')}` : ''}`,
  }
}
