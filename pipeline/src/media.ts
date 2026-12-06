// Media URLs: a post on X and a YouTube video are classified by their URL at every way in (feed
// entries, added sources, links the reader sends, article fetches after redirects) and always read
// by the post reader (src/x.ts) or the listing reader (src/youtube.ts). A feed's copy of a post or a
// video's description never stands in for the original: a post that cannot be read is listed only,
// with no text; a video is always listed only.
import { parseStatusUrl, getPosts, postToItem, type Getter, type XSession } from './x.ts'
import { youtubeVideoId, readVideoListing, listedVideoItem } from './youtube.ts'
import type { Item, Source } from './types.ts'

export type Media = { kind: 'x'; id: string; handle: string | null } | { kind: 'video'; videoId: string }

export function mediaOf(url: string | null | undefined): Media | null {
  if (!url) return null
  const p = parseStatusUrl(url)
  if (p) return { kind: 'x', ...p }
  const v = youtubeVideoId(url)
  return v ? { kind: 'video', videoId: v } : null
}

export interface MediaDeps {
  postGet?: Getter
  session?: XSession
  get?: (url: string) => Promise<{ status: number; body: string; error?: string }>
  pauseMs?: number
}

/**
 * The items of an ordinary source (a feed, a page) whose URL is a post or a video, read again by
 * the right reader. Other items pass unchanged. Never throws.
 */
export async function routeMedia(items: Item[], source: Source, now: Date, deps: MediaDeps = {}): Promise<Item[]> {
  const media = items.map((it) => mediaOf(it.url))
  if (!media.some(Boolean)) return items
  const ids = media.filter((m): m is Extract<Media, { kind: 'x' }> => m?.kind === 'x').map((m) => ({ id: m.id, handle: m.handle }))
  let byId = new Map<string, ReturnType<typeof postToItem>>()
  if (ids.length) {
    try {
      const got = await getPosts(ids, now, { get: deps.postGet, session: deps.session, pauseMs: deps.pauseMs })
      for (const p of got.posts) {
        const it = postToItem(p, source)
        byId.set(p.id, it)
        for (const x of p.posts) byId.set(x.id, it)
      }
    } catch {
      byId = new Map()
    }
  }
  const out: Item[] = []
  const seen = new Set<string>()
  for (const [i, it] of items.entries()) {
    const m = media[i]
    let next: Item = it
    if (m?.kind === 'x') {
      next = byId.get(m.id) ?? {
        // not read: listed, never a text
        ...it,
        summaryText: undefined,
        contentText: undefined,
        inlineIsPrimary: true,
        links: [],
        meta: { kind: 'post', ...(m.handle ? { by: `@${m.handle}` } : {}), evidence: 'listing', note: 'post could not be read' },
      }
    } else if (m?.kind === 'video') {
      const l = await readVideoListing(it.url, deps.get).catch(() => ({ error: 'network' }))
      next = 'error' in l
        ? { ...it, summaryText: undefined, contentText: undefined, inlineIsPrimary: true, links: [], meta: { kind: 'video', evidence: 'listing', note: 'Not transcribed' } }
        : listedVideoItem(l, it.id, source.id, {}, it.published ?? null)
    }
    if (seen.has(next.id)) continue
    seen.add(next.id)
    out.push(next)
  }
  return out
}
