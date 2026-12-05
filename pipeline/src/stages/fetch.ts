// Stage 2, fetch and store. Every source through fetchSource (at most 6 requests in flight,
// 2 per host, conditional GET where the host supports it). A failed source is recorded and the
// run goes on. Items are upserted: first_seen never moves; edited content updates the hash.
import { openDb, tx } from '../db.ts'
import { fetchSource } from '../fetchSource.ts'
import { httpStats, saveMeta } from '../http.ts'
import type { RunCtx } from '../run.ts'
import type { Item, SourceResult } from '../types.ts'

export interface FetchOut {
  sources: { id: string; ok: boolean; status?: number; notModified?: boolean; error?: string; items: number; newItems: number; ms: number; capped: boolean }[]
  ok: number
  failed: number
  items: number
  newItems: number
  requests: number
  notModified: number
}

export async function fetchStage(ctx: RunCtx) {
  const db = openDb()
  const before = { ...httpStats }
  const results: SourceResult[] = await Promise.all(ctx.sources.map((s) => fetchSource(s)))
  saveMeta()
  const now = ctx.now.toISOString()
  const exists = db.prepare('SELECT content_hash FROM items WHERE id = ?')
  const insert = db.prepare(`INSERT INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const update = db.prepare(`UPDATE items SET title = ?, url = ?, canonical_url = ?, published = COALESCE(?, published), date_precision = COALESCE(?, date_precision), last_seen = ?, content_hash = ?,
    summary_text = ?, content_text = ?, inline_is_primary = ?, links = ?, product = ?, version = ?, prerelease = ?, noise = ?, position = ? WHERE id = ?`)
  const out: FetchOut = { sources: [], ok: 0, failed: 0, items: 0, newItems: 0, requests: httpStats.requests - before.requests, notModified: httpStats.notModified - before.notModified }
  tx(() => {
    for (const r of results) {
      let newItems = 0
      const seen = new Set<string>()
      r.items.forEach((it: Item, pos: number) => {
        if (seen.has(it.id)) return // one source listing the same entry twice
        seen.add(it.id)
        const row = [it.title, it.url, it.canonicalUrl, it.published, it.datePrecision ?? null, now, it.contentHash ?? null, it.summaryText ?? null, it.contentText ?? null, it.inlineIsPrimary ? 1 : 0, JSON.stringify(it.links ?? []), it.product ?? null, it.version ?? null, it.prerelease ? 1 : 0, it.noise ?? null, pos] as const
        if (exists.get(it.id)) update.run(...row, it.id)
        else {
          newItems++
          insert.run(it.id, r.id, it.title, it.url, it.canonicalUrl, it.published, it.datePrecision ?? null, now, now, it.contentHash ?? null, it.summaryText ?? null, it.contentText ?? null, it.inlineIsPrimary ? 1 : 0, JSON.stringify(it.links ?? []), it.product ?? null, it.version ?? null, it.prerelease ? 1 : 0, it.noise ?? null, pos)
        }
      })
      const src = ctx.sourceById.get(r.id)!
      const capped = src.method === 'github-api' && r.items.length >= 30
      db.prepare(
        `UPDATE sources SET first_fetched_at = COALESCE(first_fetched_at, CASE WHEN ? THEN ? END), last_run_id = ?, last_ok_at = CASE WHEN ? THEN ? ELSE last_ok_at END,
         last_status = ?, last_error = ?, consecutive_failures = CASE WHEN ? THEN 0 ELSE consecutive_failures + 1 END, item_count = ?, newest = ? WHERE id = ?`,
      ).run(r.ok ? 1 : 0, now, ctx.runId, r.ok ? 1 : 0, now, r.http?.status ?? null, r.error ?? null, r.ok ? 1 : 0, r.itemCount, r.newestDate, r.id)
      db.prepare(`INSERT OR REPLACE INTO fetch_log (run_id, source_id, ok, status, not_modified, error, ms, items, new_items, capped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        ctx.runId, r.id, r.ok ? 1 : 0, r.http?.status ?? null, r.http?.notModified ? 1 : 0, r.error ?? null, r.ms, r.itemCount, newItems, capped ? 1 : 0,
      )
      out.sources.push({ id: r.id, ok: r.ok, status: r.http?.status, notModified: r.http?.notModified, error: r.error, items: r.itemCount, newItems, ms: r.ms, capped })
      if (r.ok) out.ok++
      else out.failed++
      out.items += r.itemCount
      out.newItems += newItems
    }
  })
  const failed = out.sources.filter((s) => !s.ok).map((s) => `${s.id} (${s.error})`)
  return {
    out,
    line: `${out.ok}/${ctx.sources.length} sources ok, ${out.items} items (${out.newItems} new), ${out.requests} requests, ${out.notModified} answered 304${failed.length ? `; failed: ${failed.join(', ')}` : ''}`,
  }
}
