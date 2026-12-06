// Links the reader sent. The app appends them to data/inbox/links.jsonl (one InboxLink per line);
// the pipeline reads each new one once:
// - a post on X through the links path (src/x.ts),
// - a YouTube video through its listing (the oEmbed answer: title and channel; never transcribed),
// - anything else as an article, through the normal fetcher and its boundary (net.ts).
// A link is hostile input: it is checked with isPublicHttpUrl first, and net.ts still checks every
// address it resolves to. Every link ends as an item (which reaches a story or the cut list, and is
// then "read") or as "failed" with a fixed code. data/inbox/state.json is written every run.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, INBOX_SOURCE } from './config.ts'
import { openDb } from './db.ts'
import { fetchText } from './http.ts'
import { fetchFullText } from './fullText.ts'
import { getPosts, parseStatusUrl, postToItem, RouteState, type Getter } from './x.ts'
import { NOT_TRANSCRIBED } from './youtube.ts'
import { canonicalUrl, permalink, sha1, writeDurable } from './util.ts'
import { errorCode } from './codes.ts'
import { validateInboxLink, isPublicHttpUrl, type InboxLink, type InboxState } from '../../shared/settings.ts'
import type { Item, Source, SourceResult } from './types.ts'

export { INBOX_SOURCE }
export const MAX_INBOX_PER_RUN = 30
export const inboxFile = () => join(DATA_DIR, 'inbox', 'links.jsonl')
export const stateFile = () => join(DATA_DIR, 'inbox', 'state.json')

/** Every line of links.jsonl: the valid links in order (each URL once), and the lines that are not. */
export function readInbox(file = inboxFile()): { links: InboxLink[]; bad: { url?: string; problem: string }[] } {
  const links: InboxLink[] = []
  const bad: { url?: string; problem: string }[] = []
  if (!existsSync(file)) return { links, bad }
  let raw = ''
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return { links, bad: [{ problem: 'unreadable' }] }
  }
  const seen = new Set<string>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let l: any
    try {
      l = JSON.parse(line)
    } catch {
      bad.push({ problem: 'not-json' })
      continue
    }
    const p = validateInboxLink(l)
    if (p.length) {
      bad.push({ url: typeof l?.url === 'string' ? l.url.slice(0, 2000) : undefined, problem: 'bad-link' })
      continue
    }
    if (seen.has(l.url)) continue
    seen.add(l.url)
    links.push({ url: l.url, addedAt: l.addedAt, ...(typeof l.note === 'string' ? { note: l.note } : {}) })
  }
  return { links, bad }
}

export type LinkKind = 'x' | 'youtube' | 'article'
export function linkKind(url: string): LinkKind {
  if (parseStatusUrl(url)) return 'x'
  if (youtubeVideoId(url)) return 'youtube'
  return 'article'
}

/** The video id of a YouTube video link (watch, youtu.be, shorts, live), or null. */
export function youtubeVideoId(url: string): string | null {
  try {
    const u = new URL(url)
    const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
    let id: string | null = null
    if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0]
    else if (h === 'youtube.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/)?.[1] ?? null)
    return id && /^[\w-]{6,20}$/.test(id) ? id : null
  } catch {
    return null
  }
}

const sentMeta = { sentByYou: true, note: 'sent by you' }
const itemId = (url: string) => `inbox:${sha1(url).slice(0, 12)}`

export interface InboxDeps {
  postGet?: Getter
  get?: (url: string) => Promise<{ status: number; body: string; error?: string }>
  article?: typeof fetchFullText
}

/** One link to an item, or a fixed failure code. Never throws. */
export async function readLink(l: InboxLink, now: Date, deps: InboxDeps = {}): Promise<{ item: Item } | { error: string }> {
  if (!isPublicHttpUrl(l.url)) return { error: 'bad-url' }
  const url = permalink(l.url)
  if (!url) return { error: 'bad-url' }
  const kind = linkKind(l.url)
  try {
    if (kind === 'x') {
      const p = parseStatusUrl(l.url)!
      const r = await getPosts([p], now, { get: deps.postGet, state: new RouteState(), cap: 1, concurrency: 1, pauseMs: 0 })
      if (!r.posts.length) return { error: r.failed[0]?.error ?? 'x-unreadable' }
      const it = postToItem(r.posts[0], INBOX_SOURCE, sentMeta)
      return { item: { ...it, id: itemId(l.url) } }
    }
    if (kind === 'youtube') {
      const vid = youtubeVideoId(l.url)!
      const watch = `https://www.youtube.com/watch?v=${vid}`
      const get = deps.get ?? ((u: string) => fetchText(u, { accept: 'application/json', timeoutMs: 20000, maxBytes: 200_000 }))
      const r = await get(`https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`)
      if (r.status !== 200) return { error: errorCode(r.status ? `HTTP ${r.status}` : (r.error ?? 'network')) }
      let j: any
      try {
        j = JSON.parse(r.body)
      } catch {
        return { error: 'not-json' }
      }
      const title = typeof j?.title === 'string' ? j.title.trim().slice(0, 300) : ''
      if (!title) return { error: 'no-title' }
      const channel = typeof j?.author_name === 'string' ? j.author_name.trim().slice(0, 100) : 'YouTube'
      return {
        item: {
          id: itemId(l.url),
          sourceId: INBOX_SOURCE.id,
          title,
          url: watch,
          canonicalUrl: canonicalUrl(watch),
          published: null,
          summaryText: title,
          contentText: title,
          inlineIsPrimary: true,
          links: [],
          guid: vid,
          contentHash: sha1(title).slice(0, 12),
          meta: { kind: 'video', name: channel, evidence: 'listing', ...sentMeta, note: `${NOT_TRANSCRIBED}; sent by you` },
        },
      }
    }
    // an article, read like any feed entry's page
    const ft = await (deps.article ?? fetchFullText)({ id: itemId(l.url), sourceId: INBOX_SOURCE.id, title: '', url, canonicalUrl: canonicalUrl(url), published: null, links: [] }, INBOX_SOURCE)
    if (!ft.ok || !ft.text) return { error: errorCode(ft.reason ?? 'no-text') }
    let host = ''
    try {
      host = new URL(url).hostname.replace(/^www\./, '')
    } catch {}
    const title = (ft.pageTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || host
    return {
      item: {
        id: itemId(l.url),
        sourceId: INBOX_SOURCE.id,
        title,
        url,
        canonicalUrl: canonicalUrl(url),
        published: ft.pageDate ?? null,
        datePrecision: ft.pageDate ? 'time' : null,
        summaryText: ft.text.slice(0, 500),
        contentText: ft.text,
        inlineIsPrimary: true,
        links: (ft.links ?? []).slice(0, 60),
        contentHash: sha1(ft.text).slice(0, 12),
        meta: { kind: 'blog', name: host, evidence: ft.evidence ?? 'partial', ...sentMeta },
      },
    }
  } catch (e: any) {
    return { error: errorCode(String(e?.code ?? e?.message ?? 'error')) }
  }
}

/** The inbox as a source: each new link read once. Items are in the window from when they were read. */
export async function fetchInbox(source: Source, ctx: { window: { from: Date; to: Date }; now: Date }, deps: InboxDeps & { file?: string } = {}): Promise<SourceResult> {
  const t0 = performance.now()
  const db = openDb()
  const { links, bad } = readInbox(deps.file)
  const done = new Set((db.prepare('SELECT url FROM inbox').all() as any[]).map((r) => r.url as string))
  const fresh = links.filter((l) => !done.has(l.url)).slice(0, MAX_INBOX_PER_RUN)
  const items: Item[] = []
  const failed: Record<string, number> = {}
  const put = db.prepare('INSERT OR REPLACE INTO inbox (url, added_at, status, item_id, error, edition, processed_at) VALUES (?, ?, ?, ?, ?, NULL, ?)')
  for (const l of fresh) {
    const r = await readLink(l, ctx.now, deps)
    if ('item' in r) {
      items.push(r.item)
      put.run(l.url, l.addedAt, 'pending', r.item.id, null, ctx.now.toISOString())
    } else {
      failed[r.error] = (failed[r.error] ?? 0) + 1
      put.run(l.url, l.addedAt, 'failed', null, r.error, ctx.now.toISOString())
    }
  }
  for (const b of bad) if (b.url && !done.has(b.url)) put.run(b.url, ctx.now.toISOString(), 'failed', null, b.problem, ctx.now.toISOString())
  return {
    id: source.id,
    type: source.type,
    method: source.method,
    ok: true,
    itemCount: items.length,
    keptCount: items.length,
    newestDate: null,
    ms: Math.round(performance.now() - t0),
    extra: { emptyOk: true, links: links.length, new: fresh.length, read: items.length, failed, badLines: bad.length },
    items,
  }
}

/** After publication: every pending link whose item reached this edition is "read" in it. */
export function markRead(itemIdsInEdition: Set<string>, date: string) {
  const db = openDb()
  const rows = db.prepare("SELECT url, item_id FROM inbox WHERE status = 'pending'").all() as any[]
  const upd = db.prepare("UPDATE inbox SET status = 'read', edition = ? WHERE url = ?")
  for (const r of rows) if (r.item_id && itemIdsInEdition.has(r.item_id)) upd.run(date, r.url)
}

/** data/inbox/state.json from the database and the file: every link the reader sent, with its state. */
export function inboxState(file = inboxFile()): InboxState {
  const db = openDb()
  const rows = new Map((db.prepare('SELECT url, status, error, edition FROM inbox').all() as any[]).map((r) => [r.url as string, r]))
  const { links, bad } = readInbox(file)
  const state: InboxState = { links: {} }
  for (const l of links) {
    const r = rows.get(l.url)
    if (!r || r.status === 'pending') state.links[l.url] = { status: 'waiting' }
    else if (r.status === 'read') state.links[l.url] = { status: 'read', ...(r.edition ? { edition: r.edition } : {}) }
    else state.links[l.url] = { status: 'failed', error: r.error ?? 'failed' }
  }
  for (const b of bad) if (b.url && !state.links[b.url]) state.links[b.url] = { status: 'failed', error: b.problem }
  return state
}

export function writeInboxState() {
  writeDurable(stateFile(), JSON.stringify(inboxState(), null, 1) + '\n')
}
