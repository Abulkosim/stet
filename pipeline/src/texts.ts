// Fetched texts. A body is stored once under its content digest (data/texts/<sha256>.txt) and
// never overwritten, so the text a past verdict cites stays on disk. The texts table holds, per
// item, the latest fetch: which URL was read, how (method), what the text is (evidence) and the
// digest of the body. A text is fetched again when the item's content hash or URL changes.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from './db.ts'
import { paths } from './config.ts'
import { fetchFullText } from './fullText.ts'
import { readMediaAsText, applyResolved } from './media.ts'
import { sha256, writeAtomic, permalink } from './util.ts'
import { metaOf, parseLinks, type ItemRow } from './items.ts'
import { sourceLine } from './kinds.ts'
import type { Item, Source } from './types.ts'

export type Evidence = 'full' | 'partial' | 'listing'

export interface TextRec {
  item_id: string
  url: string
  ok: number
  method: string | null
  reason: string | null
  chars: number
  file: string | null // relative to data/texts/
  digest: string | null // sha256 of the body
  evidence: Evidence | null
  content_hash: string | null
  page_title: string | null
  page_site?: string | null // og:site_name (display data)
  page_byline?: string | null // the page's author line (display data)
  page_date: string | null
  links: string | null
  fetched_at: string
  resolved_from?: string | null // the item URL asked for, when the page redirected to a post or a video (url is then its own)
  media_meta?: string | null // JSON: what that reader found (kind, author, evidence)
}

/** What a story's primary text is bound to: written in fulltext, required at write, judge and publish. */
export interface TextBinding {
  itemId: string
  url: string
  method: string
  digest: string
  file: string
  evidence: Evidence
  chars: number
}

export const fileForDigest = (digest: string) => `${digest}.txt`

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
    links: parseLinks(r.links),
    product: r.product ?? undefined,
    version: r.version ?? undefined,
    noise: r.noise,
    contentHash: r.content_hash ?? undefined,
    ...(r.meta ? { meta: metaOf(r) } : {}),
  }
}

export function getText(itemId: string): TextRec | undefined {
  return openDb().prepare('SELECT * FROM texts WHERE item_id = ?').get(itemId) as unknown as TextRec | undefined
}

/** A stored body by digest; empty when it is missing or its bytes do not match the digest. */
export function readByDigest(digest: string | null | undefined): string {
  if (!digest || !/^[0-9a-f]{64}$/.test(digest)) return ''
  const f = join(paths.texts, fileForDigest(digest))
  if (!existsSync(f)) return ''
  const body = readFileSync(f, 'utf8')
  return sha256(body) === digest ? body : ''
}

export function readText(rec: TextRec | undefined): string {
  if (!rec?.ok) return ''
  return readByDigest(rec.digest)
}

export function bindingOf(rec: TextRec | undefined): TextBinding | null {
  if (!rec?.ok || !rec.digest || !rec.file || !rec.method || !rec.evidence) return null
  return { itemId: rec.item_id, url: rec.url, method: rec.method, digest: rec.digest, file: rec.file, evidence: rec.evidence, chars: rec.chars }
}

/** Store a body under its digest. Never overwrites: the same digest is the same bytes. */
export function storeBody(text: string): { digest: string; file: string } {
  const digest = sha256(text)
  const file = fileForDigest(digest)
  const f = join(paths.texts, file)
  if (!existsSync(f) || readByDigest(digest) === '') writeAtomic(f, text)
  return { digest, file }
}

/**
 * May a stored article be reused? Only a fetch of the same URL for the same content whose body is
 * intact; and when the item carries no revision signal (no content hash, as on list pages), only
 * a fetch from the last 20 hours: a later day's run asks again (the HTTP cache makes that a
 * conditional GET), so a publisher's correction is picked up.
 */
export function reusableText(have: Pick<TextRec, 'url' | 'content_hash' | 'fetched_at'> & { resolved_from?: string | null }, r: Pick<ItemRow, 'url' | 'content_hash'>, now: Date, bodyIntact: boolean): boolean {
  if (!bodyIntact || askedUrl(have) !== r.url || have.content_hash !== r.content_hash) return false
  if (r.content_hash == null && !(Date.parse(have.fetched_at) > now.getTime() - 20 * 3600e3)) return false
  return true
}

/** The item URL a text was fetched for: the page asked for, even when it redirected to a post. */
const askedUrl = (t: { url: string; resolved_from?: string | null }) => t.resolved_from ?? t.url

/** The resolution a text carries (a page that redirected to a post or a video), or null. */
function mediaOfText(t: Pick<TextRec, 'url' | 'media_meta' | 'resolved_from'>): Record<string, unknown> | null {
  if (!t.media_meta || !t.resolved_from) return null
  try {
    const m = JSON.parse(t.media_meta)
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null
  } catch {
    return null
  }
}

/**
 * What a stored text says its item is, when the page redirected to a post or a video: for the
 * fetch stage, which puts it back on the item at a feed refresh (the feed's copy would otherwise
 * make it an article again, credited to the feed). Only for a text of that same URL and content.
 */
export function resolvedForRefresh(itemId: string, url: string, contentHash: string | null): { mediaMeta: Record<string, unknown>; resolvedUrl: string } | null {
  const t = openDb().prepare('SELECT url, media_meta, resolved_from, content_hash FROM texts WHERE item_id = ?').get(itemId) as any
  if (!t || t.resolved_from !== url || (t.content_hash ?? null) !== (contentHash ?? null)) return null
  const m = mediaOfText(t)
  return m ? { mediaMeta: m, resolvedUrl: t.url } : null
}

/**
 * The byline and site name of the exact body a story is bound to: from the body's own record (by
 * digest), else from the item's text row when that row is still that body; undefined otherwise. A
 * byline read with a later, different body is never given for an older one.
 */
export function textRecForDigest(itemId: string, digest: string | null | undefined): Pick<TextRec, 'page_byline' | 'page_site'> | undefined {
  if (!digest) return undefined
  const db = openDb()
  const m = db.prepare('SELECT page_byline, page_site FROM text_meta WHERE item_id = ? AND digest = ?').get(itemId, digest) as any
  if (m) return { page_byline: m.page_byline ?? null, page_site: m.page_site ?? null }
  const t = getText(itemId)
  return t && t.digest === digest ? { page_byline: t.page_byline ?? null, page_site: t.page_site ?? null } : undefined
}

function keepTextMeta(rec: Pick<TextRec, 'item_id' | 'digest' | 'page_byline' | 'page_site' | 'page_title' | 'fetched_at'>) {
  if (!rec.digest) return
  openDb()
    .prepare('INSERT OR IGNORE INTO text_meta (item_id, digest, page_byline, page_site, page_title, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(rec.item_id, rec.digest, rec.page_byline ?? null, rec.page_site ?? null, rec.page_title ?? null, rec.fetched_at)
}

/** Fetch (or reuse) the primary text of an item. Never throws. */
export async function ensureText(r: ItemRow, source: Source, now: Date): Promise<TextRec> {
  const db = openDb()
  const have = getText(r.id)
  // reuse only a fetch of the same URL for the same content, whose body is still intact
  if (have && (have.ok ? reusableText(have, r, now, readText(have) !== '') : have.content_hash === r.content_hash && askedUrl(have) === r.url && Date.parse(have.fetched_at) > now.getTime() - 6 * 3600e3)) {
    // a reused text brings back what it is: the post's or video's kind, author and evidence
    const m = mediaOfText(have)
    if (m) applyResolved(r.id, m, have.url)
    if (have.ok) keepTextMeta(have)
    return have
  }
  let ft: any
  try {
    ft = await fetchFullText(rowToItem(r), source)
    // a feed entry that redirected to a post or a video: the same reader as for a sent link
    if (!ft.ok && ft.mediaUrl) ft = await readMediaAsText(r, ft.mediaUrl, now)
  } catch (e: any) {
    ft = { ok: false, method: 'error', reason: String(e?.code ?? e?.name ?? 'error').slice(0, 60), textLen: 0, text: '' } as any
  }
  const text: string = ft.text ?? ''
  const ok = ft.ok && text.length > 0
  const stored = ok ? storeBody(text) : null
  const resolved = ft.mediaMeta && ft.resolvedUrl ? { meta: ft.mediaMeta as Record<string, unknown>, url: ft.resolvedUrl as string } : null
  if (resolved) applyResolved(r.id, resolved.meta, resolved.url)
  const rec: TextRec = {
    item_id: r.id,
    // a page that redirected to a post or a video: the text is that post's or video's, at its URL
    url: resolved?.url ?? r.url,
    resolved_from: resolved ? r.url : null,
    media_meta: resolved ? JSON.stringify(resolved.meta) : null,
    ok: ok ? 1 : 0,
    method: ft.method ?? null,
    reason: ft.reason ?? null,
    chars: ok ? text.length : 0,
    file: stored?.file ?? null,
    digest: stored?.digest ?? null,
    evidence: ok ? (ft.evidence ?? 'partial') : null,
    content_hash: r.content_hash,
    page_title: ft.pageTitle ?? null,
    page_date: ft.pageDate ?? null,
    page_site: ft.pageSite ?? null,
    page_byline: ft.pageByline ?? null,
    links: JSON.stringify(ft.links ?? []),
    fetched_at: now.toISOString(),
  }
  db.prepare(
    `INSERT OR REPLACE INTO texts (item_id, url, ok, method, reason, status, chars, file, digest, evidence, content_hash, page_title, page_date, page_site, page_byline, links, fetched_at, resolved_from, media_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(rec.item_id, rec.url, rec.ok, rec.method, rec.reason, ft.status ?? null, rec.chars, rec.file, rec.digest, rec.evidence, rec.content_hash, rec.page_title, rec.page_date, rec.page_site ?? null, rec.page_byline ?? null, rec.links, rec.fetched_at, rec.resolved_from ?? null, rec.media_meta ?? null)
  if (ok) keepTextMeta(rec)
  return rec
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** A date in words at the precision it was given; null when it cannot be stated honestly. */
export function dateWords(iso: string | null, precision?: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  if (precision === 'month') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
  if (precision === 'time' || precision === 'day') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
  return null
}

/** A date for a prompt, in words, with its precision and meaning; never a bare ISO string. */
export function dateLabel(iso: string | null, precision: string | null): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return 'unknown'
  const d = new Date(iso)
  if (precision === 'lastmod') return `unknown (the sitemap says the page was last modified ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}; not a publication date)`
  if (precision === 'month') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} (month only, no day given)`
  if (precision === 'day') return `${dateWords(iso, 'day')} (day only)`
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** A publication date the edition may carry: only a real time or day, never a month or a sitemap lastmod. */
export function publishedForEdition(iso: string | null, precision: string | null): string | undefined {
  if (!iso || Number.isNaN(Date.parse(iso))) return undefined
  return precision === 'time' || precision === 'day' ? iso : undefined
}

/** The text a writer sees and the judge checks: a metadata header from the fetch, then the body. */
export function withHeader(r: ItemRow, source: Source, rec: TextRec | undefined, body: string): string {
  const title = rec?.page_title && source.method === 'html-list' ? rec.page_title : r.title
  const lines = [`Title: ${title}`, `Source: ${sourceLine(r, source)}`]
  if (r.date_precision === 'lastmod') {
    const lm = r.published ? new Date(r.published) : null
    if (lm && !Number.isNaN(lm.getTime())) lines.push(`Sitemap last modified (not a publication date): ${MONTHS[lm.getUTCMonth()]} ${lm.getUTCDate()}, ${lm.getUTCFullYear()}`)
    const pd = dateWords(rec?.page_date ?? null, 'time')
    if (pd) lines.push(`Published: ${pd}`)
  } else {
    const pub = r.published ? dateWords(r.published, r.date_precision) : dateWords(rec?.page_date ?? null, 'time')
    if (pub) lines.push(`Published: ${pub}`)
  }
  if (r.version) lines.push(`Version: ${r.version}`)
  // the public permalink only: a stored URL from before the permalink policy never reaches a model
  // (no public permalink can be made: the URL is left out rather than sent as it is stored)
  const pub = permalink(r.url)
  if (pub) lines.push(`URL: ${pub}`)
  return `${lines.join('\n')}\n\n${body}`
}
