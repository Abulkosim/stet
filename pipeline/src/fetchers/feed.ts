import { parseFeed } from 'feedsmith'
import type { Item, Source } from '../types.ts'
import { canonicalUrl, extractLinks, permalink, sha1, stripHtml, toIso } from '../util.ts'

const val = (x: any): string => (x == null ? '' : typeof x === 'string' ? x : (x.value ?? x['#text'] ?? x.href ?? ''))

// RSS 2.0, Atom 1.0, RDF and JSON Feed all go through feedsmith.
export function parseFeedItems(xml: string, source: Source, baseUrl: string): { items: Item[]; format: string } {
  const parsed: any = parseFeed(xml)
  const f = parsed.feed
  const raw: any[] = f.items ?? f.entries ?? []
  const items: Item[] = raw.flatMap((it): Item[] => {
    const link =
      val(it.link) ||
      val((it.links ?? []).find((l: any) => !l.rel || l.rel === 'alternate')) ||
      val(it.url) ||
      val(it.guid) ||
      val(it.id)
    // the public permalink: account and tracking parameters never leave this function
    const url = permalink(link || baseUrl, baseUrl)
    if (!url) return []
    const guid = val(it.guid) || val(it.id) || url
    const contentHtml = val(it.content?.encoded) || val(it.content) || val(it.content_html) || ''
    const summaryHtml = val(it.description) || val(it.summary) || ''
    const title = stripHtml(val(it.title)) || '(untitled)'
    const rawDate = val(it.pubDate) || val(it.published) || val(it.updated) || val(it.date_published) || val(it.dc?.date)
    const published = toIso(rawDate)
    const contentText = contentHtml ? stripHtml(contentHtml) : val(it.content_text) || undefined
    const summaryText = stripHtml(summaryHtml)
    const item: Item = {
      // guid when the feed has one (stable across title edits); fall back to canonical URL
      id: `${source.id}:${sha1(guid).slice(0, 12)}`,
      sourceId: source.id,
      title,
      url,
      // an entry of a multi-entry page (a changelog feed linking page#entry) keeps its fragment
      canonicalUrl: canonicalUrl(url, undefined, true),
      published,
      datePrecision: published ? (/^\s*\d{4}-\d{2}-\d{2}\s*$/.test(rawDate) ? 'day' : 'time') : null,
      summaryText,
      contentText,
      links: extractLinks(contentHtml || contentText || summaryHtml, url).slice(0, 200),
      guid,
      contentHash: sha1(contentText ?? summaryText).slice(0, 12),
    }
    if (source.titleVersion) {
      const v = titleVersionOf(title, source.titleVersion)
      if (v) {
        item.version = v
        item.product = source.product
      }
    }
    return [item]
  })
  return { items, format: parsed.format }
}

/**
 * The whole release identifier at the place the source's titleVersion pattern finds a version:
 * "Codex CLI Release: v1.2.3-rc.1" gives "1.2.3-rc.1", not "1.2.3", so the noise rule sees the
 * prerelease suffix.
 */
export function titleVersionOf(title: string, pattern: string): string | null {
  const m = new RegExp(pattern, 'i').exec(title)
  if (!m || !m[1]) return null
  const at = title.indexOf(m[1], m.index)
  const full = title.slice(at).match(/^v?\d+(?:\.\d+)*(?:[-+][0-9A-Za-z][0-9A-Za-z.\-+]*)?/)?.[0] ?? m[1]
  return full.replace(/^v/, '').replace(/[.\-+]+$/, '')
}
