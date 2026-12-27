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
  meta?: string | null // JSON ItemMeta
}

/** An item row's meta (kind, author, evidence), or an empty object. */
export function metaOf(r: Pick<ItemRow, 'meta'> | undefined | null): import('./types.ts').ItemMeta {
  if (!r?.meta) return {}
  try {
    const m = JSON.parse(r.meta)
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {}
  } catch {
    return {}
  }
}

export function parseLinks(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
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
  // a sent link whose outcome no published edition has recorded stays in, however long ago it was
  // read; so does one an earlier edition of this run's date placed (a same-day replacement places it
  // again, and counts what it places)
  const pending = new Set((db.prepare("SELECT item_id FROM inbox_keys WHERE (status = 'pending' OR (status = 'done' AND edition = ?)) AND item_id IS NOT NULL").all(ctx.date ?? '') as any[]).map((r) => r.item_id as string))
  const have = new Set(rows.map((r) => r.id))
  for (const id of pending) if (!have.has(id)) {
    const r = getItem(id)
    if (r && r.first_seen <= ctx.window.to.toISOString()) rows.push(r)
  }
  return rows.filter((r) => {
    const s = ctx.sourceById.get(r.source_id)
    // a relay's linked page (F4) is read for its story, never a window item of its own
    if (!s || s.id === 'origin') return false
    // a link the reader sent is in the window from when it was read, whatever its own date, and
    // until an edition records where it ended
    if (s.method === 'inbox') {
      if (pending.has(r.id)) return true
      const seen = Date.parse(r.first_seen)
      return seen >= ctx.window.from.getTime() && seen <= ctx.window.to.getTime()
    }
    return inWindow(r, firstFetched.get(r.source_id) ?? null, ctx.window)
  })
}
