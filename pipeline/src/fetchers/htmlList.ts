import { parseHTML } from 'linkedom'
import type { Item, Source } from '../types.ts'
import { canonicalUrl, parseLooseDate, resolveDate, sha1, toIso } from '../util.ts'

const SKIP_TEXT = /^(read (more|post|the post|article)|learn more|see more|view all)\b/i

// Listing page -> items. No CSS class names (they are hashed and change);
// only: anchors whose URL matches linkPattern, nearest heading, nearest <time> or date text.
export function parseHtmlList(html: string, source: Source, pageUrl: string): Item[] {
  const { document } = parseHTML(html)
  const pat = new RegExp(source.linkPattern!)
  const exc = source.exclude ? new RegExp(source.exclude) : null
  const byUrl = new Map<string, Element[]>()
  for (const a of document.querySelectorAll('a[href]') as any as Element[]) {
    let abs: URL
    try {
      abs = new URL(a.getAttribute('href')!, pageUrl)
    } catch {
      continue
    }
    abs.hash = ''
    abs.search = ''
    const u = abs.toString().replace(/\/$/, '')
    if (!pat.test(u) || (exc && exc.test(u))) continue
    if (!byUrl.has(u)) byUrl.set(u, [])
    byUrl.get(u)!.push(a)
  }
  const matchingUrlsIn = (el: Element) => {
    const s = new Set<string>()
    for (const a of el.querySelectorAll('a[href]') as any as Element[]) {
      try {
        const x = new URL(a.getAttribute('href')!, pageUrl)
        x.hash = ''
        x.search = ''
        const u = x.toString().replace(/\/$/, '')
        if (pat.test(u) && !(exc && exc.test(u))) s.add(u)
      } catch {}
    }
    return s.size
  }
  const items: Item[] = []
  for (const [url, anchors] of byUrl) {
    // title: heading inside an anchor, else longest sensible anchor text
    let title = ''
    for (const a of anchors) {
      const h = a.querySelector('h1,h2,h3,h4,h5,h6')
      const t = (h?.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (t.length > title.length) title = t
    }
    // card container: climb while the ancestor still holds only this one story
    let container: Element = anchors[0]
    for (let i = 0; i < 8 && container.parentElement; i++) {
      const p = container.parentElement
      if (matchingUrlsIn(p) > 1) break
      container = p
    }
    if (!title) {
      const h = container.querySelector('h1,h2,h3,h4,h5,h6')
      title = (h?.textContent ?? '').replace(/\s+/g, ' ').trim()
    }
    if (!title) {
      // no heading: longest leaf text inside the anchors that is not a date, label or "Read more"
      for (const a of anchors) {
        for (const el of [a, ...(a.querySelectorAll('*') as any as Element[])]) {
          if (el.children.length) continue
          if (el.closest('time')) continue
          const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
          if (!t || SKIP_TEXT.test(t) || t.length > 200 || parseLooseDate(t)) continue
          if (t.length > title.length) title = t
        }
      }
    }
    if (!title) continue // category links, nav, etc.
    let published: string | null = null
    let precision: Item['datePrecision'] = null
    const time = container.querySelector('time')
    const timeText = time?.getAttribute('datetime') || time?.textContent || ''
    const candidates = [timeText, ...(container.textContent ?? '').split(/\n|(?<=\d{4})/)]
    for (const c of candidates) {
      if (!c) continue
      const iso = /^\d{4}-\d\d-\d\d/.test(c.trim()) ? toIso(c.trim()) : null
      if (iso) {
        published = iso
        // a datetime with a time of day is an instant; a bare date is a day
        precision = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(c.trim()) ? 'time' : 'day'
        break
      }
      const ld = parseLooseDate(c)
      if (ld && ld.y && ld.d) {
        published = resolveDate(ld, undefined).iso
        precision = 'day'
        break
      }
    }
    items.push({
      id: `${source.id}:${sha1(canonicalUrl(url)).slice(0, 12)}`, // URL slug is the identity
      sourceId: source.id,
      title: title.slice(0, 300),
      url,
      canonicalUrl: canonicalUrl(url),
      published,
      datePrecision: precision,
      links: [],
    })
  }
  items.sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
  return items
}

export function parseSitemap(xml: string, source: Source): Item[] {
  const pat = new RegExp(source.linkPattern!)
  const exc = source.exclude ? new RegExp(source.exclude) : null
  const items: Item[] = []
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/)?.[1]
    if (!loc || !pat.test(loc) || (exc && exc.test(loc))) continue
    const lastmod = toIso(m[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1])
    const slug = new URL(loc).pathname.split('/').filter(Boolean).pop() ?? loc
    items.push({
      id: `${source.id}:${sha1(canonicalUrl(loc)).slice(0, 12)}`,
      sourceId: source.id,
      title: slug.replace(/[-_]+/g, ' '), // sitemap has no titles; real title comes from the page
      url: loc,
      canonicalUrl: canonicalUrl(loc),
      published: lastmod,
      datePrecision: lastmod ? 'lastmod' : null,
      links: [],
    })
  }
  items.sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
  return items
}
