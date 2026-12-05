// Fetched texts: one file per item under data/texts/, a row per item in the texts table.
// A text is fetched once per item and again only when the item's content hash changes.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from './db.ts'
import { paths } from './config.ts'
import { fetchFullText } from './fullText.ts'
import { sha1 } from './util.ts'
import type { ItemRow } from './items.ts'
import type { Item, Source } from './types.ts'

export interface TextRec {
  item_id: string
  url: string
  ok: number
  method: string | null
  reason: string | null
  chars: number
  file: string | null
  content_hash: string | null
  page_title: string | null
  page_date: string | null
  links: string | null
  fetched_at: string
}

const fileFor = (itemId: string) => `${itemId.replace(/[^a-zA-Z0-9.-]+/g, '-').slice(0, 80)}-${sha1(itemId).slice(0, 8)}.txt`

export function rowToItem(r: ItemRow): Item {
  return {
    id: r.id,
    sourceId: r.source_id,
    title: r.title,
    url: r.url,
    canonicalUrl: r.canonical_url,
    published: r.published,
    datePrecision: r.date_precision as Item['datePrecision'],
    summaryText: r.summary_text ?? undefined,
    contentText: r.content_text ?? undefined,
    inlineIsPrimary: !!r.inline_is_primary,
    links: JSON.parse(r.links || '[]'),
    product: r.product ?? undefined,
    version: r.version ?? undefined,
    noise: r.noise,
    contentHash: r.content_hash ?? undefined,
  }
}

export function getText(itemId: string): TextRec | undefined {
  return openDb().prepare('SELECT * FROM texts WHERE item_id = ?').get(itemId) as unknown as TextRec | undefined
}

export function readText(rec: TextRec | undefined): string {
  if (!rec?.ok || !rec.file) return ''
  const f = join(paths.texts, rec.file)
  return existsSync(f) ? readFileSync(f, 'utf8') : ''
}

/** Fetch (or reuse) the primary text of an item. Never throws. */
export async function ensureText(r: ItemRow, source: Source, now: Date): Promise<TextRec> {
  const db = openDb()
  const have = getText(r.id)
  if (have && have.content_hash === r.content_hash && (have.ok ? existsSync(join(paths.texts, have.file!)) : Date.parse(have.fetched_at) > now.getTime() - 6 * 3600e3)) return have
  let ft
  try {
    ft = await fetchFullText(rowToItem(r), source)
  } catch (e: any) {
    ft = { ok: false, method: 'error', reason: String(e?.message ?? e).slice(0, 200), textLen: 0, text: '' } as any
  }
  const text: string = ft.text ?? ''
  const ok = ft.ok && text.length > 0
  const file = ok ? fileFor(r.id) : null
  if (ok) writeFileSync(join(paths.texts, file!), text)
  const rec: TextRec = {
    item_id: r.id,
    url: r.url,
    ok: ok ? 1 : 0,
    method: ft.method ?? null,
    reason: ft.reason ?? null,
    chars: ok ? text.length : 0,
    file,
    content_hash: r.content_hash,
    page_title: ft.pageTitle ?? null,
    page_date: ft.pageDate ?? null,
    links: JSON.stringify(ft.links ?? []),
    fetched_at: now.toISOString(),
  }
  db.prepare(
    `INSERT OR REPLACE INTO texts (item_id, url, ok, method, reason, status, chars, file, content_hash, page_title, page_date, links, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(rec.item_id, rec.url, rec.ok, rec.method, rec.reason, ft.status ?? null, rec.chars, rec.file, rec.content_hash, rec.page_title, rec.page_date, rec.links, rec.fetched_at)
  return rec
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export function dateWords(iso: string | null, precision?: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  if (precision === 'month') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
}

/** The text a writer sees and the judge checks: a metadata header from the fetch, then the body. */
export function withHeader(r: ItemRow, source: Source, rec: TextRec | undefined, body: string): string {
  const title = rec?.page_title && source.method === 'html-list' ? rec.page_title : r.title
  const lines = [`Title: ${title}`, `Source: ${source.name}`]
  const pub = dateWords(r.published ?? rec?.page_date ?? null, r.published ? r.date_precision : 'day')
  if (pub) lines.push(`Published: ${pub}`)
  if (r.version) lines.push(`Version: ${r.version}`)
  lines.push(`URL: ${r.url}`)
  return `${lines.join('\n')}\n\n${body}`
}
