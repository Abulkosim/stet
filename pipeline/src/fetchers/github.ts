import type { Item, Source } from '../types.ts'
import { canonicalUrl, extractLinks, isHttpUrl, isReleaseId, permalink, sha1 } from '../util.ts'
import { noiseRule } from '../stages/noise.ts'

export function normaliseTag(tag: string, mainPackage?: string): { pkg?: string; version: string } {
  let t = tag
  let pkg: string | undefined
  const at = t.lastIndexOf('@')
  if (at > 0) {
    pkg = t.slice(0, at)
    t = t.slice(at + 1)
  }
  t = t.replace(/^[a-z-]*?v(?=\d)/i, '').replace(/^rust-v/, '')
  return { pkg, version: t }
}

/**
 * GitHub REST releases to items. A draft is kept only as minimal metadata (id, tag, time) so the
 * noise count can include it; its unpublished notes are discarded here. A release without a
 * usable html_url or tag is dropped and counted in `invalid`.
 */
export function parseGithubApi(json: string, source: Source): Item[] & { invalid?: number } {
  const arr: any[] = JSON.parse(json)
  if (!Array.isArray(arr)) throw new Error('unexpected GitHub response')
  let invalid = 0
  const out: Item[] = []
  for (const r of arr) {
    // a release identifier reaches prompts and pages: it must be a plain tag, nothing else
    if (!r || typeof r !== 'object' || !(Number.isInteger(r.id) || (typeof r.id === 'string' && /^\w+$/.test(r.id))) || !isReleaseId(r.tag_name)) {
      invalid++
      continue
    }
    const { pkg, version } = normaliseTag(r.tag_name, source.mainPackage)
    if (!isReleaseId(version)) {
      invalid++
      continue
    }
    const when = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null)
    const published = when(r.published_at) ?? when(r.created_at)
    const url = isHttpUrl(r.html_url) ? permalink(r.html_url) : null
    if (r.draft) {
      out.push({
        id: `gh:${source.repo}:${r.id}`,
        sourceId: source.id,
        title: r.tag_name,
        url: url ?? `https://github.com/${source.repo}/releases`,
        canonicalUrl: canonicalUrl(url ?? `https://github.com/${source.repo}/releases`) + `#draft-${r.id}`,
        published: when(r.created_at),
        datePrecision: when(r.created_at) ? 'time' : null,
        links: [],
        guid: r.tag_name,
        product: source.product,
        version,
        noise: 'draft',
        contentHash: sha1(`draft:${r.id}`).slice(0, 12),
      })
      continue
    }
    if (!url) {
      invalid++
      continue
    }
    const body: string = typeof r.body === 'string' ? r.body : ''
    out.push({
      id: `gh:${source.repo}:${r.id}`, // numeric release id: survives title and tag-name edits
      sourceId: source.id,
      title: (typeof r.name === 'string' && r.name.trim()) || r.tag_name,
      url,
      canonicalUrl: canonicalUrl(url),
      published,
      datePrecision: published ? 'time' : null,
      contentText: body,
      inlineIsPrimary: true,
      links: extractLinks(body, url).slice(0, 200),
      guid: r.tag_name,
      product: source.product,
      version,
      prerelease: r.prerelease === true,
      noise: noiseRule({ prerelease: r.prerelease === true, title: typeof r.name === 'string' ? r.name : '', tag: r.tag_name, version, pkg }, source),
      contentHash: sha1(body).slice(0, 12),
    })
  }
  out.sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
  return Object.assign(out, { invalid })
}

/**
 * What may be kept on disk of an authenticated releases response: a draft is reduced to the
 * metadata the noise count needs, so its unpublished notes are never written to the HTTP cache.
 */
export function cacheableReleases(raw: string): string | null {
  try {
    const arr = JSON.parse(raw)
    const list = Array.isArray(arr) ? arr : [arr]
    const out = list.map((r: any) => (r && typeof r === 'object' && r.draft ? { id: r.id, tag_name: r.tag_name, draft: true, created_at: r.created_at, html_url: r.html_url } : r))
    return JSON.stringify(Array.isArray(arr) ? out : out[0])
  } catch {
    return null // not JSON: not cached
  }
}

// releases.atom: no auth, but only the 10 newest, no prerelease flag, ids are tag URLs.
export function annotateAtomItems(items: Item[], source: Source): Item[] {
  for (const it of items) {
    const tag = decodeURIComponent(it.url.split('/releases/tag/')[1] ?? it.title)
    const { pkg, version } = normaliseTag(tag, source.mainPackage)
    it.version = isReleaseId(version) ? version : undefined
    it.product = source.product
    it.guid = tag
    it.inlineIsPrimary = true
    it.noise = noiseRule({ title: it.title, tag, version, pkg }, source)
  }
  return items
}
