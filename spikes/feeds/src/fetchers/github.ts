import type { Item, Source } from '../types.ts'
import { canonicalUrl, extractLinks, sha1 } from '../util.ts'

// Tags that are not stable releases even when the repo does not set the prerelease flag.
export const PRE_TAG = /(alpha|beta|\brc\d*|-rc|nightly|preview|canary|snapshot|-pre\b|-dev|\.dev\d)/i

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

// The noise rule. Returns why an item would be dropped, or null to keep it.
export function noiseRule(it: { prerelease?: boolean; title: string; tag: string; pkg?: string }, source: Source): string | null {
  if (it.prerelease) return 'prerelease-flag'
  if (PRE_TAG.test(it.tag)) return 'prerelease-tag'
  if (source.mainPackage && it.pkg !== source.mainPackage) return 'non-main-package'
  if (source.rollup && /^b\d+$/.test(it.tag)) return 'rolled-up-build' // count per day, do not list
  return null
}

export function parseGithubApi(json: string, source: Source): Item[] {
  const arr: any[] = JSON.parse(json)
  if (!Array.isArray(arr)) throw new Error('unexpected GitHub response: ' + json.slice(0, 200))
  return arr
    .filter((r) => !r.draft)
    .map((r) => {
      const { pkg, version } = normaliseTag(r.tag_name, source.mainPackage)
      const body: string = r.body ?? ''
      return {
        id: `gh:${source.repo}:${r.id}`, // numeric release id: survives title and tag-name edits
        sourceId: source.id,
        title: r.name || r.tag_name,
        url: r.html_url,
        canonicalUrl: canonicalUrl(r.html_url),
        published: r.published_at ?? r.created_at,
        datePrecision: 'time',
        contentText: body,
        inlineIsPrimary: true,
        links: extractLinks(body, r.html_url).slice(0, 200),
        guid: r.tag_name,
        product: source.product,
        version,
        prerelease: !!r.prerelease,
        noise: noiseRule({ prerelease: r.prerelease, title: r.name ?? '', tag: r.tag_name, pkg }, source),
        contentHash: sha1(body).slice(0, 12),
      } satisfies Item
    })
    .sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
}

// releases.atom: no auth, but only the 10 newest, no prerelease flag, ids are tag URLs.
export function annotateAtomItems(items: Item[], source: Source): Item[] {
  for (const it of items) {
    const tag = decodeURIComponent(it.url.split('/releases/tag/')[1] ?? it.title)
    const { pkg, version } = normaliseTag(tag, source.mainPackage)
    it.version = version
    it.product = source.product
    it.guid = tag
    it.inlineIsPrimary = true
    it.noise = noiseRule({ title: it.title, tag, pkg }, source)
  }
  return items
}
