// The deeper layer (Edition.rest): everything of each type seen in the window, kept or not, to
// browse after the edition. Built by code from the run's window, no model.
// - threads:    posts and threads on X; those that are part of a story first, then newest
// - videos:     new videos; "Not transcribed"
// - changelogs: one row per product that shipped: its latest version, how many releases (routine included)
// - repos:      repositories that shipped, or that two or more items linked
// At most 40 rows a section; `more` counts the rest. `storyId` marks a row that is part of a story.
import { metaOf, type ItemRow } from './items.ts'
import { isPost, isVideo, itemKind } from './kinds.ts'
import { publishedForEdition } from './texts.ts'
import { NOT_TRANSCRIBED } from './youtube.ts'
import { sha1 } from './util.ts'
import type { Source } from './types.ts'
import type { RestItem, RestSection, SourceKind } from '../../shared/edition.ts'

export const REST_MAX = 40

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
export function buildRest(rows: ItemRow[], sourceById: Map<string, Source>, storyOf: Map<string, string>): RestSection[] {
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

  // changelogs: by product where releases carry one, else by source
  const groups = new Map<string, ItemRow[]>()
  for (const r of known) {
    const s = src(r)!
    if (isPost(r) || isVideo(r) || r.source_id === 'inbox') continue
    if (!(s.kind === 'changelog' || s.kind === 'release')) continue
    const key = r.product ? `p:${r.product}` : `s:${s.id}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const changelogs = [...groups.entries()].map(([key, g]) => {
    const versions = [...new Set(g.map((r) => r.version).filter((v): v is string => !!v))]
    const stable = [...new Set(g.filter((r) => r.version && !r.noise).map((r) => r.version!))].sort(cmpVersionDesc)
    const latest = stable[0] ?? [...versions].sort(cmpVersionDesc)[0]
    // the row to link: the newest dated entry of the latest version, else the newest entry
    const dated = [...g].sort((a, b) => t(b) - t(a))
    const lead = (latest ? dated.find((r) => r.version === latest && when(r)) ?? dated.find((r) => r.version === latest) : null) ?? dated[0]
    const s = src(lead)!
    const name = s.productName ?? (key.startsWith('p:') ? key.slice(2) : s.name)
    const storyId = storyIn(g)
    const published = when(lead)
    const count = versions.length || g.length
    const item: RestItem = {
      id: idFor('changelogs', key),
      title: latest ? `${name} ${latest}` : s.productName ?? s.name,
      source: s.org,
      kind: s.kind as SourceKind,
      url: lead.url,
      ...(published ? { published } : {}),
      count,
      ...(storyId ? { storyId } : {}),
    }
    return { item, t: Math.max(...g.map(t)) }
  })
  changelogs.sort((a, b) => b.t - a.t || a.item.title.localeCompare(b.item.title))

  // repos
  const byRepo = new Map<string, { rows: Set<ItemRow>; shipped: boolean }>()
  const touch = (repo: string, r: ItemRow, shipped: boolean) => {
    const e = byRepo.get(repo.toLowerCase()) ?? { rows: new Set<ItemRow>(), shipped: false, name: repo }
    e.rows.add(r)
    e.shipped ||= shipped
    ;(e as any).name ??= repo
    byRepo.set(repo.toLowerCase(), e)
  }
  for (const r of known) {
    const s = src(r)!
    if (s.repo && (s.kind === 'release' || s.kind === 'changelog') && !r.noise) touch(s.repo, r, true)
    let links: string[] = []
    try {
      links = JSON.parse(r.links || '[]')
    } catch {}
    const mine = new Set(links.map(repoOf).filter((x): x is string => !!x))
    for (const repo of mine) if (!(s.repo && s.repo.toLowerCase() === repo.toLowerCase())) touch(repo, r, false)
  }
  const repos = [...byRepo.values()]
    .filter((e) => e.shipped || e.rows.size >= 2)
    .map((e) => {
      const name: string = (e as any).name
      const rs = [...e.rows]
      // part of a story when the story is about its releases, not when a story's source merely links it
      const storyId = e.shipped ? storyIn(rs.filter((r) => src(r)!.repo?.toLowerCase() === name.toLowerCase())) : undefined
      const newest = rs.reduce((a, b) => (t(b) > t(a) ? b : a))
      const published = when(newest)
      const item: RestItem = { id: idFor('repos', name.toLowerCase()), title: name, source: name.split('/')[0], kind: 'repo', url: `https://github.com/${name}`, ...(published ? { published } : {}), count: rs.length, ...(storyId ? { storyId } : {}) }
      return { item, t: t(newest), n: rs.length }
    })
  repos.sort((a, b) => b.n - a.n || b.t - a.t || a.item.title.localeCompare(b.item.title))

  return [section('threads', threads.map((x) => x.item)), section('videos', videos.map((x) => x.item)), section('changelogs', changelogs.map((x) => x.item)), section('repos', repos.map((x) => x.item))]
}
