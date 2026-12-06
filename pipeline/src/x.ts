// Posts on X, without the X API (spikes/x/REPORT.md). Two ways in:
// - the Latent Space AI News feed: the X post links of every issue in the run's window;
// - links the reader sends (src/inbox.ts).
// One post or thread is fetched by its id through FxTwitter (whole self-thread, full long text,
// quoted post, expanded links), then vxTwitter (one post, full text), then the X embed endpoint
// (long posts cut: marked "partial"). Every request goes through net.ts. A route that answers
// 429 or 5xx is rested with a growing pause and the post falls through to the next route.
// A post that was read is cached by its id (table x_posts); a failure is retried after 12 hours.
// Retention: a post's text is kept until 7 days after the run window it belongs to closes (its
// time plus the window, plus 7 days); then the text goes, from the cache and from the item row, and
// only its id, author, time and permalink stay (prunePostText). X asks that a post deleted on X be
// deleted within 24 hours; nothing here learns of deletions, so the 7 days bound how long it lasts.
// One budget for the whole run, whoever asks (the AI News feed, a feed that links a post, a link the
// reader sent): at most 120 posts fetched, 4 at a time, one backoff state, one lookup per id.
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

/** A post quoted inside a post: someone else's words, with its own author and permalink. */
export interface XQuoted {
  id: string
  handle: string
  name: string
  text: string
  url: string // https://x.com/<handle>/status/<id>
  evidence: 'full' | 'partial'
}

export interface XPost {
  id: string // the post asked for
  headId: string // the first post of the author's self-thread (the id itself when not a thread)
  url: string // https://x.com/<handle>/status/<headId>
  handle: string
  name: string
  createdAt: string // ISO, of the head post
  posts: { id: string; text: string }[] // the self-thread in order; one for a single post
  links: string[] // expanded outbound links, media excluded
  quoted?: XQuoted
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
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): any => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
function quotedOf(id: unknown, handle: unknown, name: unknown, text: unknown, cutShort = false): XQuoted | undefined {
  if (!idOk(id) || !handleOk(handle) || typeof text !== 'string' || !text.trim()) return undefined
  return { id, handle, name: str(name) || handle, text: text.trim(), url: `https://x.com/${handle}/status/${id}`, evidence: cutShort || /…$/.test(text.trim()) ? 'partial' : 'full' }
}
const handleOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(v)

/** FxTwitter `/2/thread/<id>`: the post, its author's self-thread around it, the quoted post. */
export function parseFx(j: any, requestedId: string): XPost | null {
  const s = j?.status
  if (!s || !idOk(s.id) || !handleOk(s.author?.screen_name) || typeof s.text !== 'string') return null
  const handle: string = s.author.screen_name
  const chain: any[] = (arr(j.thread).length ? arr(j.thread) : [s]).filter((t: any) => idOk(t?.id) && t?.author?.screen_name === handle && typeof t.text === 'string')
  if (!chain.some((t) => t.id === s.id)) chain.push(s)
  // the answer must be about the post asked for: that post, or a post of its self-thread
  if (!chain.some((t) => t.id === requestedId)) return null
  chain.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
  const head = chain[0]
  const sf = snowflakeTime(head.id)
  const createdAt = toIso(head.created_at, head.created_timestamp) ?? (sf ? new Date(sf).toISOString() : null) ?? toIso(s.created_at, s.created_timestamp)
  if (!createdAt) return null
  const links = chain.flatMap((t) => arr(obj(t.raw_text).facets).filter((f: any) => f?.type === 'url').map((f: any) => f.replacement))
  const q = obj(s.quote)
  const quoted = quotedOf(q.id, obj(q.author).screen_name, obj(q.author).name, q.text)
  return {
    id: requestedId,
    headId: head.id,
    url: `https://x.com/${handle}/status/${head.id}`,
    handle,
    name: str(s.author.name) || handle,
    createdAt,
    posts: chain.map((t) => ({ id: t.id, text: t.text })),
    links: cleanLinks([...links, ...(quoted ? [quoted.url] : [])]),
    ...(quoted ? { quoted } : {}),
    evidence: 'full',
    route: 'fxtwitter',
  }
}

/** vxTwitter `/<user>/status/<id>`: one post with its full text; no thread. */
export function parseVx(j: any, requestedId: string): XPost | null {
  if (!j || !idOk(j.tweetID) || j.tweetID !== requestedId || !handleOk(j.user_screen_name) || typeof j.text !== 'string') return null
  const createdAt = toIso(j.date, j.date_epoch)
  if (!createdAt) return null
  const qp = parseStatusUrl(str(j.qrtURL))
  const qr = obj(j.qrt)
  const quoted = quotedOf(qr.tweetID, qr.user_screen_name, qr.user_name, qr.text)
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
  if (!j || j.__typename === 'TweetTombstone' || !idOk(j.id_str) || j.id_str !== requestedId || !handleOk(j.user?.screen_name) || typeof j.text !== 'string') return null
  const createdAt = toIso(j.created_at)
  if (!createdAt) return null
  let text: string = j.text
  // t.co links become the links they stand for; media links go
  const ent = obj(j.entities)
  for (const u of arr(ent.urls)) if (typeof u?.url === 'string' && typeof u?.expanded_url === 'string') text = text.split(u.url).join(u.expanded_url)
  for (const m of arr(ent.media)) if (typeof m?.url === 'string') text = text.split(m.url).join('')
  text = text.replace(/\s*https:\/\/t\.co\/\w+\s*$/, '').trim()
  const cut = !!j.note_tweet || /…$/.test(text)
  const q = obj(j.quoted_tweet)
  // the embed endpoint cuts a long quoted post as it cuts the post
  const quoted = quotedOf(q.id_str, obj(q.user).screen_name, obj(q.user).name, q.text, !!q.note_tweet)
  return {
    id: requestedId,
    headId: j.id_str,
    url: `https://x.com/${j.user.screen_name}/status/${j.id_str}`,
    handle: j.user.screen_name,
    name: str(j.user.name) || j.user.screen_name,
    createdAt,
    posts: [{ id: j.id_str, text }],
    links: cleanLinks([...arr(ent.urls).map((u: any) => u?.expanded_url), ...(quoted ? [quoted.url] : [])]),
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

/** An answer that is about some other post than the one asked for. */
function answersAnother(j: any, id: string): boolean {
  try {
    const other = [j?.status?.id, j?.tweetID, j?.id_str].find(idOk)
    return !!other && other !== id
  } catch {
    return false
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
    let post: XPost | null = null
    try {
      post = PARSE[route](j, id)
    } catch {
      post = null
    }
    if (!post) {
      state.stats[route].failed++
      last = answersAnother(j, id) ? 'wrong-post' : 'no-post'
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
      const post = JSON.parse(row.json)
      // a pruned post kept only its facts: if it is ever asked for again, it is read again. A
      // cached answer is about the post asked for, or it is not used (read again)
      if (post?.pruned || !Array.isArray(post?.posts)) return null
      // the post asked for must be one of the posts actually held (as a fresh parse requires): an
      // envelope that says id A but holds only post B is not A
      if (!post.posts.some((x: any) => x?.id === id)) return null
      return { post: post as XPost }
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

export const KEEP_TEXT_DAYS = 7

/**
 * Retention: the text of a post goes 7 days after the window it belongs to closes (its time plus
 * the window). The cache keeps its id, author, time and permalink; its item row keeps the same
 * and a neutral title; its extracted text record goes. Returns how many posts lost their text.
 */
export function prunePostText(now: Date, windowHours: number): number {
  const db = openDb()
  // a sent post no published edition has placed yet keeps its text until one does
  const keep = new Set((db.prepare("SELECT item_id FROM inbox_keys WHERE status = 'pending' AND item_id IS NOT NULL").all() as any[]).map((r) => r.item_id as string))
  const keepPosts = new Set<string>()
  for (const id of keep) {
    const m = (db.prepare('SELECT url FROM items WHERE id = ?').get(id) as any)?.url
    const p = m ? parseStatusUrl(m) : null
    if (p) keepPosts.add(p.id)
  }
  const cutoff = now.getTime() - (windowHours * 3600e3 + KEEP_TEXT_DAYS * 86400e3)
  let n = 0
  const upd = db.prepare('UPDATE x_posts SET json = ? WHERE id = ?')
  for (const r of db.prepare('SELECT id, json FROM x_posts WHERE ok = 1').all() as any[]) {
    let p: any
    try {
      p = JSON.parse(r.json)
    } catch {
      continue
    }
    if (!p || p.pruned) continue
    if (keepPosts.has(r.id) || (Array.isArray(p.posts) && p.posts.some((x: any) => keepPosts.has(x?.id)))) continue
    const t = Date.parse(p.createdAt ?? '') || snowflakeTime(r.id) || 0
    if (t >= cutoff) continue
    upd.run(JSON.stringify({ id: p.id ?? r.id, headId: p.headId, handle: p.handle, url: p.url, createdAt: p.createdAt, pruned: true }), r.id)
    n++
  }
  // item rows of posts made before the cutoff: the text goes, the facts stay
  const iso = new Date(cutoff).toISOString()
  const rows = db.prepare("SELECT id, meta FROM items WHERE meta LIKE '%\"kind\":\"post\"%' OR meta LIKE '%\"kind\":\"thread\"%'").all() as any[]
  const pub = db.prepare('SELECT published FROM items WHERE id = ?')
  const clear = db.prepare('UPDATE items SET title = ?, summary_text = NULL, content_text = NULL, meta = ? WHERE id = ?')
  const dropText = db.prepare('DELETE FROM texts WHERE item_id = ?')
  for (const r of rows) {
    if (keep.has(r.id)) continue
    const published = (pub.get(r.id) as any)?.published
    if (!published || published >= iso) continue
    let m: any = {}
    try {
      m = JSON.parse(r.meta)
    } catch {}
    if (m.pruned) continue
    const { quoted, name, ...facts } = m
    clear.run(`Post by ${facts.by ?? 'an account on X'}`, JSON.stringify({ ...facts, ...(quoted ? { quoted: { by: quoted.by, url: quoted.url } } : {}), pruned: true }), r.id)
    try {
      dropText.run(r.id)
    } catch {}
    n++
  }
  return n
}

/** A counting semaphore: at most `n` holders at once. */
class Gate {
  private free: number
  private waiting: (() => void)[] = []
  constructor(n: number) {
    this.free = n
  }
  async run<T>(f: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--
    else await new Promise<void>((r) => this.waiting.push(r))
    try {
      return await f()
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.free++
    }
  }
}

/**
 * One run's X budget, shared by every caller: the fetch cap, the concurrency, the routes' backoff
 * and one lookup per id in flight.
 */
export class XSession {
  state: RouteState
  remaining: number
  gate: Gate
  inflight = new Map<string, Promise<{ post: XPost } | { error: string }>>()
  fetched = 0
  constructor(o: { cap?: number; concurrency?: number; state?: RouteState } = {}) {
    this.state = o.state ?? new RouteState()
    this.remaining = o.cap ?? MAX_POSTS_PER_RUN
    this.gate = new Gate(o.concurrency ?? POST_CONCURRENCY)
  }
}
let current: XSession | null = null
/** A new budget: the fetch stage begins one per run. */
export function beginXSession(o: ConstructorParameters<typeof XSession>[0] = {}): XSession {
  return (current = new XSession(o))
}
export const xSession = () => current ?? (current = new XSession())

export interface PostsResult {
  posts: XPost[]
  failed: { id: string; error: string }[]
  cached: number
  fetched: number // network fetches this call made (each counts against the run's cap)
  deferred: number // over the run's cap: left for the next run
  deferredIds: string[]
  routes: RouteState['stats']
}

/**
 * The posts for a list of ids: from the cache, else fetched within the run's budget (the session:
 * shared cap, concurrency, backoff, one lookup per id). Order follows the ids.
 */
export async function getPosts(ids: { id: string; handle: string | null }[], now: Date, opts: { get?: Getter; state?: RouteState; cap?: number; concurrency?: number; pauseMs?: number; session?: XSession } = {}): Promise<PostsResult> {
  const get = opts.get ?? netGetter
  // a caller that brings its own limits (tests) gets its own session
  const session = opts.session ?? (opts.cap !== undefined || opts.state || opts.concurrency !== undefined ? new XSession({ cap: opts.cap, state: opts.state, concurrency: opts.concurrency }) : xSession())
  const pause = opts.pauseMs ?? 250
  const out: (XPost | null)[] = ids.map(() => null)
  const failed: { id: string; error: string }[] = []
  const deferredIds: string[] = []
  let cached = 0
  let fetched = 0
  await Promise.all(
    ids.map(async (x, i) => {
      const c = cachedPost(x.id, now)
      if (c && 'post' in c) {
        out[i] = c.post
        cached++
        return
      }
      if (c && c.fresh) return void failed.push({ id: x.id, error: c.error })
      let p = session.inflight.get(x.id)
      if (!p) {
        if (session.remaining <= 0) return void deferredIds.push(x.id)
        session.remaining--
        p = session.gate.run(async () => {
          const r = await fetchPost(x.id, x.handle, get, session.state)
          session.fetched++
          storePost(x.id, r, now)
          if (pause) await sleep(pause)
          return r
        })
        session.inflight.set(x.id, p)
        fetched++
      }
      const r = await p
      session.inflight.delete(x.id)
      if ('post' in r) out[i] = r.post
      else failed.push({ id: x.id, error: r.error })
    }),
  )
  // one item per thread: two ids of one self-thread give one post
  const byHead = new Map<string, XPost>()
  for (const p of out) if (p && !byHead.has(p.headId)) byHead.set(p.headId, p)
  return { posts: [...byHead.values()], failed, cached, fetched, deferred: deferredIds.length, deferredIds, routes: session.state.stats }
}

// ---------- posts as items ----------

/** A post's opening words, cut at a word boundary: its title. */
export function openingWords(text: string, max = 80): string {
  const s = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s.replace(/[\s,;:]+$/, '') || '(no text)'
  return s.slice(0, max + 1).replace(/\s+\S*$/, '').replace(/[\s,;:.\-–—(]+$/, '') || s.slice(0, max)
}

/**
 * A post's title as plain text: styled letters (mathematical bold, italic, script ...) folded to
 * plain ones by NFKC, a leading thread counter ("1/", "1/7") gone, emoji kept. Never empty.
 */
export function postTitle(text: string, max = 80): string {
  const plain = String(text ?? '')
    .normalize('NFKC')
    .replace(/^\s*\d{1,2}\s*\/\s*(?:\d{1,2})?(?=\s|$)\s*/, '')
  const t = openingWords(plain, max)
  return t === '(no text)' ? 'Post on X' : t
}

/** The text the writer and the judge read for a post: its author's own words, the self-thread in order. */
export function postText(p: XPost): string {
  return p.posts.map((x) => x.text.trim()).filter(Boolean).join('\n\n')
}

export function postToItem(p: XPost, source: Source, extra: Partial<ItemMeta> = {}): Item {
  const text = postText(p)
  const kind = p.posts.length > 1 ? 'thread' : 'post'
  // the quoted post: someone else's words, kept apart with its own author and permalink
  const q = p.quoted
  const meta: ItemMeta = { kind, by: `@${p.handle}`, name: p.name, evidence: p.evidence, route: p.route, ...(q ? { quoted: { by: `@${q.handle}`, name: q.name, url: q.url, text: q.text, evidence: q.evidence } } : {}), ...extra }
  return {
    id: `${source.id}:x${p.headId}`,
    sourceId: source.id,
    title: postTitle(p.posts[0]?.text ?? ''),
    url: p.url,
    canonicalUrl: canonicalUrl(p.url),
    published: p.createdAt,
    datePrecision: 'time',
    summaryText: stripHtml(p.posts[0]?.text ?? '').slice(0, 500),
    contentText: text,
    inlineIsPrimary: true,
    links: [...new Set([...p.links, ...(q ? [q.url] : [])])],
    guid: p.headId,
    contentHash: sha1(JSON.stringify([text, q?.text ?? null])).slice(0, 12),
    meta,
  }
}

// ---------- the source ----------

/**
 * The AI News feed as a source of posts: the X links of every issue in the window whose post was
 * made in the window (an X id carries its time), read through the routes above. Never throws.
 */
export async function fetchXLinks(source: Source, ctx: { window: { from: Date; to: Date }; now: Date }, deps: { feed?: (url: string) => Promise<{ status: number; body: string; error?: string }>; get?: Getter; cap?: number; pauseMs?: number; session?: XSession } = {}): Promise<SourceResult> {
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
  const got = await getPosts(wanted, ctx.now, { get: deps.get, cap: deps.cap, pauseMs: deps.pauseMs, session: deps.session })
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
