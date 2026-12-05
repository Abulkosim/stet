import { parseHTML } from 'linkedom'
import { Readability } from '@mozilla/readability'
import type { FullText, Item, Source } from './types.ts'
import { blockedReason, fetchText } from './http.ts'
import { decodeEntities, extractLinks, stripHtml, toIso } from './util.ts'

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

  // 1. The source itself carries the primary text (changelog entry, release body). No second fetch.
  if (item.inlineIsPrimary) {
    const text = item.contentText ?? ''
    return done({ ok: text.length > 0, method: source.method === 'github-api' ? 'github-api-body' : 'source-body', textLen: text.length, text, reason: text.length ? undefined : 'empty body' })
  }
  // 2. A fragment link back to the same changelog page: the feed entry is the primary text.
  const u = new URL(item.url)
  const listing = new URL(source.htmlUrl ?? source.url)
  if (u.hash && u.pathname.replace(/\/$/, '') === listing.pathname.replace(/\/$/, '').replace(/\/rss\.xml$/, '')) {
    const text = item.contentText ?? item.summaryText ?? ''
    return done({ ok: text.length >= 40, method: 'feed-content (fragment link)', textLen: text.length, text })
  }

  // 3. Fetch the page and extract.
  const r = await fetchText(item.url, { timeoutMs: 30000 })
  const blocked = blockedReason(r.status, r.body)
  if (blocked) return done({ ok: false, method: 'readability', status: r.status, reason: blocked, textLen: 0 })
  const ct = r.contentType ?? ''
  if (/markdown|text\/plain/.test(ct)) {
    return done({ ok: r.body.length >= MIN_OK, method: 'markdown', status: r.status, textLen: r.body.length, text: r.body })
  }
  if (r.body.length > 6_000_000) return done({ ok: false, method: 'readability', status: r.status, reason: `page too large (${r.body.length} bytes)`, textLen: 0 })
  meta = pageMeta(r.body)
  let text = ''
  let links: string[] = []
  try {
    const { document } = parseHTML(r.body)
    const art = new Readability(document as any, { charThreshold: 200 }).parse()
    text = (art?.textContent ?? '').replace(/[ \t\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    links = extractLinks(art?.content ?? '', r.finalUrl).slice(0, 60)
  } catch (e: any) {
    return done({ ok: false, method: 'readability', status: r.status, reason: 'extract error: ' + String(e?.message ?? e).slice(0, 100), textLen: 0 })
  }
  if (PAYWALL.test(text.slice(-2000)) || PAYWALL.test(r.body.slice(0, 200000)) && text.length < 1500) {
    return done({ ok: false, method: 'readability', status: r.status, reason: 'paywall', textLen: text.length, text })
  }
  if (text.length >= MIN_OK) return done({ ok: true, method: 'readability', status: r.status, textLen: text.length, text, links })

  // Short or empty: is it a JS-rendered shell?
  const visible = stripHtml(r.body).length
  const scripts = (r.body.match(/<script/gi) ?? []).length
  const reason = visible < 500 && scripts > 3 ? 'js-only shell' : `extracted only ${text.length} chars`
  // fall back to inline feed content if the feed had full text
  const inline = item.contentText ?? ''
  if (inline.length >= MIN_OK) return done({ ok: true, method: 'feed-content (fallback)', status: r.status, reason, textLen: inline.length, text: inline })
  return done({ ok: false, method: 'readability', status: r.status, reason, textLen: text.length, text })
}

// og:title, publish date and canonical from the page head / JSON-LD.
export function pageMeta(html: string): { pageTitle?: string; pageDate?: string | null; pageCanonical?: string } {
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
  return { pageTitle, pageDate: toIso(rawDate), pageCanonical }
}
