import { parseFeed } from 'feedsmith'
import type { Item, Source } from '../types.ts'
import { canonicalUrl, extractLinks, sha1, stripHtml, toIso } from '../util.ts'

const val = (x: any): string => (x == null ? '' : typeof x === 'string' ? x : (x.value ?? x['#text'] ?? x.href ?? ''))

// RSS 2.0, Atom 1.0, RDF and JSON Feed all go through feedsmith.
export function parseFeedItems(xml: string, source: Source, baseUrl: string): { items: Item[]; format: string } {
  const parsed: any = parseFeed(xml)
  const f = parsed.feed
  const raw: any[] = f.items ?? f.entries ?? []
  const items: Item[] = raw.map((it) => {
    const link =
      val(it.link) ||
      val((it.links ?? []).find((l: any) => !l.rel || l.rel === 'alternate')) ||
      val(it.url) ||
      val(it.guid) ||
      val(it.id)
    const url = link ? new URL(link, baseUrl).toString() : baseUrl
    const guid = val(it.guid) || val(it.id) || url
    const contentHtml = val(it.content?.encoded) || val(it.content) || val(it.content_html) || ''
    const summaryHtml = val(it.description) || val(it.summary) || val(it.content_text) || ''
    const title = stripHtml(val(it.title)) || '(untitled)'
    const published = toIso(val(it.pubDate) || val(it.published) || val(it.updated) || val(it.date_published) || val(it.dc?.date))
    const contentText = contentHtml ? stripHtml(contentHtml) : undefined
    const summaryText = stripHtml(summaryHtml)
    const item: Item = {
      // guid when the feed has one (stable across title edits); fall back to canonical URL
      id: `${source.id}:${sha1(guid).slice(0, 12)}`,
      sourceId: source.id,
      title,
      url,
      canonicalUrl: canonicalUrl(url),
      published,
      datePrecision: published ? 'time' : null,
      summaryText,
      contentText,
      links: extractLinks(contentHtml || summaryHtml, url).slice(0, 200),
      guid,
      contentHash: sha1(contentText ?? summaryText).slice(0, 12),
    }
    if (source.titleVersion) {
      const m = title.match(new RegExp(source.titleVersion, 'i'))
      if (m) {
        item.version = m[1].replace(/^v/, '')
        item.product = source.product
      }
    }
    return item
  })
  return { items, format: parsed.format }
}
