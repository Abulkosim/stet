// Stage 5, rank. Scores each cluster without a model and keeps the top candidates.
// Signals: distinct first-party sources, source weight, Hacker News points for the cluster's
// URLs, recency, match with config/topics.json, aggregators that corroborate it.
// Releases of one product in the window travel together as one candidate (a release train):
// three Claude Code patch releases are one story about the newest, with the others alongside.
import { getItem, metaOf, type ItemRow } from '../items.ts'
import { hnFor } from '../hn.ts'
import { getText, readText } from '../texts.ts'
import { sha1, slugify } from '../util.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { MergeOut, StoredCluster } from './merge.ts'
import type { Source } from '../types.ts'
import { itemKind, isListingOnly, sentByYou } from '../kinds.ts'

export interface Candidate {
  key: string // the primary item's id
  storyId: string // stable across re-runs for the same primary item
  title: string
  primary: string // item id
  members: string[] // non-aggregator item ids, primary first
  attached: string[] // aggregator item ids
  versions: string[] // release train, newest first
  keys: string[]
  score: number
  listing?: boolean // every member is a listing only (videos): never a story, cut as not transcribed
  sentByYou?: boolean // the reader sent one of its items: ranked up, never dropped silently
  signals: {
    firstPartySources: number
    weight: number
    hnPoints: number
    hnComments: number
    hnUrl: string | null
    newestHoursAgo: number
    topics: string[]
    aggregators: number
  }
}

export interface RankOut {
  clusters: number
  trains: number
  candidates: Candidate[] // the top ones, which the editor sees
  rest: Candidate[] // every other cluster: each becomes a trim the editor never saw
  hnLookups: number
}

const KIND_PRIORITY: Record<string, number> = { blog: 5, paper: 4, release: 3, changelog: 2, docs: 2, repo: 1, post: 0, thread: 0, video: 0 }

export function choosePrimary(rows: ItemRow[], sourceById: Map<string, Source>): ItemRow {
  return [...rows].sort((a, b) => {
    const sa = sourceById.get(a.source_id)!
    const sb = sourceById.get(b.source_id)!
    const agg = Number(sa.role === 'aggregator') - Number(sb.role === 'aggregator')
    if (agg) return agg
    const k = (KIND_PRIORITY[itemKind(b, sb)] ?? 0) - (KIND_PRIORITY[itemKind(a, sa)] ?? 0)
    if (k) return k
    const w = (sb.weight ?? 1) - (sa.weight ?? 1)
    if (w) return w
    const da = a.published ? 0 : 1
    const db = b.published ? 0 : 1
    if (da !== db) return da - db
    return (a.published ?? '').localeCompare(b.published ?? '') || a.id.localeCompare(b.id)
  })[0]
}

const cmpVersion = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map((x) => Number(x) || 0)
  const pb = b.split(/[.-]/).map((x) => Number(x) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0)
  return 0
}

export function topicHits(text: string, topics: { name: string; keywords: string[] }[]): string[] {
  const t = text.toLowerCase()
  const hits: string[] = []
  for (const tp of topics) for (const k of tp.keywords) if (new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) hits.push(k)
  return [...new Set(hits)]
}

/**
 * The public id of a story: from the primary item's persistent id (a feed GUID, a release id, a
 * URL slug), never from display wording, so a corrected headline keeps the id. The prefix is the
 * source's product or organisation, for people reading the id.
 */
export function storyIdFor(primaryItemId: string, src: Pick<Source, 'productName' | 'org' | 'name'>): string {
  return `${slugify(src.productName ?? src.org ?? src.name).slice(0, 40).replace(/-$/, '')}-${sha1(primaryItemId).slice(0, 10)}`
}

/** Who a story id is named after: a post's author, a sent article's site, else the source. */
function idSource(r: ItemRow, src: Source): Pick<Source, 'productName' | 'org' | 'name'> {
  const m = metaOf(r)
  if (m.by) return { org: m.by.replace(/^@/, ''), name: m.by }
  if (m.sentByYou) {
    try {
      return { org: new URL(r.url).hostname.replace(/^www\./, ''), name: src.name }
    } catch {}
  }
  return src
}

export async function rankStage(ctx: RunCtx) {
  const merge = loadStage<MergeOut>(ctx, 'merge')
  const rowsOf = (ids: string[]) => ids.map((id) => getItem(id)!).filter(Boolean)
  // release trains: clusters whose versioned members share one product
  const trainOf = (c: StoredCluster) => {
    const prods = new Set(rowsOf(c.members).filter((r) => r.version && r.product).map((r) => r.product!))
    return prods.size === 1 ? [...prods][0] : null
  }
  const groups = new Map<string, StoredCluster[]>()
  merge.clusters.forEach((c, i) => {
    const p = trainOf(c)
    const k = p ? `train:${p}` : `c:${i}`
    groups.set(k, [...(groups.get(k) ?? []), c])
  })
  let trains = 0
  const cands: Candidate[] = []
  for (const [k, cs] of groups) {
    if (k.startsWith('train:') && cs.length > 1) trains++
    // newest cluster first: its primary leads the story
    cs.sort((a, b) => {
      const va = rowsOf(a.members).find((r) => r.version)?.version ?? ''
      const vb = rowsOf(b.members).find((r) => r.version)?.version ?? ''
      return cmpVersion(va, vb)
    })
    const lead = rowsOf(cs[0].members)
    const primary = choosePrimary(lead, ctx.sourceById)
    const allRows = [primary, ...cs.flatMap((c) => rowsOf(c.members)).filter((r) => r.id !== primary.id)]
    const attached = [...new Set(cs.flatMap((c) => c.attached))]
    const versions = [...new Set(cs.map((c) => rowsOf(c.members).find((r) => r.version)?.version).filter(Boolean) as string[])]
    const src = ctx.sourceById.get(primary.source_id)!
    const firstParty = new Set(allRows.filter((r) => ctx.sourceById.get(r.source_id)!.role !== 'aggregator').map((r) => r.source_id))
    const newest = Math.max(...allRows.map((r) => (r.published ? Date.parse(r.published) : Date.parse(r.first_seen))))
    const body = (primary.content_text || readText(getText(primary.id)) || primary.summary_text || '').slice(0, 400)
    // a release titled only by its tag ("v2.1.337", "ai@7.1.1") is named after the product
    const bareTag = /^[\w@./-]*?v?\d+(\.\d+)+[\w.-]*$/.test(primary.title.trim()) || /^[a-z0-9-]+ \d+(\.\d+)+$/.test(primary.title.trim())
    const title = versions.length && src.productName && bareTag ? `${src.productName} ${versions[0]}` : primary.title
    cands.push({
      key: primary.id,
      storyId: storyIdFor(primary.id, idSource(primary, src)),
      title,
      primary: primary.id,
      members: allRows.map((r) => r.id),
      attached,
      versions,
      keys: [...new Set(cs.flatMap((c) => c.keys))],
      score: 0,
      ...(allRows.every(isListingOnly) ? { listing: true } : {}),
      ...([...allRows, ...rowsOf(attached)].some(sentByYou) ? { sentByYou: true } : {}),
      signals: {
        firstPartySources: firstParty.size,
        weight: Math.max(...allRows.map((r) => ctx.sourceById.get(r.source_id)!.weight ?? 1)),
        hnPoints: 0,
        hnComments: 0,
        hnUrl: null,
        newestHoursAgo: Math.max(0, (ctx.now.getTime() - newest) / 3600e3),
        topics: topicHits(`${primary.title} ${body}`, ctx.topics),
        aggregators: attached.length,
      },
    })
  }
  const score = (c: Candidate) => {
    const s = c.signals
    const primary = getItem(c.primary)!
    const thin = primary.inline_is_primary && (primary.content_text ?? '').length < 200 ? 1.5 : 0
    return (
      2 * s.weight +
      1.5 * Math.min(3, s.firstPartySources - 1) +
      Math.min(4, Math.log10(s.hnPoints + 1) * 1.6) +
      1.5 * Math.max(0, 1 - s.newestHoursAgo / ctx.cfg.windowHours) +
      0.6 * Math.min(4, s.topics.length) +
      0.75 * Math.min(2, s.aggregators) +
      0.5 * Math.min(2, c.versions.length - 1) -
      // a sent link is always a candidate and always gets a receipt (src/stages/publish.ts), but
      // no boost: it competes on substance like any other
      thin
    )
  }
  for (const c of cands) c.score = score(c)
  cands.sort((a, b) => b.score - a.score)
  // Hacker News for the strongest 40: the primary URL and up to two others without a fragment
  let hnLookups = 0
  const top = cands.filter((c) => !c.listing).slice(0, 40)
  await Promise.all(
    top.map(async (c) => {
      const urls = rowsOf([c.primary, ...c.members.filter((m) => m !== c.primary)])
        .map((r) => r.url)
        .filter((u, i, a) => a.indexOf(u) === i && !u.includes('#'))
        .slice(0, 3)
      for (const u of urls) {
        const h = await hnFor(u, ctx.now)
        hnLookups++
        if (h.points > c.signals.hnPoints) Object.assign(c.signals, { hnPoints: h.points, hnComments: h.comments, hnUrl: h.hn_id ? `https://news.ycombinator.com/item?id=${h.hn_id}` : null })
      }
    }),
  )
  for (const c of top) c.score = score(c)
  cands.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
  // a video alone is never a story: it goes to the rest, where it is cut as not transcribed
  const writable = cands.filter((c) => !c.listing)
  // a link the reader sent is always a candidate, whatever its score, with no boost (A5): it joins
  // the ranked list at its own place, past the cap if that is where it scored
  const sent = (c: Candidate) => !!c.sentByYou || rowsOf([c.primary, ...c.members, ...c.attached]).some((r) => sentByYou(r))
  const head = writable.slice(0, ctx.cfg.candidates)
  const tail = writable.slice(ctx.cfg.candidates)
  const candidates = [...head, ...tail.filter(sent)]
  const out: RankOut = { clusters: merge.clusters.length, trains, candidates, rest: [...tail.filter((c) => !sent(c)), ...cands.filter((c) => c.listing)], hnLookups }
  return { out, line: `${cands.length} candidates after ${trains} release trains, ${hnLookups} Hacker News lookups, kept top ${out.candidates.length} (scores ${out.candidates[0]?.score.toFixed(1)} to ${out.candidates.at(-1)?.score.toFixed(1)})` }
}
