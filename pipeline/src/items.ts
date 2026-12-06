// Reading stored items back.
import { openDb } from './db.ts'
import { inWindow, type RunCtx } from './run.ts'

export interface ItemRow {
  id: string
  source_id: string
  title: string
  url: string
  canonical_url: string
  published: string | null
  date_precision: string | null
  first_seen: string
  last_seen: string
  content_hash: string | null
  summary_text: string | null
  content_text: string | null
  inline_is_primary: number
  links: string
  product: string | null
  version: string | null
  prerelease: number
  noise: string | null
  position: number
}

export function getItem(id: string): ItemRow | undefined {
  return openDb().prepare('SELECT * FROM items WHERE id = ?').get(id) as unknown as ItemRow | undefined
}

/** Items of enabled sources in the run's window, noise included. */
export function windowItems(ctx: RunCtx): ItemRow[] {
  const db = openDb()
  const firstFetched = new Map((db.prepare('SELECT id, first_fetched_at FROM sources').all() as any[]).map((r) => [r.id, r.first_fetched_at as string | null]))
  // a cheap pre-filter: dated items from two days before the window on, and anything first seen in it
  const floor = new Date(ctx.window.from.getTime() - 2 * 86400e3).toISOString()
  const rows = db.prepare('SELECT * FROM items WHERE (published >= ? OR published IS NULL OR first_seen >= ? OR date_precision IN (\'month\', \'lastmod\')) AND first_seen <= ?').all(floor, ctx.window.from.toISOString(), ctx.window.to.toISOString()) as unknown as ItemRow[]
  return rows.filter((r) => ctx.sourceById.has(r.source_id) && inWindow(r, firstFetched.get(r.source_id) ?? null, ctx.window))
}
