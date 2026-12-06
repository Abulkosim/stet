// YouTube channels, by stored channel id (spikes/youtube/REPORT.md): the long-form feed (UULF) and
// the live feed (UULV) of each channel. A 404 on one of them means it is empty; when both answer
// something else than 200, the channel's own feed is read instead. A stream or premiere that has
// not started (no views yet) is skipped and picked up on a later run.
// Transcripts cannot be fetched from this server, so a video is an item of kind "video" whose
// text is its listing (title and description), with evidence "listing" and the note
// "Not transcribed". It never becomes a story on its own (stages/rank.ts, stages/fulltext.ts).
import { openDb } from './db.ts'
import { fetchText, blockedReason } from './http.ts'
import { canonicalUrl, decodeEntities, extractLinks, sha1 } from './util.ts'
import { isPublicHttpUrl } from '../../shared/settings.ts'
import { errorCode } from './codes.ts'
import type { Item, Source, SourceResult } from './types.ts'

export const NOT_TRANSCRIBED = 'Not transcribed'

export interface FeedEntry {
  videoId: string
  title: string
  published: string
  description: string
  views: number | null
  channel: string
}

const tag = (s: string, name: string) => {
  const m = s.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))
  return m ? decodeEntities(m[1]).trim() : ''
}

/** A channel or playlist feed (Atom), lifted from spikes/youtube/src/lib.ts. */
export function parseYoutubeFeed(xml: string): { title: string; entries: FeedEntry[] } {
  if (!/<feed[\s>]/.test(xml.slice(0, 2000))) throw new Error('not a feed')
  const head = xml.split('<entry>')[0]
  const channel = tag(head.replace(/<author>[\s\S]*$/, ''), 'title') || tag(head, 'name')
  const author = tag(head, 'name')
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    videoId: tag(e, 'yt:videoId'),
    title: tag(e, 'title'),
    published: tag(e, 'published'),
    description: tag(e, 'media:description'),
    views: (() => {
      const m = e.match(/<media:statistics views="(\d+)"/)
      return m ? Number(m[1]) : null
    })(),
    channel: tag(e, 'name') || author || channel,
  }))
  return { title: author || channel, entries: entries.filter((x) => /^[\w-]{6,20}$/.test(x.videoId) && !Number.isNaN(Date.parse(x.published))) }
}

export const feedUrl = (kind: 'channel' | 'UULF' | 'UULV', channelId: string) =>
  kind === 'channel' ? `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}` : `https://www.youtube.com/feeds/videos.xml?playlist_id=${kind}${channelId.slice(2)}`

export const isChannelId = (v: unknown): v is string => typeof v === 'string' && /^UC[\w-]{22}$/.test(v)

/** The channel id a YouTube URL names on its face (/channel/UC..., ?channel_id=UC...), or null. */
export function channelIdInUrl(url: string): string | null {
  try {
    const u = new URL(url)
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null
    const m = u.pathname.match(/^\/channel\/(UC[\w-]{22})/)
    const q = u.searchParams.get('channel_id')
    return m ? m[1] : isChannelId(q) ? q : null
  } catch {
    return null
  }
}

/** The canonical channel id in a channel page (lifted from the spike: 22 of 22 handles resolved). */
export function channelIdFromHtml(html: string): string | null {
  const m = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)
  return m ? m[1] : null
}

/**
 * A reader-added channel URL to a channel id: on its face, else from the channel page, once; the
 * answer is kept. The URL must be a public youtube.com address; net.ts makes the real check.
 */
export async function resolveChannelId(url: string, get: (u: string) => Promise<{ status: number; body: string; error?: string }> = (u) => fetchText(u, { timeoutMs: 20000, maxBytes: 3_000_000 })): Promise<{ id: string } | { error: string }> {
  const direct = channelIdInUrl(url)
  if (direct) return { id: direct }
  if (!isPublicHttpUrl(url)) return { error: 'bad-url' }
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {}
  if (!/(^|\.)youtube\.com$/.test(host)) return { error: 'not-youtube' }
  const db = openDb()
  const key = `yt-channel:${url}`
  const have = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as any
  if (have && isChannelId(have.value)) return { id: have.value }
  const r = await get(url)
  if (r.status !== 200) return { error: r.status ? `http-${r.status}` : errorCode(r.error ?? 'network') }
  const id = channelIdFromHtml(r.body)
  if (!id) return { error: 'no-channel-id' }
  db.prepare('INSERT OR REPLACE INTO kv (key, value, at) VALUES (?, ?, ?)').run(key, id, new Date().toISOString())
  return { id }
}

export function videoToItem(e: FeedEntry, source: Source, channelName: string): Item {
  const url = `https://www.youtube.com/watch?v=${e.videoId}`
  const desc = e.description.trim()
  const text = desc ? `${e.title}\n\n${desc}` : e.title
  return {
    id: `${source.id}:${e.videoId}`,
    sourceId: source.id,
    title: e.title || '(untitled video)',
    url,
    canonicalUrl: canonicalUrl(url),
    published: new Date(e.published).toISOString(),
    datePrecision: 'time',
    summaryText: desc.slice(0, 500),
    contentText: text,
    inlineIsPrimary: true,
    links: extractLinks(desc).filter((l) => !/^https?:\/\/(www\.)?youtube\.com\/(watch|@|channel|playlist)/.test(l)).slice(0, 60),
    guid: e.videoId,
    contentHash: sha1(text).slice(0, 12),
    meta: { kind: 'video', name: channelName, evidence: 'listing', note: NOT_TRANSCRIBED },
  }
}

type Get = (url: string) => Promise<{ status: number; body: string; error?: string }>

/** The video id of a YouTube video link (watch, youtu.be, shorts, live, embed), or null. */
export function youtubeVideoId(url: string): string | null {
  try {
    const u = new URL(url)
    const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
    let id: string | null = null
    if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0]
    else if (h === 'youtube.com' || h === 'youtube-nocookie.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]+)/)?.[1] ?? null)
    return id && /^[\w-]{6,20}$/.test(id) ? id : null
  } catch {
    return null
  }
}

/**
 * The listing reader for one video found anywhere but a channel feed (a link the reader sent, a
 * feed entry that is a video): its title and channel from YouTube's oEmbed answer, never a feed's
 * copy, never a transcript. Never throws.
 */
export async function readVideoListing(url: string, get: Get = (u) => fetchText(u, { accept: 'application/json', timeoutMs: 20000, maxBytes: 200_000 })): Promise<{ videoId: string; url: string; title: string; channel: string } | { error: string }> {
  const vid = youtubeVideoId(url)
  if (!vid) return { error: 'bad-url' }
  const watch = `https://www.youtube.com/watch?v=${vid}`
  try {
    const r = await get(`https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`)
    if (r.status !== 200) return { error: errorCode(r.status ? `HTTP ${r.status}` : (r.error ?? 'network')) }
    const j = JSON.parse(r.body)
    const title = typeof j?.title === 'string' ? j.title.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
    if (!title) return { error: 'no-title' }
    const channel = typeof j?.author_name === 'string' && j.author_name.trim() ? j.author_name.trim().slice(0, 100) : 'YouTube'
    return { videoId: vid, url: watch, title, channel }
  } catch (e: any) {
    return { error: e instanceof SyntaxError ? 'not-json' : errorCode(String(e?.code ?? e?.message ?? 'error')) }
  }
}

/** A video as an item of a source that is not a channel: listing only, never a story's text. */
export function listedVideoItem(l: { videoId: string; url: string; title: string; channel: string }, id: string, sourceId: string, extraMeta: Record<string, unknown> = {}, published: string | null = null, precision: Item['datePrecision'] = 'time'): Item {
  return {
    id,
    sourceId,
    title: l.title,
    url: l.url,
    canonicalUrl: canonicalUrl(l.url),
    published,
    // the precision the source gave (a sitemap's lastmod stays a lastmod), never promoted
    ...(published && precision ? { datePrecision: precision } : {}),
    summaryText: l.title,
    contentText: l.title,
    inlineIsPrimary: true,
    links: [],
    guid: l.videoId,
    contentHash: sha1(l.title).slice(0, 12),
    meta: { kind: 'video', name: l.channel, evidence: 'listing', note: NOT_TRANSCRIBED, ...extraMeta },
  }
}
const defaultGet: Get = (u) => fetchText(u, { accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.5', timeoutMs: 20000, maxBytes: 3_000_000 })

/** One channel's new videos. Never throws. */
export async function fetchYoutube(source: Source, _ctx: { now: Date }, deps: { get?: Get; resolve?: typeof resolveChannelId } = {}): Promise<SourceResult> {
  const t0 = performance.now()
  const get = deps.get ?? defaultGet
  const base: SourceResult = { id: source.id, type: source.type, method: source.method, ok: false, itemCount: 0, newestDate: null, ms: 0, items: [] }
  const done = (o: Partial<SourceResult>) => ({ ...base, ...o, ms: Math.round(performance.now() - t0) })
  let channelId = isChannelId(source.channelId) ? source.channelId : channelIdInUrl(source.url)
  if (!channelId) {
    const r = await (deps.resolve ?? resolveChannelId)(source.url)
    if ('error' in r) return done({ error: r.error })
    channelId = r.id
  }
  const entries = new Map<string, FeedEntry>()
  let title = ''
  const statuses: number[] = []
  let lastErr: string | null = null
  // a playlist counts only when it parsed (a 404 is a parsed empty playlist); an HTML error page
  // answered with 200 is a failure, and the channel feed decides
  let parsed = 0
  for (const kind of ['UULF', 'UULV'] as const) {
    const r = await get(feedUrl(kind, channelId))
    statuses.push(r.status)
    if (r.status !== 200) {
      if (r.status !== 404) lastErr = blockedReason(r.status, r.body, r.error) ?? `HTTP ${r.status}`
      continue
    }
    try {
      const f = parseYoutubeFeed(r.body)
      title ||= f.title
      for (const e of f.entries) if (!entries.has(e.videoId)) entries.set(e.videoId, e)
      parsed++
    } catch {
      lastErr = 'not-a-feed'
    }
  }
  if (!parsed) {
    // neither playlist answered: the channel feed says whether the channel is there
    const r = await get(feedUrl('channel', channelId))
    base.http = { status: r.status, ms: 0, finalUrl: feedUrl('channel', channelId), bytes: r.body.length, attempts: 1, ...(r.error ? { error: r.error } : {}) }
    if (r.status !== 200) return done({ error: r.status === 404 && lastErr ? lastErr : blockedReason(r.status, r.body, r.error) ?? lastErr ?? `HTTP ${r.status}` })
    try {
      const f = parseYoutubeFeed(r.body)
      title = f.title
      for (const e of f.entries) entries.set(e.videoId, e)
    } catch {
      return done({ error: 'not-a-feed' })
    }
  } else base.http = { status: 200, ms: 0, finalUrl: feedUrl('UULF', channelId), bytes: 0, attempts: 1 }
  // a stream or premiere that has not started has no views yet: skipped now, read on a later run
  const all = [...entries.values()]
  const live = all.filter((e) => e.views !== 0)
  const items = live.map((e) => videoToItem(e, source, title || source.name)).sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
  return done({
    ok: true,
    itemCount: items.length,
    keptCount: items.length,
    newestDate: items[0]?.published ?? null,
    extra: { emptyOk: true, channelId, notStarted: all.length - live.length, feeds: statuses },
    items,
  })
}
