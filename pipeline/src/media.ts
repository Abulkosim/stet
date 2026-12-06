// Media URLs: a post on X and a YouTube video are classified by their URL at every way in (feed
// entries, added sources, links the reader sends, article fetches after redirects) and always read
// by the post reader (src/x.ts) or the listing reader (src/youtube.ts). A feed's copy of a post or a
// video's description never stands in for the original.
// - A feed entry keeps its own id whatever reader read it and whether the read worked, so a failed
//   read today and a good one tomorrow are one row.
// - Only entries of the window are read, each id once; at most MAX_LISTINGS_PER_RUN video
//   listings a run, 4 at a time, 10 s each, cached; the rest are listed from the feed's title alone
//   and read on a later run.
// - A post that could not be read is "unread": listed, never a text, with its own cut reason.
import { parseStatusUrl, getPosts, postToItem, type Getter, type XSession } from './x.ts'
import { youtubeVideoId, readVideoListing, listedVideoItem } from './youtube.ts'
import { fetchText } from './http.ts'
import { openDb } from './db.ts'
import type { FullText, Item, Source } from './types.ts'
import type { ItemRow } from './items.ts'

export type Media = { kind: 'x'; id: string; handle: string | null } | { kind: 'video'; videoId: string }

export function mediaOf(url: string | null | undefined): Media | null {
  if (!url) return null
  const p = parseStatusUrl(url)
  if (p) return { kind: 'x', ...p }
  const v = youtubeVideoId(url)
  return v ? { kind: 'video', videoId: v } : null
}

export const MAX_LISTINGS_PER_RUN = 40
export const LISTING_CONCURRENCY = 4
export const LISTING_TIMEOUT_MS = 10_000
const LISTING_TTL_MS = 30 * 86400e3

type Listing = { videoId: string; url: string; title: string; channel: string }
type Get = (url: string) => Promise<{ status: number; body: string; error?: string }>

/** The run's budget of listing reads: one per run (src/stages/fetch.ts starts it). */
export class ListingBudget {
  left: number
  private active = 0
  private waiting: (() => void)[] = []
  private concurrency: number
  constructor(n = MAX_LISTINGS_PER_RUN, concurrency = LISTING_CONCURRENCY) {
    this.left = n
    this.concurrency = concurrency
  }
  /** Read one listing within the budget, or null when the run's budget is spent. */
  async read(f: () => Promise<Listing | { error: string }>): Promise<Listing | { error: string } | null> {
    if (this.left <= 0) return null
    this.left--
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.waiting.push(r))
    this.active++
    try {
      return await f()
    } finally {
      this.active--
      this.waiting.shift()?.()
    }
  }
}
let budget: ListingBudget | null = null
export const beginListingBudget = (b = new ListingBudget()) => (budget = b)
const listingBudget = () => budget ?? (budget = new ListingBudget())

const timedGet: Get = (u) => fetchText(u, { accept: 'application/json', timeoutMs: LISTING_TIMEOUT_MS, maxBytes: 200_000 })

// one lookup in flight per video id, whoever asks (every feed of the run and the inbox): a feed
// that lists one video forty times spends one read of the budget, not forty
const inflight = new Map<string, Promise<Listing | { error: string } | null>>()

/** A video's listing: from the cache, else read within the run's budget; null when not read this run. */
export function videoListing(videoId: string, now: Date, get: Get = timedGet, b = listingBudget()): Promise<Listing | { error: string } | null> {
  const going = inflight.get(videoId)
  if (going) return going
  const p = lookupListing(videoId, now, get, b).finally(() => inflight.delete(videoId))
  inflight.set(videoId, p)
  return p
}

async function lookupListing(videoId: string, now: Date, get: Get, b: ListingBudget): Promise<Listing | { error: string } | null> {
  const db = openDb()
  const key = `listing:${videoId}`
  const hit = db.prepare('SELECT value, at FROM kv WHERE key = ?').get(key) as any
  if (hit && now.getTime() - Date.parse(hit.at) < LISTING_TTL_MS) {
    try {
      const v = JSON.parse(hit.value)
      if (v?.videoId === videoId && typeof v.title === 'string') return v
    } catch {}
  }
  const r = await b.read(() => readVideoListing(`https://www.youtube.com/watch?v=${videoId}`, get))
  if (r && !('error' in r)) db.prepare('INSERT OR REPLACE INTO kv (key, value, at) VALUES (?, ?, ?)').run(key, JSON.stringify(r), now.toISOString())
  return r
}

export interface MediaDeps {
  postGet?: Getter
  session?: XSession
  get?: Get
  pauseMs?: number
  budget?: ListingBudget
  window?: { from: Date; to: Date }
}

/** In the window: dated in it (a day of slack for day precision), or undated. */
function inWindow(it: Item, w?: { from: Date; to: Date }): boolean {
  if (!w || !it.published) return true
  const t = Date.parse(it.published)
  if (!Number.isFinite(t)) return true
  return t >= w.from.getTime() - 86400e3 && t <= w.to.getTime() + 86400e3
}

/** A media entry listed from the feed's own title: no text, read on a later run or never. */
function listedOnly(it: Item, m: Media, extra: Record<string, unknown> = {}): Item {
  return {
    ...it,
    summaryText: undefined,
    contentText: undefined,
    inlineIsPrimary: true,
    links: [],
    meta: m.kind === 'x' ? { kind: 'post', ...(m.handle ? { by: `@${m.handle}` } : {}), evidence: 'listing', unread: true, note: 'post could not be read', ...extra } : { kind: 'video', evidence: 'listing', note: 'Not transcribed', ...extra },
  }
}

/**
 * The items of an ordinary source (a feed, a page) whose URL is a post or a video, read again by
 * the right reader. Other items pass unchanged. Never throws; one bad post never costs another.
 */
export async function routeMedia(items: Item[], source: Source, now: Date, deps: MediaDeps = {}): Promise<Item[]> {
  const media = items.map((it) => mediaOf(it.url))
  if (!media.some(Boolean)) return items
  // the window first, each post once
  const want = new Map<string, { id: string; handle: string | null }>()
  items.forEach((it, i) => {
    const m = media[i]
    if (m?.kind === 'x' && inWindow(it, deps.window) && !want.has(m.id)) want.set(m.id, { id: m.id, handle: m.handle })
  })
  const byId = new Map<string, ReturnType<typeof postToItem>>()
  if (want.size) {
    let got: Awaited<ReturnType<typeof getPosts>> | null = null
    try {
      got = await getPosts([...want.values()], now, { get: deps.postGet, session: deps.session, pauseMs: deps.pauseMs })
    } catch {
      got = null
    }
    for (const p of got?.posts ?? []) {
      // each post converted on its own: one bad post's text never costs the others
      try {
        const it = postToItem(p, source)
        byId.set(p.id, it)
        for (const x of p.posts) byId.set(x.id, it)
      } catch {}
    }
  }
  const b = deps.budget ?? listingBudget()
  const out: Item[] = []
  const seen = new Set<string>()
  // listings read concurrently within the budget
  const listings = await Promise.all(
    items.map(async (it, i) => {
      const m = media[i]
      if (m?.kind !== 'video' || !inWindow(it, deps.window)) return null
      try {
        return await videoListing(m.videoId, now, deps.get, b)
      } catch {
        return { error: 'network' }
      }
    }),
  )
  for (const [i, it] of items.entries()) {
    const m = media[i]
    let next: Item = it
    if (m?.kind === 'x') {
      const p = byId.get(m.id)
      // the feed entry keeps its id: one row whether the read worked today or tomorrow
      next = p ? { ...p, id: it.id, sourceId: source.id, published: p.published ?? it.published, datePrecision: p.published ? p.datePrecision : it.datePrecision } : listedOnly(it, m)
    } else if (m?.kind === 'video') {
      const l = listings[i]
      next = l && !('error' in l) ? listedVideoItem(l, it.id, source.id, {}, it.published ?? null, it.datePrecision ?? null) : listedOnly(it, m)
    }
    if (seen.has(next.id)) continue
    seen.add(next.id)
    out.push(next)
  }
  return out
}

/**
 * A stored item whose page redirected to a post or a video: read by that reader, as for a sent
 * link. A post's text is its author's own words (full when read whole); a video is its listing.
 * Returns what that reader found (`mediaMeta`: kind, author, evidence) and the post's or video's
 * own URL (`resolvedUrl`); the caller (src/texts.ts ensureText) keeps both with the text and puts
 * them on the item (applyResolved), so it is never treated as an article.
 */
export async function readMediaAsText(r: ItemRow, mediaUrl: string, now: Date, deps: MediaDeps = {}): Promise<FullText & { mediaMeta?: Record<string, unknown>; resolvedUrl?: string }> {
  const m = mediaOf(mediaUrl)
  const base = { itemId: r.id, url: r.url, ms: 0, snippetLen: 0 }
  if (m?.kind === 'x') {
    const got = await getPosts([{ id: m.id, handle: m.handle }], now, { get: deps.postGet, session: deps.session, pauseMs: 0 })
    const p = got.posts[0]
    if (!p) {
      const mediaMeta = { kind: 'post', ...(m.handle ? { by: `@${m.handle}` } : {}), evidence: 'listing', unread: true, note: 'post could not be read' }
      return { ...base, ok: false, method: 'x-post', reason: got.deferred ? 'deferred' : 'x-unreadable', textLen: 0, mediaUrl, mediaMeta, resolvedUrl: permalinkOf(mediaUrl) }
    }
    const it = postToItem(p, { id: r.source_id } as Source)
    const text = it.contentText ?? ''
    return { ...base, ok: text.length > 0, method: `x-post (${p.route})`, evidence: it.meta?.evidence ?? 'full', textLen: text.length, text, mediaMeta: { ...(it.meta ?? {}) }, resolvedUrl: it.url } as FullText & { text: string }
  }
  if (m?.kind === 'video') {
    const l = await videoListing(m.videoId, now, deps.get)
    const mediaMeta = { kind: 'video', evidence: 'listing', note: 'Not transcribed', ...(l && !('error' in l) ? { name: l.channel } : {}) }
    const text = l && !('error' in l) ? l.title : ''
    return { ...base, ok: text.length > 0, method: 'video-listing', evidence: 'listing', textLen: text.length, text, mediaMeta, resolvedUrl: l && !('error' in l) ? l.url : `https://www.youtube.com/watch?v=${m.videoId}` } as FullText & { text: string }
  }
  return { ...base, ok: false, method: 'none', reason: 'media-url', textLen: 0, mediaUrl }
}

const permalinkOf = (u: string) => {
  const p = parseStatusUrl(u)
  return p ? `https://x.com/${p.handle ?? 'i'}/status/${p.id}` : u
}

/**
 * The item's meta as the reader of the page it redirected to found it, with what the feed said kept
 * apart (`feedMeta`, the stored string): src/stages/fetch.ts digests a row by its feed meta, so the
 * resolution, made inside a run or restored at a refresh, never changes a snapshotted row.
 */
export function resolvedMeta(mediaMeta: Record<string, unknown>, resolvedUrl: string, feedMeta: string | null): string {
  return JSON.stringify({ ...mediaMeta, resolved: resolvedUrl, feedMeta })
}

/** Put a text's resolution on its item, keeping the feed's own meta; nothing when it is already there. */
export function applyResolved(itemId: string, mediaMeta: Record<string, unknown>, resolvedUrl: string) {
  const db = openDb()
  const row = db.prepare('SELECT meta FROM items WHERE id = ?').get(itemId) as any
  if (!row) return
  let cur: any = null
  try {
    cur = row.meta ? JSON.parse(row.meta) : null
  } catch {}
  const feedMeta = cur && typeof cur === 'object' && 'resolved' in cur ? (cur.feedMeta ?? null) : (row.meta ?? null)
  const next = resolvedMeta(mediaMeta, resolvedUrl, feedMeta)
  if (next !== row.meta) db.prepare('UPDATE items SET meta = ? WHERE id = ?').run(next, itemId)
}
