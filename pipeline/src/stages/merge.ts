// Stage 4, merge. Strong keys join items into one story; aggregators attach but never join two.
// Lifted from the cluster code in spikes/feeds/src/analyze.ts (keys and thresholds unchanged):
//   same-canonical-url, links-to, product+version, rare shared outbound link (at most 3 items in
//   the window link to it; assets and site roots excluded), near-identical title (token Jaccard
//   >= 0.8) within 2 days. Weak keys (title Jaccard >= 0.5, same model name in titles) are kept
//   as edges for reporting but never merge.
import { canonicalUrl } from '../util.ts'

export interface MergeItem {
  id: string
  sourceId: string
  title: string
  canonicalUrl: string
  links: string[] // outbound links from the item and its fetched article
  product?: string
  version?: string
  t: number | null // published, ms
  aggregator: boolean // aggregator source or a roundup post
  attachOnly?: boolean // an undated entry: may join a cluster by product and version, never bridges or seeds one
}

export interface Edge {
  a: number
  b: number
  key: 'links-to' | 'same-canonical-url' | 'product+version' | 'shared-outbound-link' | 'near-identical-title' | 'title-similarity' | 'entity-in-title'
  detail: string
  strong: boolean
}

export interface Cluster {
  members: number[] // indexes into the corpus, primary (non-aggregator) items; one aggregator alone if it attached nowhere
  attached: number[] // aggregators that link to or share a strong key with a member
  keys: string[]
}

const STOP = new Set('the a an and or of to in on for with from by is are now new our we you your at as its it this that how what why into via vs about update updates introducing announcing release released launch launches'.split(' '))
export const titleTokens = (s: string) => new Set(s.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}\p{N}.\- ]/gu, ' ').split(/\s+/).map((w) => w.replace(/^[.\-]+|[.\-]+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w)))
export const jaccard = (a: Set<string>, b: Set<string>) => {
  let i = 0
  for (const x of a) if (b.has(x)) i++
  return i / (a.size + b.size - i || 1)
}
const ENTITY = /\b((?:claude|gpt|gemini|grok|llama|mistral|qwen|deepseek|muse spark|codex|ollama|kimi|glm|phi|gemma|ergo|step)(?:[ -](?:opus|sonnet|haiku|fable|mythos|live|pro|flash|nano|mini|astra|sol|terra|cli|coder|large|small|spark))?)[ -]?v?(\d+(?:\.\d+)*)\b/gi
export const titleEntities = (s: string) => new Set([...s.matchAll(ENTITY)].map((m) => `${m[1].toLowerCase().replace(/[ -]+/g, '-')}-${m[2]}`))
const BORING = /^https:\/\/(twitter\.com|x\.com|linkedin\.com|youtube\.com|discord\.(gg|com)|news\.ycombinator\.com|bsky\.app|threads\.net|mastodon\.social)|^https:\/\/github\.com\/[^/]+\/?$|^https:\/\/[^/]+\/?$/
const ASSET = /\.(svg|png|jpe?g|gif|webp|ico|css|js|woff2?|mp4|webm)(\?|#|$)/i
export const ROUNDUP = /\b(roundup|recap|weekly|the latest .* news|what we announced|news we announced)\b/i

const DAY = 86400e3

/** A title that is only a version ("v1.2.3", "ai@7.1.1"): it names no product. */
export const bareVersionTitle = (t: string) => /^[\w@./-]*?v?\d+(\.\d+)+[\w.+-]*$/i.test(t.trim())

/**
 * Link keys. An entry of a multi-entry page (a changelog entry, whose canonical URL keeps its
 * #fragment) is reached only by a link to that exact entry; a link to the whole page reaches no
 * entry. Shared links keep their fragment: /changes#one and /changes#two are different links.
 */
export function linkKeys(corpus: MergeItem[]) {
  const multiEntry = new Set<string>()
  for (const it of corpus) if (it.canonicalUrl.includes('#')) multiEntry.add(it.canonicalUrl.split('#')[0])
  const shared = (l: string) => canonicalUrl(l, undefined, true)
  const direct = (l: string) => {
    const c = shared(l)
    if (!c.includes('#')) return c
    const page = c.split('#')[0]
    return multiEntry.has(page) ? c : page
  }
  return { shared, direct }
}

export function buildEdges(corpus: MergeItem[]): Edge[] {
  const edges: Edge[] = []
  const keys = linkKeys(corpus)
  const sharedLinks = corpus.map((it) => new Set(it.links.map(keys.shared)))
  const directLinks = corpus.map((it) => new Set(it.links.map(keys.direct)))
  const linkFreq = new Map<string, number>()
  for (const ls of sharedLinks) for (const l of ls) linkFreq.set(l, (linkFreq.get(l) ?? 0) + 1)
  const byCanon = new Map<string, number[]>()
  corpus.forEach((it, i) => byCanon.set(it.canonicalUrl, [...(byCanon.get(it.canonicalUrl) ?? []), i]))
  for (let i = 0; i < corpus.length; i++) {
    const A = corpus[i]
    for (const l of directLinks[i]) for (const j of byCanon.get(l) ?? []) if (j !== i && corpus[j].sourceId !== A.sourceId) edges.push({ a: i, b: j, key: 'links-to', detail: l, strong: true })
    const la = sharedLinks[i]
    const ta = titleTokens(A.title)
    const ea = titleEntities(A.title)
    for (let j = i + 1; j < corpus.length; j++) {
      const B = corpus[j]
      if (B.sourceId === A.sourceId) continue // never merge inside one source
      if (A.canonicalUrl === B.canonicalUrl) edges.push({ a: i, b: j, key: 'same-canonical-url', detail: A.canonicalUrl, strong: true })
      if (A.product && A.version && A.product === B.product && A.version === B.version) edges.push({ a: i, b: j, key: 'product+version', detail: `${A.product}@${A.version}`, strong: true })
      const shared = [...la].filter((l) => !BORING.test(l) && !ASSET.test(l) && (linkFreq.get(l) ?? 0) <= 3 && sharedLinks[j].has(l))
      if (shared.length) edges.push({ a: i, b: j, key: 'shared-outbound-link', detail: shared[0], strong: true })
      const close = A.t && B.t ? Math.abs(A.t - B.t) <= 3 * DAY : true
      const veryClose = A.t && B.t ? Math.abs(A.t - B.t) <= 2 * DAY : false
      const js = jaccard(ta, titleTokens(B.title))
      // a bare version names nothing, and two known different products are two stories
      const titleCanJoin = !bareVersionTitle(A.title) && !bareVersionTitle(B.title) && !(A.product && B.product && A.product !== B.product)
      if (veryClose && js >= 0.8 && titleCanJoin) edges.push({ a: i, b: j, key: 'near-identical-title', detail: js.toFixed(2), strong: true })
      else if (close && js >= 0.5) edges.push({ a: i, b: j, key: 'title-similarity', detail: js.toFixed(2), strong: false })
      const ent = [...ea].filter((e) => titleEntities(B.title).has(e))
      if (ent.length && (A.t && B.t ? Math.abs(A.t - B.t) <= 7 * DAY : true)) edges.push({ a: i, b: j, key: 'entity-in-title', detail: ent[0], strong: false })
    }
  }
  return edges
}

/** Union-find over strong edges that do not touch an aggregator; aggregators attach afterwards. */
export function cluster(corpus: MergeItem[], edges = buildEdges(corpus)): Cluster[] {
  const parent = corpus.map((_, i) => i)
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  const isAgg = (i: number) => corpus[i].aggregator
  const isLate = (i: number) => !!corpus[i].attachOnly
  // 1. in-window items only: undated attach-only entries take no part in the union
  for (const e of edges) if (e.strong && !isAgg(e.a) && !isAgg(e.b) && !isLate(e.a) && !isLate(e.b)) parent[find(e.a)] = find(e.b)
  const groups = new Map<number, number[]>()
  corpus.forEach((it, i) => {
    if (it.aggregator || it.attachOnly) return
    const r = find(i)
    groups.set(r, [...(groups.get(r) ?? []), i])
  })
  const clusters: Cluster[] = [...groups.values()].map((members) => ({ members, attached: [], keys: [] }))
  const clusterOf = new Map<number, Cluster>()
  for (const c of clusters) for (const m of c.members) clusterOf.set(m, c)
  // 2. an undated entry joins the one cluster that has its product and version, and nothing else
  corpus.forEach((it, i) => {
    if (!it.attachOnly || it.aggregator || !it.product || !it.version) return
    const target = clusters.find((c) => c.members.some((m) => !corpus[m].attachOnly && corpus[m].product === it.product && corpus[m].version === it.version && corpus[m].sourceId !== it.sourceId))
    if (target && !target.members.some((m) => corpus[m].sourceId === it.sourceId)) {
      target.members.push(i)
      clusterOf.set(i, target)
      if (!target.keys.includes('product+version')) target.keys.push('product+version')
    }
  })
  const attachedSomewhere = new Set<number>()
  for (const e of edges) {
    if (!e.strong) continue
    if (isLate(e.a) || isLate(e.b)) continue
    if (isAgg(e.a) === isAgg(e.b)) {
      if (!isAgg(e.a)) {
        const c = clusterOf.get(e.a)!
        if (!c.keys.includes(e.key)) c.keys.push(e.key)
      }
      continue
    }
    const [agg, prim] = isAgg(e.a) ? [e.a, e.b] : [e.b, e.a]
    const c = clusterOf.get(prim)!
    if (!c.attached.includes(agg)) c.attached.push(agg)
    attachedSomewhere.add(agg)
  }
  // An aggregator item that corroborates nothing is a candidate on its own.
  // (an undated attach-only entry never becomes a candidate of its own, even when it reads like a roundup)
  // Two aggregator feeds carrying the same post (one canonical URL) are one candidate: the second attaches.
  const soloByUrl = new Map<string, Cluster>()
  corpus.forEach((it, i) => {
    if (!it.aggregator || it.attachOnly || attachedSomewhere.has(i)) return
    const same = soloByUrl.get(it.canonicalUrl)
    if (same) {
      same.attached.push(i)
      if (!same.keys.includes('same-canonical-url')) same.keys.push('same-canonical-url')
      return
    }
    const c: Cluster = { members: [i], attached: [], keys: [] }
    soloByUrl.set(it.canonicalUrl, c)
    clusters.push(c)
  })
  return clusters
}

/** Clusters with members from more than one source (what the spike's analysis lists). */
export function multiSource(corpus: MergeItem[], clusters: Cluster[]): Cluster[] {
  return clusters.filter((c) => new Set(c.members.map((i) => corpus[i].sourceId)).size > 1)
}

// ---------- the stage ----------
import { openDb } from '../db.ts'
import { getItem, type ItemRow } from '../items.ts'
import { ensureText } from '../texts.ts'
import { isPost, isVideo } from '../kinds.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { NoiseOut } from './noise.ts'

export interface StoredCluster {
  members: string[] // item ids
  attached: string[] // aggregator item ids
  keys: string[]
}
export interface MergeOut {
  corpus: number
  attachOnly: number
  textsFetched: number
  clusters: StoredCluster[]
  multiSource: number
}

export async function mergeStage(ctx: RunCtx) {
  const db = openDb()
  // the window is the run's snapshot (noise stage), not a new query of the item rows
  const noise = loadStage<NoiseOut>(ctx, 'noise')
  const inWin = noise.window.filter((w) => !w.noise).map((w) => getItem(w.id)).filter((r): r is ItemRow => !!r)
  if (inWin.length !== noise.window.filter((w) => !w.noise).length) throw new Error('an item of the window snapshot is gone from the database; rerun from fetch')
  // Undated entries (a repo CHANGELOG.md has no dates) may join a dated cluster by product and
  // version, but never seed one: the newest three of each such source come along.
  const ids = new Set(inWin.map((r) => r.id))
  const attachOnly = (db.prepare('SELECT * FROM items WHERE published IS NULL AND noise IS NULL AND position < 3').all() as unknown as ItemRow[]).filter(
    (r) => !ids.has(r.id) && ctx.sourceById.has(r.source_id) && r.version,
  )
  const rows = [...inWin, ...attachOnly]
  // Links inside article bodies are a merge key (the Gemini blog post and changelog entry share
  // only a link found in the article), so articles in the window are fetched before merging.
  let textsFetched = 0
  const need = inWin.filter((r) => !r.inline_is_primary)
  await Promise.all(
    need.map(async (r) => {
      const rec = await ensureText(r, ctx.sourceById.get(r.source_id)!, ctx.now)
      if (rec.ok) textsFetched++
    }),
  )
  // one damaged links field (not JSON, not a list) is read as no links: it never stops the merge
  const linksOf = (raw: string | null, id: string): string[] => {
    if (!raw) return []
    try {
      const v = JSON.parse(raw)
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      console.error(`texts.links of ${id} is not JSON; read as no links`)
      return []
    }
  }
  const textLinks = new Map((db.prepare('SELECT item_id, links FROM texts').all() as any[]).map((t) => [t.item_id, linksOf(t.links, t.item_id)]))
  const corpus: MergeItem[] = rows.map((r) => ({
    id: r.id,
    sourceId: r.source_id,
    title: r.title,
    canonicalUrl: r.canonical_url,
    links: [...new Set([...linksOf(r.links, r.id), ...(textLinks.get(r.id) ?? [])])],
    product: r.product ?? undefined,
    version: r.version ?? undefined,
    t: r.published ? Date.parse(r.published) : null,
    // a post or a video attaches to a story and never joins two; alone, it is a candidate of its own
    aggregator: ctx.sourceById.get(r.source_id)!.role === 'aggregator' || ROUNDUP.test(r.title) || isPost(r) || isVideo(r),
    attachOnly: !ids.has(r.id),
  }))
  const clusters = cluster(corpus)
    .map((c) => ({ members: c.members.map((i) => corpus[i].id), attached: c.attached.map((i) => corpus[i].id), keys: c.keys }))
  const out: MergeOut = {
    corpus: corpus.length,
    attachOnly: attachOnly.length,
    textsFetched,
    clusters,
    multiSource: clusters.filter((c) => new Set(c.members.map((id) => rows.find((r) => r.id === id)!.source_id)).size > 1).length,
  }
  return { out, line: `${inWin.length} items kept after noise (+${attachOnly.length} undated attach-only), ${need.length} articles read for links, ${clusters.length} clusters, ${out.multiSource} from several sources` }
}
