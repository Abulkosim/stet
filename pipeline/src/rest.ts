// The deeper layer (Edition.rest): everything of each type seen in the window, kept or not, to
// browse after the edition. Built by code from the run's window, no model.
// - threads:    posts and threads on X; those that are part of a story first, then newest
// - videos:     new videos; "Not transcribed"
// - changelogs: one row per product that shipped: its latest stable version, how many releases (routine included, drafts never)
// - repos:      repositories the window's items linked, by distinct referring items
// At most 40 rows a section; `more` counts the rest. `storyId` marks a row that is part of a story.
import { metaOf, type ItemRow } from './items.ts'
import { isPost, isVideo, itemKind } from './kinds.ts'
import { publishedForEdition } from './texts.ts'
import { NOT_TRANSCRIBED } from './youtube.ts'
import { sha1 } from './util.ts'
import type { Source } from './types.ts'
import type { RestItem, RestSection, SourceKind } from '../../shared/edition.ts'

export const REST_MAX = 40
const PRE_NOISE = new Set(['prerelease-flag', 'prerelease-tag'])

const idFor = (kind: string, key: string) => `rest-${kind[0]}-${sha1(key).slice(0, 12)}`
const when = (r: ItemRow) => publishedForEdition(r.published, r.date_precision)
const t = (r: ItemRow) => Date.parse(when(r) ?? r.first_seen) || 0
const section = (kind: RestSection['kind'], all: RestItem[]): RestSection => ({ kind, items: all.slice(0, REST_MAX), more: Math.max(0, all.length - REST_MAX) })
const join = (xs: (string | null | undefined | false)[]) => [...new Set(xs.filter((x): x is string => !!x))].join('; ') || undefined

/** Version order, newest first ("2.1.40" before "2.1.39"; a prerelease after its release). */
export function cmpVersionDesc(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1))
  const pb = b.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1))
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 1e9, y = pb[i] ?? 1e9 // a shorter version (no prerelease part) is newer
    if (x !== y) return y - x
  }
  return 0
}

/** One row per post or video: the same post sent by the reader and found in a feed is one row. */
function byCanonical(rows: ItemRow[]): ItemRow[][] {
  const g = new Map<string, ItemRow[]>()
  for (const r of rows) g.set(r.canonical_url, [...(g.get(r.canonical_url) ?? []), r])
  return [...g.values()]
}

const REPO = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})(?:[/?#]|$)/
const NOT_OWNERS = new Set(['features', 'topics', 'orgs', 'sponsors', 'marketplace', 'about', 'pricing', 'enterprise', 'login', 'collections', 'trending', 'apps', 'settings', 'notifications', 'site', 'security', 'customer-stories', 'readme', 'events', 'solutions', 'resources', 'team', 'contact', 'explore'])
export function repoOf(url: string): string | null {
  const m = REPO.exec(url)
  if (!m || NOT_OWNERS.has(m[1].toLowerCase())) return null
  const name = m[2].replace(/\.git$/, '')
  if (!name || name.startsWith('.')) return null
  return `${m[1]}/${name}`
}

/**
 * The deeper layer from the window's item rows (noise included) and which items are part of which
 * published story.
 */
export function buildRest(rows: ItemRow[], sourceById: Map<string, Source>, storyOf: Map<string, string>, textLinks: Map<string, string[]> = new Map()): RestSection[] {
  const src = (r: ItemRow) => sourceById.get(r.source_id)
  const known = rows.filter((r) => src(r))
  const storyIn = (rs: ItemRow[]) => rs.map((r) => storyOf.get(r.id)).find(Boolean)

  // threads
  const threads = byCanonical(known.filter(isPost)).map((g) => {
    const lead = g.find((r) => !metaOf(r).sentByYou) ?? g[0]
    const m = metaOf(lead)
    const storyId = storyIn(g)
    const published = when(lead)
    const item: RestItem = {
      id: idFor('threads', lead.canonical_url),
      title: lead.title,
      source: m.name || m.by || src(lead)!.name,
      kind: itemKind(lead, src(lead)!),
      url: lead.url,
      ...(published ? { published } : {}),
      ...(m.by ? { by: m.by } : {}),
      ...(() => {
        const note = join([g.some((r) => metaOf(r).sentByYou) && 'sent by you', m.evidence === 'partial' && 'text cut short by X'])
        return note ? { note } : {}
      })(),
      ...(storyId ? { storyId } : {}),
    }
    return { item, t: Math.max(...g.map(t)), inStory: !!storyId }
  })
  threads.sort((a, b) => Number(b.inStory) - Number(a.inStory) || b.t - a.t || a.item.url.localeCompare(b.item.url))

  // videos
  const videos = byCanonical(known.filter(isVideo)).map((g) => {
    const lead = g.find((r) => !metaOf(r).sentByYou) ?? g[0]
    const m = metaOf(lead)
    const storyId = storyIn(g)
    const published = when(lead)
    const note = join([NOT_TRANSCRIBED, g.some((r) => metaOf(r).sentByYou) && 'sent by you'])
    const item: RestItem = { id: idFor('videos', lead.canonical_url), title: lead.title, source: m.name || src(lead)!.name, kind: 'video', url: lead.url, ...(published ? { published } : {}), ...(note ? { note } : {}), ...(storyId ? { storyId } : {}) }
    return { item, t: Math.max(...g.map(t)) }
  })
  videos.sort((a, b) => b.t - a.t || a.item.url.localeCompare(b.item.url))

  // changelogs: by product where releases carry one, else by source. A draft is never shown or
  // counted. The row is named after the latest stable release in the window and links to it; a
  // product that shipped only prereleases gets its name alone and "Prereleases only".
  const groups = new Map<string, ItemRow[]>()
  for (const r of known) {
    const s = src(r)!
    if (isPost(r) || isVideo(r) || s.method === 'inbox' || r.noise === 'draft') continue
    if (!(s.kind === 'changelog' || s.kind === 'release')) continue
    const key = r.product ? `p:${r.product}` : `s:${s.id}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const changelogs = [...groups.entries()].map(([key, g]) => {
    const versions = [...new Set(g.map((r) => r.version).filter((v): v is string => !!v))]
    const stableRows = g.filter((r) => r.version && !r.noise && !r.prerelease)
    const latest = [...new Set(stableRows.map((r) => r.version!))].sort(cmpVersionDesc)[0]
    const preOnly = !latest && g.some((r) => r.prerelease || PRE_NOISE.has(r.noise ?? ''))
    const dated = [...g].sort((a, b) => t(b) - t(a))
    // the row, link and date of the latest stable release all come from the stable rows together
    const stableDated = dated.filter((r) => stableRows.includes(r))
    const lead = (latest ? stableDated.find((r) => r.version === latest && when(r)) ?? stableDated.find((r) => r.version === latest) : null) ?? dated[0]
    const s = src(lead)!
    const name = s.productName ?? (key.startsWith('p:') ? key.slice(2) : s.name)
    const storyId = storyIn(g)
    const published = when(lead)
    const item: RestItem = {
      id: idFor('changelogs', key),
      title: latest ? `${name} ${latest}` : versions.length ? name : s.productName ?? s.name,
      source: s.org,
      kind: s.kind as SourceKind,
      url: preOnly && s.repo ? `https://github.com/${s.repo}/releases` : lead.url,
      ...(published && !preOnly ? { published } : {}),
      count: versions.length || g.length,
      ...(preOnly ? { note: 'Prereleases only' } : {}),
      ...(storyId ? { storyId } : {}),
    }
    return { item, t: Math.max(...g.map(t)) }
  })
  changelogs.sort((a, b) => b.t - a.t || a.item.title.localeCompare(b.item.title))

  // repos: discovery. GitHub repositories that items in the window linked (stored links and links
  // found in the extracted text), counted by distinct referring items (one post found twice is one).
  // A repository's own release feed and notes do not count; a repository followed as a source is
  // listed only when two or more other items linked it.
  const followed = new Set([...sourceById.values()].map((s) => s.repo?.toLowerCase()).filter(Boolean))
  const byRepo = new Map<string, { name: string; refs: Map<string, ItemRow[]> }>()
  for (const r of known) {
    if (r.noise === 'draft') continue
    const s = src(r)!
    let links: string[] = []
    try {
      links = [...JSON.parse(r.links || '[]'), ...(textLinks.get(r.id) ?? [])]
    } catch {}
    for (const repo of new Set(links.map(repoOf).filter((x): x is string => !!x))) {
      const k = repo.toLowerCase()
      if (s.repo?.toLowerCase() === k) continue
      const e = byRepo.get(k) ?? { name: repo, refs: new Map<string, ItemRow[]>() }
      e.refs.set(r.canonical_url, [...(e.refs.get(r.canonical_url) ?? []), r])
      byRepo.set(k, e)
    }
  }
  const repos = [...byRepo.entries()]
    .filter(([k, e]) => e.refs.size >= (followed.has(k) ? 2 : 1))
    .map(([, e]) => {
      const rs = [...e.refs.values()].flat()
      const storyId = storyIn(rs)
      const newest = rs.reduce((a, b) => (t(b) > t(a) ? b : a))
      const published = when(newest)
      const item: RestItem = { id: idFor('repos', e.name.toLowerCase()), title: e.name, source: e.name.split('/')[0], kind: 'repo', url: `https://github.com/${e.name}`, ...(published ? { published } : {}), count: e.refs.size, ...(storyId ? { storyId } : {}) }
      return { item, t: t(newest), n: e.refs.size }
    })
  repos.sort((a, b) => b.n - a.n || b.t - a.t || a.item.title.localeCompare(b.item.title))

  return [section('threads', threads.map((x) => x.item)), section('videos', videos.map((x) => x.item)), section('changelogs', changelogs.map((x) => x.item)), section('repos', repos.map((x) => x.item))]
}
