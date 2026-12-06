// Stage 7, edit. One model call sees the candidates (title, sources, a dated label with its
// precision, signals, the first 600 characters of the primary text, all as untrusted data) and
// returns the edition's stories in order, a reason code for cutting each of the others, and the
// closest cut. config/edition.json sets the depth.
// Picks are checked: known ids only, no repeats. An answer with fewer valid picks than the depth
// is not used at all: the whole ranked list is the edition, as when the editor fails.
// A cut code that states a fact code can check (a duplicate of a pick, a roundup, a release, a
// paper) is kept only when code finds that fact; otherwise it becomes the neutral code.
import { candidateFacts, type Tier } from '../tiers.ts'
import { getItem, metaOf, type ItemRow } from '../items.ts'
import { isPost, itemKind, itemSourceName } from '../kinds.ts'
import { topicHits } from './rank.ts'
import { MIN_PRIMARY_CHARS } from './fulltext.ts'
import { readByDigest, dateLabel, getText } from '../texts.ts'
import { cachedComplete, type Evidence } from '../modelCache.ts'
import { LOWER_REASONS, type LowerReason, EDITOR_SYSTEM, EDITOR_REASONS, NEUTRAL_CUT, editorPrompt, editorSchema, CUT_CHECK_SYSTEM, cutCheckPrompt, cutCheckSchema, cutCheckProblems, type CutReason, type CutCheckItem, type EditorCandidate, type RankedOut, type TopicData } from '../prompts.ts'
import { loadStage, type RunCtx } from '../run.ts'
import { ROUNDUP, titleTokens, jaccard, linkKeys } from './merge.ts'
import { canonicalUrl, isReleaseId } from '../util.ts'
import type { FullTextOut } from './fulltext.ts'
import type { Candidate, RankOut } from './rank.ts'
import type { Source } from '../types.ts'
import type { Writer } from '../writer/writer.ts'

export interface EditOut {
  picks: { id: string; by: 'editor' | 'rank' }[] // story ids, in order
  cuts: Record<string, CutReason> // story id -> reason code
  duplicateOf: Record<string, string> // story id -> the pick it duplicates (code-checked)
  model: string | null
  cached: boolean
  fallback?: string // why the editor's answer was not used: an error code or "underfilled"
  mergeInto?: Record<string, string[]> // pick id -> the duplicates merged into it as secondary sources
  origins?: Record<string, string> // A2: candidate id -> the pick whose recap links it as the origin of its result
  filled: number // slots filled from the ranked list
  closestCut?: { id: string; untrusted_why_it_lost: string } | null // provenance only
  unchecked?: Record<string, string> // codes the editor gave that code could not check
  evidence?: Evidence
  refused?: Record<string, { reason: CutReason; why: string }> // reasons the cut check did not find established (now neutral)
  cutCheck?: { asked: number; cached?: boolean; error?: string; evidence?: Evidence }
  // S1: every candidate's confirmed tier: code's proposal, lowered by the editor with a fixed reason or kept
  confirmed?: Record<string, ConfirmedTier>
}

export interface ConfirmedTier {
  tier: Tier
  proposed: Tier
  lowered?: LowerReason
}

/**
 * S1: the editor confirms code's proposed tier or lowers it (a higher number) with a reason from
 * LOWER_REASONS; it never raises one. An answer that raises, or lowers without a listed reason, or
 * says nothing, leaves the proposal. Pure, so it can be tested.
 */
export function confirmTiers(proposed: Record<string, Tier>, answer: { id: string; tier: number; lowered_because?: string }[] | null | undefined): Record<string, ConfirmedTier> {
  const out: Record<string, ConfirmedTier> = {}
  for (const [id, t] of Object.entries(proposed)) out[id] = { tier: t, proposed: t }
  for (const a of answer ?? []) {
    const cur = a && out[a.id]
    if (!cur) continue
    const why = String(a.lowered_because ?? '') as LowerReason
    if (Number.isInteger(a.tier) && a.tier > cur.proposed && a.tier <= 3 && (LOWER_REASONS as readonly string[]).includes(why)) out[a.id] = { tier: a.tier as Tier, proposed: cur.proposed, lowered: why }
  }
  return out
}

/** S1: a candidate the editor rejected on relevance is never swapped in. */
export const RELEVANCE_CUTS = new Set<string>(['off-topic', 'duplicate', 'reaction', 'roundup'])
export const RELEVANCE_LOWERS = new Set<string>(['admin-only', 'not-for-this-reader'])

type Answer = { picks?: { id: string }[]; cuts?: { id: string; reason: string; duplicate_of?: string }[] } | null

/** The editor's answer, checked against the ranked eligible list. Pure, so it can be tested. */
export function applyEditorAnswer(ranked: string[], depth: number, answer: Answer, others: string[] = []): Pick<EditOut, 'picks' | 'cuts' | 'filled' | 'fallback' | 'duplicateOf'> {
  const known = new Set(ranked)
  const cuttable = new Set([...ranked, ...others])
  const picks: EditOut['picks'] = []
  const seen = new Set<string>()
  for (const p of answer?.picks ?? []) {
    if (!p || !known.has(p.id) || seen.has(p.id) || picks.length >= depth) continue
    seen.add(p.id)
    picks.push({ id: p.id, by: 'editor' })
  }
  // no answer (the editor is down): the ranked list, whole
  if (!answer) {
    const top = ranked.slice(0, depth)
    const cuts: Record<string, CutReason> = {}
    for (const id of [...ranked.slice(depth), ...others]) cuts[id] = NEUTRAL_CUT
    return { picks: top.map((id) => ({ id, by: 'rank' as const })), cuts, filled: top.length, duplicateOf: {} }
  }
  const cuts: Record<string, CutReason> = {}
  const duplicateOf: Record<string, string> = {}
  for (const c of answer.cuts ?? []) {
    if (!c || !cuttable.has(c.id) || seen.has(c.id)) continue
    cuts[c.id] = (EDITOR_REASONS as string[]).includes(c.reason) ? (c.reason as CutReason) : NEUTRAL_CUT
    if (cuts[c.id] === 'duplicate' || cuts[c.id] === 'reaction') duplicateOf[c.id] = String(c.duplicate_of ?? '')
  }
  for (const id of [...ranked, ...others]) if (!seen.has(id) && !cuts[id]) cuts[id] = NEUTRAL_CUT
  // An answer with fewer picks than the depth is a shorter edition, not a reason to overrule the
  // editor: an empty slot is filled in rank order only by a candidate the editor gave no factual
  // reason against (one merely below the cut); never by one it called off-topic, a duplicate, etc.
  let filled = 0
  for (const id of ranked) {
    if (picks.length >= depth) break
    if (seen.has(id) || cuts[id] !== NEUTRAL_CUT) continue
    picks.push({ id, by: 'rank' })
    seen.add(id)
    delete cuts[id]
    filled++
  }
  return { picks, cuts, filled, duplicateOf, ...(filled ? { fallback: 'underfilled' } : {}) }
}

/**
 * Are two candidates the same event, by a fact code can see: a link between them, one URL, the
 * same release (product and version), or nearly the same title? Sharing a product or a company is
 * not enough: two releases of one product are two events.
 */
export function sameStory(a: Candidate, b: Candidate): boolean {
  const rows = (c: Candidate) => [...c.members, ...c.attached].map((id) => getItem(id)).filter((r): r is ItemRow => !!r)
  const ra = rows(a), rb = rows(b)
  const releases = (rs: ItemRow[], c: Candidate) => new Set([...rs.filter((r) => r.product && r.version).map((r) => `${r.product}@${r.version}`), ...rs.filter((r) => r.product).flatMap((r) => c.versions.map((v) => `${r.product}@${v}`))])
  const rel = releases(ra, a)
  if ([...releases(rb, b)].some((x) => rel.has(x))) return true
  const corpus = [...ra, ...rb].map((r) => ({ canonicalUrl: r.canonical_url }) as any)
  const keys = linkKeys(corpus)
  const canon = (rs: ItemRow[]) => new Set(rs.map((r) => r.canonical_url))
  const links = (rs: ItemRow[]) => new Set(rs.flatMap((r) => (JSON.parse(r.links || '[]') as string[]).map(keys.direct)))
  const ca = canon(ra), cb = canon(rb)
  if ([...links(ra)].some((l) => cb.has(l)) || [...links(rb)].some((l) => ca.has(l))) return true
  if ([...ca].some((u) => cb.has(u))) return true
  return jaccard(titleTokens(a.title), titleTokens(b.title)) >= 0.5
}

/** Why a candidate without usable primary text is cut: the fetch failed, or the text is too short. */
export function ineligibleReason(c: { reason?: string; shortText?: boolean; cut?: CutReason }): CutReason {
  return c.cut ?? (c.shortText ? 'too-short' : 'unfetched')
}

/**
 * A ranked-out item whose fate code already knows, so the editor is not asked about it: a video
 * alone (never a story), a post read cut short, a post too short to be a story's text.
 */
export function factCut(c: Candidate): CutReason | null {
  const p = getItem(c.primary)
  // a post nobody could read is not a video: it has its own reason
  if (p && isPost(p) && metaOf(p).unread) return 'post-unread'
  if (c.listing) return 'not-transcribed'
  if (!p || !isPost(p)) return null
  if (metaOf(p).evidence !== 'full') return 'post-cut-short'
  if ((p.content_text ?? '').length < MIN_PRIMARY_CHARS) return 'too-short'
  return null
}

/**
 * One call to the verifier model over every assigned reason: is it established by the item's
 * title, source and opening? A "no", or an answer that breaks the contract, gives the neutral
 * reason. Reasons that are facts code already holds (unfetched, too short) and the neutral reason
 * itself are not asked.
 */
export async function checkCutReasons(w: Writer, model: string, items: CutCheckItem[], topics: TopicData[]): Promise<{ kept: Record<string, CutReason>; refused: Record<string, { reason: CutReason; why: string }>; error?: string; cached?: boolean; evidence?: any }> {
  const kept: Record<string, CutReason> = {}
  const refused: Record<string, { reason: CutReason; why: string }> = {}
  if (!items.length) return { kept, refused }
  const asked = [...items].sort((a, b) => a.id.localeCompare(b.id))
  const ids = asked.map((x) => x.id)
  try {
    const r = await cachedComplete(w, 'verify', CUT_CHECK_SYSTEM, cutCheckPrompt(asked, topics), cutCheckSchema(ids), 'cut check', model, (o) => cutCheckProblems(o, ids))
    const by = new Map<string, any>((r.output.checks as any[]).map((c) => [c.id, c]))
    for (const x of asked) {
      const c = by.get(x.id)
      if (c.established === 'yes') kept[x.id] = x.reason
      else refused[x.id] = { reason: x.reason, why: String(c.reason).slice(0, 200) }
    }
    return { kept, refused, cached: r.cached, evidence: r.evidence }
  } catch (e: any) {
    for (const x of asked) refused[x.id] = { reason: x.reason, why: 'the cut check could not answer' }
    return { kept, refused, error: `cut-check-${String(e?.code ?? 'error').replace(/[^\w-]/g, '')}` }
  }
}

/** Keep a factual cut code only when code can see the fact; otherwise the neutral code. */
export function checkCut(code: CutReason, c: Candidate, opening: string, sourceById: Map<string, Source>, dupOf: Candidate | undefined): CutReason {
  const primary = getItem(c.primary)
  const src = primary ? sourceById.get(primary.source_id) : undefined
  const text = `${c.title} ${opening.slice(0, 400)}`
  switch (code) {
    case 'duplicate':
      // the story it names must be a pick. Two releases of one product with different versions
      // are two events, by a fact code sees; otherwise one subject (the same experiment reported
      // by its author and by a tool's release) is the cut check's question (E1)
      if (!dupOf) return NEUTRAL_CUT
      if (sameStory(c, dupOf)) return code
      {
        const va = c.versions?.[0] ?? primary?.version, vb = dupOf.versions?.[0] ?? getItem(dupOf.primary)?.version
        const pa = primary?.product, pb = getItem(dupOf.primary)?.product
        if (va && vb && va !== vb && pa && pa === pb) return NEUTRAL_CUT
      }
      return code
    case 'reaction':
      return dupOf ? code : NEUTRAL_CUT
    case 'roundup':
      return ROUNDUP.test(c.title) || src?.role === 'aggregator' || /\b(newsletter|digest|this week in|releases|recap|highlights)\b/i.test(c.title) ? code : NEUTRAL_CUT
    case 'patch-release':
    case 'fixes-only':
      return c.versions.length || primary?.version ? code : NEUTRAL_CUT
    case 'research-paper':
      // a paper source, a research lab's blog, or the words of a paper
      return src?.kind === 'paper' || /\bresearch\b/i.test(`${src?.id ?? ''} ${src?.name ?? ''}`.replace(/-/g, ' ')) || /\b(paper|arxiv|research|study|benchmark|we (train|propose|introduce))\b/i.test(text) || /arxiv\.org/.test(primary?.url ?? '') ? code : NEUTRAL_CUT
    default:
      return code
  }
}

/** A link's identity across its forms: an X post by its id, anything else by its canonical URL. */
function linkId(u: string): string {
  const m = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d{5,25})/.exec(u)
  if (m) return `x:${m[1]}`
  try {
    return canonicalUrl(u)
  } catch {
    return u
  }
}
function linksOf(r: ItemRow): string[] {
  const parse = (raw: string | null | undefined) => {
    try {
      const v = JSON.parse(raw || '[]')
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  return [...parse(r.links), ...parse(getText(r.id)?.links)]
}
/** Names that tell one subject from another: a model or product with digits in it (Qwen4-35B-A3B, GLM-5.4), never a bare version. */
function subjectTokens(text: string): string[] {
  return [...new Set((text.match(/\b[A-Za-z][A-Za-z.]*\d[\w.]*(?:-[\w.]+)*\b/g) ?? []).filter((t) => /[A-Za-z]{2,}/.test(t) && !/^v?\d/.test(t) && !/^b\d+$/.test(t)).map((t) => t.toLowerCase()))]
}

/**
 * A2: candidates that are the origin of a result a pick relays. The pick's cluster holds a recap (a
 * source with role aggregator) that links the candidate's own URL, and the candidate is about the
 * pick's subject (it names a model or product the pick's title or opening names).
 */
export function originsFor(pick: Candidate & { binding?: { digest: string } | null }, all: (Candidate & { binding?: { digest: string } | null })[], sourceById: Map<string, Source>, taken: Set<string>, pool: ItemRow[] = []): string[] {
  const rows = [pick.primary, ...pick.members, ...pick.attached].map((id) => getItem(id)).filter((r): r is ItemRow => !!r)
  // the recaps in its cluster, and any recap in the window that links the pick's own page
  const own = new Set(rows.map((r) => linkId(r.url)))
  const relays = [...rows, ...pool.filter((r) => linksOf(r).some((u) => own.has(linkId(u))))].filter((r) => sourceById.get(r.source_id)?.role === 'aggregator')
  if (!relays.length) return []
  const linked = new Set(relays.flatMap(linksOf).map(linkId))
  const words = new Set(subjectTokens(`${pick.title} ${(readByDigest(pick.binding?.digest) || '').slice(0, 2000)}`))
  if (!words.size) return []
  // and the origin is about the pick's product: a recap links many posts on one model; the one
  // that belongs here names the product the story is about (Raschka ran Qwen4 in llama.cpp)
  const pr = getItem(pick.primary)
  const ps = pr ? sourceById.get(pr.source_id) : undefined
  const product = (ps?.productName ?? pr?.product ?? '').trim().toLowerCase()
  const titled = new Set(subjectTokens(pick.title))
  return all
    .filter((c) => c.storyId !== pick.storyId && !taken.has(c.storyId) && c.eligible !== false)
    .filter((c) => {
      const r = getItem(c.primary)
      if (!r || !linked.has(linkId(r.url))) return false
      const text = `${c.title} ${readByDigest(c.binding?.digest) || r.content_text || ''}`
      const theirs = subjectTokens(text.slice(0, 4000))
      // the story's own subject: its product by name and a model both name, or a name in its title
      // (GLM-5.4's story is not the origin's home because both mention Qwen4 in passing)
      if (product) return text.toLowerCase().includes(product) && theirs.some((t) => words.has(t))
      return theirs.some((t) => titled.has(t))
    })
    .map((c) => c.storyId)
}

/**
 * A candidate as the editor sees it. Names (titles, source and account names, topic matches) are
 * data, in untrusted fields; source ids, kinds, the date in words and the signals are fixed by code.
 */
export function editorCandidateFor(c: Candidate & { binding?: { digest: string } | null }, ctx: Pick<RunCtx, 'sourceById' | 'topics'>): EditorCandidate {
  const p = getItem(c.primary)!
  const f = candidateFacts(c, ctx.sourceById)
  const opening = (readByDigest(c.binding?.digest) || '').replace(/\s+/g, ' ').slice(0, 600)
  const rows = [...c.members, ...c.attached].map((m) => getItem(m)!).filter(Boolean)
  const names = [...new Set(rows.map((r) => itemSourceName(r, ctx.sourceById.get(r.source_id)!)))]
  const sourceIds = [...new Set(rows.map((r) => r.source_id))]
  const kinds = [...new Set(rows.map((r) => itemKind(r, ctx.sourceById.get(r.source_id)!)))]
  const s = c.signals
  // rounded, so a re-run a few hours later asks the same question and reuses the answer
  const hn = s.hnPoints >= 100 ? Math.round(s.hnPoints / 50) * 50 : s.hnPoints >= 10 ? Math.round(s.hnPoints / 10) * 10 : s.hnPoints
  const signals = [`${s.firstPartySources} first-party source${s.firstPartySources === 1 ? '' : 's'}`, hn ? `about ${hn} Hacker News points` : null, s.aggregators ? `${s.aggregators} aggregator${s.aggregators === 1 ? '' : 's'} link to it` : null, c.versions.length > 1 ? `${c.versions.length} releases: ${c.versions.filter(isReleaseId).join(', ')}` : null]
    .filter(Boolean)
    .join(', ')
  return { id: c.storyId, title: c.title, consequence: { tier: f.tier, firstParty: f.firstParty, relay: f.relay }, sources: names, sourceIds, kinds, topicMatches: topicHits(`${c.title} ${opening}`, ctx.topics), published: dateLabel(p.published, p.date_precision), signals, opening }
}

/** A ranked-out cluster as the editor sees it: its id, kind and source id; its words untrusted. */
export function rankedOutFor(c: Candidate, ctx: Pick<RunCtx, 'sourceById'>): RankedOut {
  const p = getItem(c.primary)
  const src = p ? ctx.sourceById.get(p.source_id) : undefined
  const opening = String(p?.content_text || p?.summary_text || '').replace(/\s+/g, ' ').slice(0, 200)
  return { id: c.storyId, title: c.title, source: p && src ? itemSourceName(p, src) : '', sourceId: p?.source_id ?? '', kind: p && src ? itemKind(p, src) : '', opening }
}

/** One assigned reason as the cut check sees it. */
export function cutCheckItemFor(c: Candidate, code: CutReason, ctx: Pick<RunCtx, 'sourceById'>, opening: string, duplicateOfTitle?: string): CutCheckItem {
  const p = getItem(c.primary)
  const src = p ? ctx.sourceById.get(p.source_id) : undefined
  return { id: c.storyId, title: c.title, source: p && src ? itemSourceName(p, src) : '', sourceId: p?.source_id ?? '', kind: p && src ? itemKind(p, src) : '', opening: opening.slice(0, 200), reason: code, ...(duplicateOfTitle !== undefined ? { duplicateOfTitle } : {}) }
}

export async function editStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  // ft.candidates is in rank order (best first); that order is the fallback
  const eligible = ft.candidates.filter((c) => c.eligible)
  const ranked = eligible.map((c) => c.storyId)
  const openings = new Map<string, string>()
  const cands: EditorCandidate[] = eligible.map((c) => {
    const e = editorCandidateFor(c, ctx)
    openings.set(c.storyId, e.opening)
    return e
  })
  // the ranked-out clusters get a reason code from the same call; they are never picks
  const rank = loadStage<RankOut>(ctx, 'rank')
  const rest = rank.rest ?? [] // unfetched candidates get the code-checked 'unfetched' below
  const known = new Map(rest.map((c) => [c.storyId, factCut(c)] as const).filter((x): x is [string, CutReason] => !!x[1]))
  const others: RankedOut[] = rest
    .filter((c) => !known.has(c.storyId))
    .map((c) => {
      const o = rankedOutFor(c, ctx)
      openings.set(c.storyId, o.opening)
      return o
    })
    .sort((a, b) => a.id.localeCompare(b.id))
  // The question lists candidates in a stable order (by id, not by score), so small score changes
  // between runs do not change it; the signals carry the rank information.
  const asked = [...cands].sort((a, b) => a.id.localeCompare(b.id))
  const depth = Math.min(ctx.cfg.depth, ranked.length)
  const out: EditOut = { picks: [], cuts: {}, duplicateOf: {}, model: null, cached: false, filled: 0 }
  let answer: any = null
  if (ranked.length) {
    try {
      const r = await cachedComplete(ctx.writer, 'edit', EDITOR_SYSTEM, editorPrompt(depth, asked, others, ctx.topics), editorSchema(asked.map((c) => c.id), others.map((o) => o.id)), 'edit', ctx.cfg.model)
      out.model = r.model
      out.cached = r.cached
      out.evidence = r.evidence
      answer = r.output
    } catch (e: any) {
      // the editor failed: the ranked list is the edition, and provenance says so
      out.fallback = e?.code ?? 'editor-error'
    }
  }
  const applied = applyEditorAnswer(ranked, depth, answer, others.map((o) => o.id))
  Object.assign(out, applied)
  out.confirmed = confirmTiers(Object.fromEntries(cands.map((c) => [c.id, (c.consequence?.tier ?? 2) as Tier])), answer?.tiers)
  for (const [id, t] of Object.entries(out.confirmed)) if (t.lowered) console.log(`         TIER ${id}: ${t.proposed} lowered to ${t.tier} (${t.lowered})`)
  if (answer && !applied.fallback && answer.closest_cut?.id) out.closestCut = { id: String(answer.closest_cut.id), untrusted_why_it_lost: String(answer.closest_cut.why_it_lost ?? '').slice(0, 300) }
  // factual codes only when code can check them
  const byId = new Map([...ft.candidates, ...(rank.rest ?? [])].map((c) => [c.storyId, c]))
  const picked = new Set(out.picks.map((p) => p.id))
  out.unchecked = {}
  for (const [id, code] of Object.entries(out.cuts)) {
    const dup = out.duplicateOf[id]
    const kept = checkCut(code, byId.get(id)!, openings.get(id) ?? '', ctx.sourceById, dup && picked.has(dup) ? byId.get(dup) : undefined)
    if (kept !== code) {
      out.unchecked[id] = code
      out.cuts[id] = kept
      delete out.duplicateOf[id]
    }
  }
  for (const id of Object.keys(out.duplicateOf)) if (out.cuts[id] !== 'duplicate' && out.cuts[id] !== 'reaction') delete out.duplicateOf[id]
  const call = ctx.writer.calls.at(-1)
  for (const c of ft.candidates.filter((c) => !c.eligible)) out.cuts[c.storyId] = ineligibleReason(c)
  for (const [id, code] of known) out.cuts[id] = code
  // every reason that is a judgement gets checked against what the item shows, in one call
  const facts = new Set<CutReason>([NEUTRAL_CUT, 'unfetched', 'too-short', 'not-transcribed', 'post-cut-short', 'post-unread'])
  const titles = new Map([...ft.candidates, ...(rank.rest ?? [])].map((c) => [c.storyId, c.title]))
  const items: CutCheckItem[] = Object.entries(out.cuts)
    .filter(([, code]) => !facts.has(code))
    .map(([id, code]) => {
      const dup = out.duplicateOf[id]
      return cutCheckItemFor(byId.get(id)!, code, ctx, openings.get(id) ?? '', (code === 'duplicate' || code === 'reaction') && dup ? titles.get(dup) ?? '' : undefined)
    })
  const checked = await checkCutReasons(ctx.verifier, ctx.cfg.verifierModel, items, ctx.topics)
  out.refused = checked.refused
  out.cutCheck = { asked: items.length, ...(checked.cached !== undefined ? { cached: checked.cached } : {}), ...(checked.error ? { error: checked.error } : {}), ...(checked.evidence ? { evidence: checked.evidence } : {}) }
  for (const id of Object.keys(checked.refused)) {
    out.cuts[id] = NEUTRAL_CUT
    delete out.duplicateOf[id]
  }
  // A2: the original of a result a kept story's recap relays (the author's own post or article,
  // a link the reader sent among them) joins that story as a text with its own speaker
  out.origins = {}
  const taken = new Set(out.picks.map((p) => p.id))
  const recaps = [...ft.candidates, ...(rank.rest ?? [])].flatMap((c) => [c.primary, ...c.members, ...c.attached]).map((id) => getItem(id)).filter((r): r is ItemRow => !!r && ctx.sourceById.get(r.source_id)?.role === 'aggregator')
  for (const p of out.picks) {
    const pc = byId.get(p.id)
    if (!pc) continue
    for (const id of originsFor(pc, ft.candidates, ctx.sourceById, taken, recaps)) {
      taken.add(id)
      out.cuts[id] = 'duplicate'
      out.duplicateOf[id] = p.id
      out.origins[id] = p.id
      delete out.refused?.[id]
    }
  }
  // one subject, one story: a duplicate the cut check confirmed merges into its pick as a secondary source
  out.mergeInto = {}
  for (const [id, dup] of Object.entries(out.duplicateOf)) if (out.cuts[id] === 'duplicate' && picked.has(dup)) out.mergeInto[dup] = [...(out.mergeInto[dup] ?? []), id]
  const refusedN = Object.keys(checked.refused).length
  const unchecked = Object.keys(out.unchecked).length
  const neutral = Object.values(out.cuts).filter((c) => c === NEUTRAL_CUT).length
  return {
    out,
    line: `${out.picks.length} picked from ${ranked.length} eligible candidates, ${others.length} ranked-out items coded${out.filled ? ` (${out.filled} from rank order)` : ''}, ${Object.keys(out.cuts).length} cut (${neutral} neutral)${unchecked ? ` (${unchecked} codes code could not check, made neutral)` : ''}; cut check: ${items.length} reasons asked, ${refusedN} not established, made neutral${checked.error ? ` (${checked.error})` : checked.cached ? ' (cached)' : ''}${out.cached ? ', cached answer' : call && out.model ? `, 1 model call ${(call.ms / 1000).toFixed(0)}s` : ''}${out.fallback ? `; EDITOR ANSWER NOT USED (${out.fallback}), rank order used` : ''}`,
  }
}

/**
 * The candidate a pick is written from: its own cluster, with the primaries (and members) of the
 * duplicates merged into it as secondary sources, ahead of its other attachments.
 */
export function withMerged<C extends Candidate>(c: C, edit: Pick<EditOut, 'mergeInto'>, all: Candidate[]): C {
  const extra = (edit.mergeInto?.[c.storyId] ?? []).flatMap((id) => {
    const d = all.find((x) => x.storyId === id)
    return d ? [d.primary, ...d.members.filter((m) => m !== d.primary)] : []
  })
  if (!extra.length) return c
  const have = new Set([...c.members, ...c.attached])
  return { ...c, attached: [...new Set([...extra.filter((m) => !have.has(m)), ...c.attached])] }
}
