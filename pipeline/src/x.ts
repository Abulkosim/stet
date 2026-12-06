// Posts on X, without the X API (spikes/x/REPORT.md). Two ways in:
// - the Latent Space AI News feed: the X post links of every issue in the run's window;
// - links the reader sends (src/inbox.ts).
// One post or thread is fetched by its id through FxTwitter (whole self-thread, full long text,
// quoted post, expanded links), then vxTwitter (one post, full text), then the X embed endpoint
// (long posts cut: marked "partial"). Every request goes through net.ts. A route that answers
// 429 or 5xx is rested with a growing pause and the post falls through to the next route.
// A post that was read is cached by its id forever (table x_posts); a failure is retried after
// 12 hours. At most 120 posts are fetched in a run, 4 at a time.
//
// Post text is the most hostile input the pipeline sees: it is stored and shown to a model only
// as untrusted content, like any page.
import { parseFeed } from 'feedsmith'
import { openDb } from './db.ts'
import { safeGet, NetError } from './net.ts'
import { UA, fetchText, blockedReason, SOURCE_MAX_BYTES } from './http.ts'
import { canonicalUrl, sha1, sleep, stripHtml } from './util.ts'
import type { Item, ItemMeta, Source, SourceResult } from './types.ts'

export const MAX_POSTS_PER_RUN = 120
export const POST_CONCURRENCY = 4
const POST_MAX_BYTES = 3_000_000
const FAIL_RETRY_MS = 12 * 3600e3

export type XRoute = 'fxtwitter' | 'vxtwitter' | 'embed'

export interface XPost {
  id: string // the post asked for
  headId: string // the first post of the author's self-thread (the id itself when not a thread)
  url: string // https://x.com/<handle>/status/<headId>
  handle: string
  name: string
  createdAt: string // ISO, of the head post
  posts: { id: string; text: string }[] // the self-thread in order; one for a single post
  links: string[] // expanded outbound links, media excluded
  quoted?: { handle: string; text: string; url: string }
  evidence: 'full' | 'partial'
  route: XRoute
}

// ---------- ids and links ----------

const STATUS = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:([A-Za-z0-9_]{1,15})|i(?:\/web)?)\/status(?:es)?\/(\d{5,25})/i

/** The post id and handle in an x.com or twitter.com status URL, or null. */
export function parseStatusUrl(u: string): { id: string; handle: string | null } | null {
  const m = STATUS.exec(String(u ?? '').trim())
  if (!m) return null
  return { id: m[2], handle: m[1] && m[1].toLowerCase() !== 'i' ? m[1] : null }
}

/** When a post was made, from its id (X ids carry their own time). */
export function snowflakeTime(id: string): number | null {
  try {
    const n = BigInt(id)
    if (n < 1n << 22n) return null
    return Number(n >> 22n) + 1288834974657
  } catch {
    return null
  }
}

/** The post links of each AI News issue published in the window, newest issue first, each id once. */
export function postIdsFromAiNews(xml: string, window: { from: Date; to: Date }): { ids: { id: string; handle: string | null }[]; issues: number } {
  const parsed: any = parseFeed(xml)
  const items: any[] = parsed.feed?.items ?? parsed.feed?.entries ?? []
  const issues = items
    .map((it) => ({ t: Date.parse(it.pubDate ?? it.published ?? it.updated ?? ''), html: String(it.content?.encoded ?? it.content ?? it.description ?? '') }))
    .filter((x) => !Number.isNaN(x.t) && x.t >= window.from.getTime() && x.t <= window.to.getTime())
    .sort((a, b) => b.t - a.t)
  const seen = new Set<string>()
  const ids: { id: string; handle: string | null }[] = []
  for (const is of issues) {
    for (const m of is.html.matchAll(/https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[A-Za-z0-9_/]+?\/status(?:es)?\/\d+/gi)) {
      const p = parseStatusUrl(m[0])
      if (!p || seen.has(p.id)) continue
      seen.add(p.id)
      ids.push(p)
    }
  }
  return { ids, issues: issues.length }
}

// ---------- the three routes ----------

const isMediaLink = (u: string) => /^https?:\/\/(?:x|twitter)\.com\/[^/]+\/status\/\d+\/(?:photo|video)\/\d+/i.test(u) || /^https?:\/\/pic\.(?:x|twitter)\.com\//i.test(u)
const cleanLinks = (ls: unknown[]) => [...new Set(ls.filter((l): l is string => typeof l === 'string' && /^https?:\/\//.test(l) && !isMediaLink(l)))].slice(0, 60)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const toIso = (s: unknown, epoch?: unknown): string | null => {
  if (typeof epoch === 'number' && epoch > 1e9) return new Date(epoch * 1000).toISOString()
  const t = Date.parse(str(s))
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}
const idOk = (v: unknown): v is string => typeof v === 'string' && /^\d{5,25}$/.test(v)
const handleOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(v)

/** FxTwitter `/2/thread/<id>`: the post, its author's self-thread around it, the quoted post. */
export function parseFx(j: any, requestedId: string): XPost | null {
  const s = j?.status
  if (!s || !idOk(s.id) || !handleOk(s.author?.screen_name) || typeof s.text !== 'string') return null
  const handle: string = s.author.screen_name
  const chain: any[] = (Array.isArray(j.thread) && j.thread.length ? j.thread : [s]).filter((t: any) => idOk(t?.id) && t?.author?.screen_name === handle && typeof t.text === 'string')
  if (!chain.some((t) => t.id === s.id)) chain.push(s)
  chain.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
  const head = chain[0]
  const sf = snowflakeTime(head.id)
  const createdAt = toIso(head.created_at, head.created_timestamp) ?? (sf ? new Date(sf).toISOString() : null) ?? toIso(s.created_at, s.created_timestamp)
  if (!createdAt) return null
  const links = chain.flatMap((t) => (t.raw_text?.facets ?? []).filter((f: any) => f?.type === 'url').map((f: any) => f.replacement))
  const q = s.quote
  const quoted = q && handleOk(q.author?.screen_name) && typeof q.text === 'string' && idOk(q.id) ? { handle: q.author.screen_name, text: q.text, url: `https://x.com/${q.author.screen_name}/status/${q.id}` } : undefined
  return {
    id: requestedId,
    headId: head.id,
    url: `https://x.com/${handle}/status/${head.id}`,
    handle,
    name: str(s.author.name) || handle,
    createdAt,
    posts: chain.map((t) => ({ id: t.id, text: t.text })),
    links: cleanLinks(links),
    ...(quoted ? { quoted } : {}),
    evidence: 'full',
    route: 'fxtwitter',
  }
}

/** vxTwitter `/<user>/status/<id>`: one post with its full text; no thread. */
export function parseVx(j: any, requestedId: string): XPost | null {
  if (!j || !idOk(j.tweetID) || !handleOk(j.user_screen_name) || typeof j.text !== 'string') return null
  const createdAt = toIso(j.date, j.date_epoch)
  if (!createdAt) return null
  const qp = parseStatusUrl(str(j.qrtURL))
  const quoted = j.qrt && typeof j.qrt.text === 'string' && handleOk(j.qrt.user_screen_name) && idOk(j.qrt.tweetID) ? { handle: j.qrt.user_screen_name, text: j.qrt.text, url: `https://x.com/${j.qrt.user_screen_name}/status/${j.qrt.tweetID}` } : undefined
  const links = [...String(j.text).matchAll(/https?:\/\/[^\s<>"')\]]+/g)].map((m) => m[0]).filter((u) => !qp || parseStatusUrl(u)?.id !== qp.id)
  return {
    id: requestedId,
    headId: j.tweetID,
    url: `https://x.com/${j.user_screen_name}/status/${j.tweetID}`,
    handle: j.user_screen_name,
    name: str(j.user_name) || j.user_screen_name,
    createdAt,
    posts: [{ id: j.tweetID, text: j.text }],
    links: cleanLinks([...links, ...(quoted ? [quoted.url] : [])]),
    ...(quoted ? { quoted } : {}),
    evidence: 'full',
    route: 'vxtwitter',
  }
}

/** The X embed endpoint: a long post comes back cut, so its text is never more than partial. */
export function parseEmbed(j: any, requestedId: string): XPost | null {
  if (!j || j.__typename === 'TweetTombstone' || !idOk(j.id_str) || !handleOk(j.user?.screen_name) || typeof j.text !== 'string') return null
  const createdAt = toIso(j.created_at)
  if (!createdAt) return null
  let text: string = j.text
  // t.co links become the links they stand for; media links go
  for (const u of j.entities?.urls ?? []) if (typeof u?.url === 'string' && typeof u?.expanded_url === 'string') text = text.split(u.url).join(u.expanded_url)
  for (const m of j.entities?.media ?? []) if (typeof m?.url === 'string') text = text.split(m.url).join('')
  text = text.replace(/\s*https:\/\/t\.co\/\w+\s*$/, '').trim()
  const cut = !!j.note_tweet || /…$/.test(text)
  const q = j.quoted_tweet
  const quoted = q && handleOk(q.user?.screen_name) && idOk(q.id_str) && typeof q.text === 'string' ? { handle: q.user.screen_name, text: q.text, url: `https://x.com/${q.user.screen_name}/status/${q.id_str}` } : undefined
  return {
    id: requestedId,
    headId: j.id_str,
    url: `https://x.com/${j.user.screen_name}/status/${j.id_str}`,
    handle: j.user.screen_name,
    name: str(j.user.name) || j.user.screen_name,
    createdAt,
    posts: [{ id: j.id_str, text }],
    links: cleanLinks([...(j.entities?.urls ?? []).map((u: any) => u?.expanded_url), ...(quoted ? [quoted.url] : [])]),
    ...(quoted ? { quoted } : {}),
    evidence: cut ? 'partial' : 'full',
    route: 'embed',
  }
}

// react-tweet's token for the embed endpoint (vercel/react-tweet, api/fetch-tweet.ts)
export const embedToken = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '')

export function routeUrl(route: XRoute, id: string, handle: string | null): string | null {
  if (!idOk(id)) return null
  if (route === 'fxtwitter') return `https://api.fxtwitter.com/2/thread/${id}`
  if (route === 'vxtwitter') return `https://api.vxtwitter.com/${handleOk(handle) ? handle : 'i'}/status/${id}`
  return `https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${embedToken(id)}`
}
const PARSE: Record<XRoute, (j: any, id: string) => XPost | null> = { fxtwitter: parseFx, vxtwitter: parseVx, embed: parseEmbed }
export const ROUTES: XRoute[] = ['fxtwitter', 'vxtwitter', 'embed']

/** What one GET returns to the routes: a status and a body, or a fixed error code. */
export type Getter = (url: string) => Promise<{ status: number; body: string; retryAfter?: number } | { error: string }>

export const netGetter: Getter = async (url) => {
  try {
    const r = await safeGet(url, { headers: { 'user-agent': UA, accept: 'application/json' }, timeoutMs: 20000, maxBytes: POST_MAX_BYTES, maxRedirects: 3 })
    const ra = Number(r.headers['retry-after'])
    return { status: r.status, body: r.body.toString('utf8'), ...(Number.isFinite(ra) && ra > 0 ? { retryAfter: ra } : {}) }
  } catch (e: any) {
    return { error: e instanceof NetError ? e.code : 'network' }
  }
}

/** A route that answered 429 or 5xx rests; each further refusal doubles the pause (at most 10 minutes). */
export class RouteState {
  restUntil: Record<XRoute, number> = { fxtwitter: 0, vxtwitter: 0, embed: 0 }
  pause: Record<XRoute, number> = { fxtwitter: 15000, vxtwitter: 15000, embed: 15000 }
  stats: Record<XRoute, { ok: number; failed: number; rested: number; skipped: number }> = {
    fxtwitter: { ok: 0, failed: 0, rested: 0, skipped: 0 },
    vxtwitter: { ok: 0, failed: 0, rested: 0, skipped: 0 },
    embed: { ok: 0, failed: 0, rested: 0, skipped: 0 },
  }
  now: () => number
  constructor(now: () => number = Date.now) {
    this.now = now
  }
  resting(r: XRoute) {
    return this.now() < this.restUntil[r]
  }
  rest(r: XRoute, retryAfterSec?: number) {
    const ms = Math.min(600000, Math.max(this.pause[r], (retryAfterSec ?? 0) * 1000))
    this.restUntil[r] = this.now() + ms
    this.pause[r] = Math.min(600000, this.pause[r] * 2)
    this.stats[r].rested++
  }
}

/** One post through the routes in order. Never throws; a failure carries the last route's code. */
export async function fetchPost(id: string, handle: string | null, get: Getter, state: RouteState): Promise<{ post: XPost } | { error: string }> {
  let last = 'no-route'
  for (const route of ROUTES) {
    if (state.resting(route)) {
      state.stats[route].skipped++
      last = `${route}-resting`
      continue
    }
    const url = routeUrl(route, id, handle)
    if (!url) return { error: 'bad-id' }
    const r = await get(url)
    if ('error' in r) {
      state.stats[route].failed++
      last = r.error
      continue
    }
    if (r.status === 429 || r.status >= 500) {
      state.stats[route].failed++
      state.rest(route, r.retryAfter)
      last = `http-${r.status}`
      continue
    }
    if (r.status !== 200) {
      state.stats[route].failed++
      last = `http-${r.status}`
      continue
    }
    let j: any
    try {
      j = JSON.parse(r.body)
    } catch {
      state.stats[route].failed++
      last = 'not-json'
      continue
    }
    const post = PARSE[route](j, id)
    if (!post) {
      state.stats[route].failed++
      last = 'no-post'
      continue
    }
    state.stats[route].ok++
    return { post }
  }
  return { error: last }
}

// ---------- the cache ----------

export function cachedPost(id: string, now: Date): { post: XPost } | { error: string; fresh: boolean } | null {
  const row = openDb().prepare('SELECT ok, json, error, fetched_at FROM x_posts WHERE id = ?').get(id) as any
  if (!row) return null
  if (row.ok) {
    try {
      return { post: JSON.parse(row.json) as XPost }
    } catch {
      return null
    }
  }
  return { error: String(row.error ?? 'failed'), fresh: now.getTime() - Date.parse(row.fetched_at) < FAIL_RETRY_MS }
}

export function storePost(id: string, r: { post: XPost } | { error: string }, now: Date) {
  const ok = 'post' in r
  openDb()
    .prepare('INSERT OR REPLACE INTO x_posts (id, ok, json, error, route, fetched_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, ok ? 1 : 0, ok ? JSON.stringify(r.post) : null, ok ? null : r.error, ok ? r.post.route : null, now.toISOString())
}

export interface PostsResult {
  posts: XPost[]
  failed: { id: string; error: string }[]
  cached: number
  fetched: number // network fetches this run (each counts against the cap)
  deferred: number // over the cap: left for the next run
  routes: RouteState['stats']
}

/**
 * The posts for a list of ids: from the cache, else fetched (at most `cap` fetches, `concurrency`
 * at a time, a short pause between one worker's requests). Order follows the ids.
 */
export async function getPosts(ids: { id: string; handle: string | null }[], now: Date, opts: { get?: Getter; state?: RouteState; cap?: number; concurrency?: number; pauseMs?: number } = {}): Promise<PostsResult> {
  const get = opts.get ?? netGetter
  const state = opts.state ?? new RouteState()
  const cap = opts.cap ?? MAX_POSTS_PER_RUN
  const out: (XPost | null)[] = ids.map(() => null)
  const failed: { id: string; error: string }[] = []
  let cached = 0
  let deferred = 0
  const todo: number[] = []
  ids.forEach((x, i) => {
    const c = cachedPost(x.id, now)
    if (c && 'post' in c) {
      out[i] = c.post
      cached++
    } else if (c && c.fresh) failed.push({ id: x.id, error: c.error })
    else todo.push(i)
  })
  const run = todo.slice(0, cap)
  deferred = todo.length - run.length
  let next = 0
  let fetched = 0
  const worker = async () => {
    while (next < run.length) {
      const i = run[next++]
      const r = await fetchPost(ids[i].id, ids[i].handle, get, state)
      fetched++
      storePost(ids[i].id, r, now)
      if ('post' in r) out[i] = r.post
      else failed.push({ id: ids[i].id, error: r.error })
      if (opts.pauseMs ?? 250) await sleep(opts.pauseMs ?? 250)
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? POST_CONCURRENCY, run.length) }, worker))
  // one item per thread: two ids of one self-thread give one post
  const byHead = new Map<string, XPost>()
  for (const p of out) if (p && !byHead.has(p.headId)) byHead.set(p.headId, p)
  return { posts: [...byHead.values()], failed, cached, fetched, deferred, routes: state.stats }
}

// ---------- posts as items ----------

/** A post's opening words, cut at a word boundary: its title. */
export function openingWords(text: string, max = 80): string {
  const s = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s.replace(/[\s,;:]+$/, '') || '(no text)'
  return s.slice(0, max + 1).replace(/\s+\S*$/, '').replace(/[\s,;:.\-–—(]+$/, '') || s.slice(0, max)
}

/** The text the writer and the judge read for a post: the self-thread, then the quoted post. */
export function postText(p: XPost): string {
  const parts = p.posts.map((x) => x.text.trim()).filter(Boolean)
  let t = parts.join('\n\n')
  if (p.quoted) t += `\n\nQuoted post by @${p.quoted.handle}:\n${p.quoted.text.trim()}`
  return t
}

export function postToItem(p: XPost, source: Source, extra: Partial<ItemMeta> = {}): Item {
  const text = postText(p)
  const kind = p.posts.length > 1 ? 'thread' : 'post'
  const meta: ItemMeta = { kind, by: `@${p.handle}`, name: p.name, evidence: p.evidence, route: p.route, ...extra }
  return {
    id: `${source.id}:x${p.headId}`,
    sourceId: source.id,
    title: openingWords(p.posts[0]?.text ?? ''),
    url: p.url,
    canonicalUrl: canonicalUrl(p.url),
    published: p.createdAt,
    datePrecision: 'time',
    summaryText: stripHtml(p.posts[0]?.text ?? '').slice(0, 500),
    contentText: text,
    inlineIsPrimary: true,
    links: p.links,
    guid: p.headId,
    contentHash: sha1(text).slice(0, 12),
    meta,
  }
}

// ---------- the source ----------

/**
 * The AI News feed as a source of posts: the X links of every issue in the window whose post was
 * made in the window (an X id carries its time), read through the routes above. Never throws.
 */
export async function fetchXLinks(source: Source, ctx: { window: { from: Date; to: Date }; now: Date }, deps: { feed?: (url: string) => Promise<{ status: number; body: string; error?: string }>; get?: Getter; cap?: number; pauseMs?: number } = {}): Promise<SourceResult> {
  const t0 = performance.now()
  const base: SourceResult = { id: source.id, type: source.type, method: source.method, ok: false, itemCount: 0, newestDate: null, ms: 0, items: [] }
  const feed = deps.feed ?? (async (url: string) => {
    const r = await fetchText(url, { accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.5', maxBytes: SOURCE_MAX_BYTES })
    return { status: r.status, body: r.body, error: r.error }
  })
  const f = await feed(source.url)
  base.http = { status: f.status, ms: 0, finalUrl: source.url, bytes: f.body.length, attempts: 1, ...(f.error ? { error: f.error } : {}) }
  const blocked = blockedReason(f.status, f.body, f.error)
  if (blocked) return { ...base, error: blocked, ms: Math.round(performance.now() - t0) }
  let found: ReturnType<typeof postIdsFromAiNews>
  try {
    found = postIdsFromAiNews(f.body, ctx.window)
  } catch (e: any) {
    return { ...base, error: 'parse: ' + String(e?.message ?? e).slice(0, 120), ms: Math.round(performance.now() - t0) }
  }
  const from = ctx.window.from.getTime()
  const wanted = found.ids.filter((x) => (snowflakeTime(x.id) ?? 0) >= from)
  const got = await getPosts(wanted, ctx.now, { get: deps.get, cap: deps.cap, pauseMs: deps.pauseMs })
  const items = got.posts.map((p) => postToItem(p, source))
  const dated = items.map((i) => i.published).filter(Boolean) as string[]
  return {
    ...base,
    // a quiet day with no issue is not a failure; a day whose posts all failed is
    ok: wanted.length === 0 || items.length > 0,
    error: wanted.length && !items.length ? `no post could be read (${got.failed[0]?.error ?? 'unknown'})` : undefined,
    itemCount: items.length,
    keptCount: items.length,
    newestDate: dated.sort().at(-1) ?? null,
    ms: Math.round(performance.now() - t0),
    extra: { emptyOk: true, issues: found.issues, links: found.ids.length, inWindow: wanted.length, cached: got.cached, fetched: got.fetched, failed: got.failed.length, failedCodes: countCodes(got.failed.map((x) => x.error)), deferred: got.deferred, routes: got.routes },
    items,
  }
}

export function countCodes(codes: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of codes) out[c] = (out[c] ?? 0) + 1
  return out
}
