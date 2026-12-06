import { parseHTML } from 'linkedom'
import { Readability } from '@mozilla/readability'
import type { FullText, Item, Source } from './types.ts'
import { ARTICLE_MAX_BYTES, blockedReason, fetchText } from './http.ts'
import { decodeEntities, extractLinks, permalink, stripHtml, toIso, isEntryAnchor } from './util.ts'
import { mediaOf } from './media.ts'

// Lifted from spikes/feeds/src/fullText.ts. Changes: the text itself is returned (the spike kept
// only its length), and paragraph breaks survive so the writer sees structure.
const MIN_OK = 200 // chars of extracted text to count as "we have the article"
const PAYWALL = /(this post is for paid subscribers|subscribe to (continue|keep) reading|become a paid subscriber to)/i

// "Never summarise what you haven't fetched": get the primary text for an item.
export async function fetchFullText(item: Item, source: Source): Promise<FullText> {
  const t0 = performance.now()
  const snippetLen = (item.summaryText ?? '').length
  const base = { itemId: item.id, url: item.url, snippetLen }
  let meta: ReturnType<typeof pageMeta> = {}
  const done = (r: Omit<FullText, 'itemId' | 'url' | 'snippetLen' | 'ms'> & { text?: string }): FullText => {
    const { text, ...rest } = r
    return { ...base, ...rest, ...meta, ms: Math.round(performance.now() - t0), head: text?.slice(0, 160), text }
  }

  // 0. A post on X or a video is never read as an article: its own reader reads it (src/media.ts)
  if (!item.inlineIsPrimary && mediaOf(item.url)) return done({ ok: false, method: 'none', reason: 'media-url', mediaUrl: item.url, textLen: 0 })
  // 1. The source itself carries the primary text (changelog entry, release body). No second fetch.
  if (item.inlineIsPrimary) {
    const text = item.contentText ?? ''
    // a post read through the embed endpoint is cut (partial); a video is its listing only
    const method = source.method === 'github-api' ? 'github-api-body' : item.meta?.kind === 'video' ? 'video-listing' : item.meta?.by ? `x-post (${item.meta.route ?? 'unknown'})` : 'source-body'
    return done({ ok: text.length > 0, method, evidence: item.meta?.evidence ?? 'full', textLen: text.length, text, reason: text.length ? undefined : 'empty body' })
  }
  // 2. A configured entry source (its feed entries are fragments of one changelog page) whose
  //    item links to a fragment of that same page: the feed entry is the entry's primary text.
  //    Same page means same origin, path and identity query: ?id=1 and ?id=2 are two pages.
  //    Its full content counts as full; a summary only as listing.
  let u: URL, listing: URL
  try {
    u = new URL(item.url)
    listing = new URL(source.htmlUrl ?? source.url)
  } catch {
    return done({ ok: false, method: 'none', reason: 'bad url', textLen: 0 })
  }
  const samePage = !!source.entryPage && pageIdentity(u) === pageIdentity(listing)
  if (u.hash && samePage) {
    if ((item.contentText ?? '').length >= 40) return done({ ok: true, method: 'feed-content (fragment link)', evidence: 'full', textLen: item.contentText!.length, text: item.contentText })
    const sum = item.summaryText ?? ''
    return done({ ok: sum.length >= 40, method: 'feed-summary (fragment link)', evidence: 'listing', textLen: sum.length, text: sum, reason: sum.length >= 40 ? undefined : 'no entry text' })
  }

  // 3. Fetch the page and extract. No credentials, public addresses only (net.ts).
  const r = await fetchText(item.url, { timeoutMs: 30000, maxBytes: ARTICLE_MAX_BYTES, stopAt: (h) => !!mediaOf(h.toString()) })
  // a link that redirected to a post or a video: not an article either
  if (r.finalUrl && mediaOf(r.finalUrl)) return done({ ok: false, method: 'none', status: r.status, reason: 'media-url', mediaUrl: r.finalUrl, textLen: 0 })
  const blocked = blockedReason(r.status, r.body, r.error)
  if (blocked) return done({ ok: false, method: 'readability', status: r.status, reason: blocked, textLen: 0 })
  const ct = r.contentType ?? ''
  // a link to one entry of a page (#dec-3) is that entry and nothing else: when the entry cannot be
  // found, or is too short, the link has no text (never the whole page, which holds other days)
  const entry = u.hash && isEntryAnchor(u.hash) ? decodeURIComponent(u.hash.slice(1)) : null
  const noEntry = (why: string, extra: object = {}) => done({ ok: false, method: 'anchor-section', status: r.status, reason: why, textLen: 0, ...extra })
  if (/markdown|text\/plain/.test(ct)) {
    if (entry) {
      const sec = markdownSection(r.body, entry)
      if (!sec) return noEntry('no entry text: the entry is not on the page')
      if (sec.length < 40) return noEntry('no entry text: the entry is too short')
      return done({ ok: true, method: 'markdown-section', evidence: 'full', status: r.status, textLen: sec.length, text: sec, links: extractMdLinks(sec) })
    }
    return done({ ok: r.body.length >= MIN_OK, method: 'markdown', evidence: 'full', status: r.status, textLen: r.body.length, text: r.body })
  }
  meta = pageMeta(r.body)
  let text = ''
  let links: string[] = []
  try {
    const { document } = parseHTML(r.body)
    // a link to one entry of a page (#dec-3): that entry, not the whole page
    if (entry) {
      const section = anchorSection(document, entry)
      if (!section) return noEntry('no entry text: the entry is not on the page')
      if (section.text.length < 40) return noEntry('no entry text: the entry is too short')
      return done({ ok: true, method: 'anchor-section', evidence: 'full', status: r.status, textLen: section.text.length, text: section.text, links: extractLinks(section.html, r.finalUrl).slice(0, 60) })
    }
    const art = new Readability(document as any, { charThreshold: 200 }).parse()
    text = (art?.textContent ?? '').replace(/[ \t\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    links = extractLinks(art?.content ?? '', r.finalUrl).slice(0, 60)
    // a byline and a site name from the page itself: display data, never a model's instruction
    if (!meta.pageByline && art?.byline) meta.pageByline = cleanName(art.byline)
    if (!meta.pageSite && art?.siteName) meta.pageSite = cleanName(art.siteName)
  } catch (e: any) {
    return done({ ok: false, method: 'readability', status: r.status, reason: 'extract error: ' + String(e?.message ?? e).slice(0, 100), textLen: 0 })
  }
  if (PAYWALL.test(text.slice(-2000)) || PAYWALL.test(r.body.slice(0, 200000)) && text.length < 1500) {
    return done({ ok: false, method: 'readability', status: r.status, reason: 'paywall', textLen: text.length, text })
  }
  if (text.length >= MIN_OK) return done({ ok: true, method: 'readability', evidence: 'full', status: r.status, textLen: text.length, text, links })

  // Short or empty: is it a JS-rendered shell?
  const visible = stripHtml(r.body).length
  const scripts = (r.body.match(/<script/gi) ?? []).length
  const reason = visible < 500 && scripts > 3 ? 'js-only shell' : `extracted only ${text.length} chars`
  // fall back to inline feed content if the feed had it: not the page itself, so at most partial
  const inline = item.contentText ?? ''
  if (inline.length >= MIN_OK) return done({ ok: true, method: 'feed-content (fallback)', evidence: 'partial', status: r.status, reason, textLen: inline.length, text: inline })
  return done({ ok: false, method: 'readability', status: r.status, reason, textLen: text.length, text })
}

/** A page's identity: origin, path without a trailing slash or rss.xml, and its identity query. */
export function pageIdentity(u: URL | string): string {
  const p = new URL(permalink(u.toString()) ?? u.toString())
  p.hash = ''
  p.searchParams.sort()
  const path = p.pathname.replace(/\/rss\.xml$/, '').replace(/\/+$/, '')
  return `${p.origin}${path}${p.search}`
}

/** A short display name: one line, no markup, at most 80 characters; undefined when empty. */
export function cleanName(v: string | null | undefined, max = 80): string | undefined {
  const s = String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/^by\s+/i, '').trim().slice(0, max)
  return s || undefined
}

/** A heading's anchor as GitHub and most changelog renderers make it: "## Dec 3, 2026" is "dec-3-2026". */
export function headingSlug(h: string): string {
  return h.trim().toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
}

/**
 * One entry of a markdown page: the heading whose anchor is `id` (its slug, an explicit {#id}, or an
 * <a id/name> on or just above it) to the next heading of its level or higher; null when none is.
 */
export function markdownSection(md: string, id: string): string | null {
  const lines = md.split(/\r?\n/)
  const want = id.toLowerCase()
  const head = (l: string) => l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/)
  const explicit = (l: string) => {
    const m = l.match(/\{#([^}\s]+)\}/) ?? l.match(/<a\s+[^>]*(?:id|name)=["']([^"']+)["']/i)
    return m ? m[1].toLowerCase() : null
  }
  let at = -1
  let level = 0
  let fence = false
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence
    if (fence) continue
    const h = head(lines[i])
    if (!h) continue
    const prev = i > 0 ? explicit(lines[i - 1]) : null
    if (explicit(lines[i]) === want || headingSlug(h[2].replace(/\{#[^}]*\}/, '')) === want || (prev === want && !head(lines[i - 1]))) {
      at = i
      level = h[1].length
      break
    }
  }
  if (at < 0) return null
  const out = [lines[at]]
  fence = false
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence
    const h = !fence && head(lines[i])
    if (h && h[1].length <= level) break
    // an anchor line that marks the next heading belongs to that heading
    if (!fence && explicit(lines[i]) && i + 1 < lines.length && head(lines[i + 1]) && head(lines[i + 1])![1].length <= level) break
    out.push(lines[i])
  }
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return text || null
}

const extractMdLinks = (md: string) => [...new Set([...md.matchAll(/https?:\/\/[^\s<>()"'\]]+/g)].map((m) => m[0].replace(/[.,;:]+$/, '')))].slice(0, 60)

/** The text of one entry of a page: the element with that id (or the heading it marks) to the next heading of its level. */
export function anchorSection(document: any, id: string): { text: string; html: string } | null {
  let el = document.getElementById?.(id) ?? document.querySelector?.(`[name="${id.replace(/"/g, '')}"]`)
  if (!el) return null
  // an anchor inside a heading marks that heading
  const heading = (n: any) => n && /^H[1-6]$/.test(n.tagName ?? '')
  if (!heading(el) && heading(el.parentElement)) el = el.parentElement
  const parts: string[] = []
  const html: string[] = []
  if (heading(el)) {
    const level = Number(el.tagName[1])
    parts.push(el.textContent ?? '')
    html.push(el.outerHTML ?? '')
    for (let n = el.nextElementSibling; n; n = n.nextElementSibling) {
      if (heading(n) && Number(n.tagName[1]) <= level) break
      parts.push(n.textContent ?? '')
      html.push(n.outerHTML ?? '')
    }
  } else {
    parts.push(el.textContent ?? '')
    html.push(el.outerHTML ?? '')
  }
  const text = parts.join('\n').replace(/[ \t\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return text ? { text, html: html.join('') } : null
}

/** Names joined as a reader says them: "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string | undefined {
  const n = [...new Set(names.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean))]
  if (!n.length) return undefined
  return n.length === 1 ? n[0] : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`
}

/**
 * Every author a page's JSON-LD names (one object, an array of objects or of strings), joined; a
 * joint statement keeps all its signatories, never only the first. Undefined when none is named.
 */
export function ldAuthors(html: string): string | undefined {
  const names: string[] = []
  const take = (a: any) => {
    for (const x of Array.isArray(a) ? a : [a]) {
      if (typeof x === 'string') names.push(decodeEntities(x))
      else if (x && typeof x === 'object' && typeof x.name === 'string') names.push(decodeEntities(x.name))
    }
  }
  const walk = (v: any, depth = 0) => {
    if (!v || typeof v !== 'object' || depth > 6 || names.length) return
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1))
    if (v.author) return take(v.author)
    for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage']) if (v[k]) walk(v[k], depth + 1)
  }
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]))
    } catch {}
    if (names.length) break
  }
  if (!names.length) {
    // JSON-LD that does not parse: the author field read as text
    const one = html.match(/"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/)
    const arr = html.match(/"author"\s*:\s*\[([^\]]*)\]/)
    if (arr) for (const n of arr[1].matchAll(/"name"\s*:\s*"([^"]+)"/g)) names.push(decodeEntities(n[1]))
    else if (one) names.push(decodeEntities(one[1]))
  }
  return joinNames(names)
}

// og:title, site name, byline, publish date and canonical from the page head / JSON-LD.
export function pageMeta(html: string): { pageTitle?: string; pageDate?: string | null; pageCanonical?: string; pageSite?: string; pageByline?: string } {
  const head = html.slice(0, 300_000)
  const attr = (re: RegExp) => {
    const m = head.match(re)
    return m ? decodeEntities(m[1]).trim() : undefined
  }
  const pageTitle =
    attr(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) ??
    attr(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title/i) ??
    attr(/<title[^>]*>([^<]+)/i)
  const rawDate =
    attr(/<meta[^>]+(?:property|name)=["'](?:article:published_time|date|publish-date|parsely-pub-date)["'][^>]+content=["']([^"']+)/i) ??
    attr(/"datePublished"\s*:\s*"([^"]+)"/) ??
    attr(/<time[^>]+datetime=["']([^"']+)/i)
  const pageCanonical = attr(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)/i) ?? attr(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical/i)
  const pageSite = cleanName(attr(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i) ?? attr(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name/i))
  // F4: a paper names its authors in scholarly meta tags (arXiv, OpenReview): the work is theirs
  const cited = [...head.matchAll(/<meta[^>]+name=["']citation_author["'][^>]+content=["']([^"']+)/gi)].map((m) => decodeEntities(m[1]).trim().replace(/^([^,]+),\s*([^,]+)$/, '$2 $1')).filter(Boolean)
  const scholars = cited.length ? (cited.length === 1 ? cited[0] : cited.length === 2 ? `${cited[0]} and ${cited[1]}` : `${cited[0]}, ${cited[1]} and others`) : undefined
  const pageByline = cleanName(
    scholars ??
    attr(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)/i) ??
      attr(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']author["']/i) ??
      ldAuthors(head),
    200,
  )
  return { pageTitle, pageDate: toIso(rawDate), pageCanonical, ...(pageSite ? { pageSite } : {}), ...(pageByline ? { pageByline } : {}) }
}
