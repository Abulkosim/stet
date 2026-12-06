// Stage 7, edit. One model call sees the candidates (title, sources, a dated label with its
// precision, signals, the first 600 characters of the primary text, all as untrusted data) and
// returns the edition's stories in order, a reason code for cutting each of the others, and the
// closest cut. config/edition.json sets the depth.
// Picks are checked: known ids only, no repeats. An answer with fewer valid picks than the depth
// is not used at all: the whole ranked list is the edition, as when the editor fails.
// A cut code that states a fact code can check (a duplicate of a pick, a roundup, a release, a
// paper) is kept only when code finds that fact; otherwise it becomes the neutral code.
import { getItem, type ItemRow } from '../items.ts'
import { readByDigest, dateLabel } from '../texts.ts'
import { cachedComplete, type Evidence } from '../modelCache.ts'
import { EDITOR_SYSTEM, EDITOR_REASONS, NEUTRAL_CUT, editorPrompt, editorSchema, type CutReason, type EditorCandidate, type RankedOut } from '../prompts.ts'
import { loadStage, type RunCtx } from '../run.ts'
import { ROUNDUP, titleTokens, jaccard, titleEntities, linkKeys } from './merge.ts'
import { canonicalUrl } from '../util.ts'
import type { FullTextOut } from './fulltext.ts'
import type { Candidate, RankOut } from './rank.ts'
import type { Source } from '../types.ts'

export interface EditOut {
  picks: { id: string; by: 'editor' | 'rank' }[] // story ids, in order
  cuts: Record<string, CutReason> // story id -> reason code
  duplicateOf: Record<string, string> // story id -> the pick it duplicates (code-checked)
  model: string | null
  cached: boolean
  fallback?: string // why the editor's answer was not used: an error code or "underfilled"
  filled: number // slots filled from the ranked list
  closestCut?: { id: string; untrusted_why_it_lost: string } | null // provenance only
  unchecked?: Record<string, string> // codes the editor gave that code could not check
  evidence?: Evidence
}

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
  // an answer that cannot fill the edition is not used: the ranked list is, whole
  if (!answer || picks.length < depth) {
    const top = ranked.slice(0, depth)
    const cuts: Record<string, CutReason> = {}
    for (const id of [...ranked.slice(depth), ...others]) cuts[id] = NEUTRAL_CUT
    return { picks: top.map((id) => ({ id, by: 'rank' as const })), cuts, filled: top.length, duplicateOf: {}, ...(answer ? { fallback: 'underfilled' } : {}) }
  }
  const cuts: Record<string, CutReason> = {}
  const duplicateOf: Record<string, string> = {}
  for (const c of answer.cuts ?? []) {
    if (!c || !cuttable.has(c.id) || seen.has(c.id)) continue
    cuts[c.id] = (EDITOR_REASONS as string[]).includes(c.reason) ? (c.reason as CutReason) : NEUTRAL_CUT
    if (cuts[c.id] === 'duplicate') duplicateOf[c.id] = String(c.duplicate_of ?? '')
  }
  for (const id of [...ranked, ...others]) if (!seen.has(id) && !cuts[id]) cuts[id] = NEUTRAL_CUT
  return { picks, cuts, filled: 0, duplicateOf }
}

/** Do two candidates share a fact code can see: a product, a link between them, a title, a named model? */
export function sameStory(a: Candidate, b: Candidate): boolean {
  const rows = (c: Candidate) => [...c.members, ...c.attached].map((id) => getItem(id)).filter((r): r is ItemRow => !!r)
  const ra = rows(a), rb = rows(b)
  const prods = (rs: ItemRow[]) => new Set(rs.filter((r) => r.product).map((r) => r.product!))
  const pa = prods(ra)
  if ([...prods(rb)].some((p) => pa.has(p))) return true
  const corpus = [...ra, ...rb].map((r) => ({ canonicalUrl: r.canonical_url }) as any)
  const keys = linkKeys(corpus)
  const canon = (rs: ItemRow[]) => new Set(rs.map((r) => r.canonical_url))
  const links = (rs: ItemRow[]) => new Set(rs.flatMap((r) => (JSON.parse(r.links || '[]') as string[]).map(keys.direct)))
  const ca = canon(ra), cb = canon(rb)
  if ([...links(ra)].some((l) => cb.has(l)) || [...links(rb)].some((l) => ca.has(l))) return true
  if ([...ca].some((u) => cb.has(u))) return true
  if (jaccard(titleTokens(a.title), titleTokens(b.title)) >= 0.5) return true
  const ea = titleEntities(a.title)
  return [...titleEntities(b.title)].some((e) => ea.has(e))
}

/** Keep a factual cut code only when code can see the fact; otherwise the neutral code. */
export function checkCut(code: CutReason, c: Candidate, opening: string, sourceById: Map<string, Source>, dupOf: Candidate | undefined): CutReason {
  const primary = getItem(c.primary)
  const src = primary ? sourceById.get(primary.source_id) : undefined
  const text = `${c.title} ${opening.slice(0, 400)}`
  switch (code) {
    case 'duplicate':
      return dupOf && sameStory(c, dupOf) ? code : NEUTRAL_CUT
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

export async function editStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  // ft.candidates is in rank order (best first); that order is the fallback
  const eligible = ft.candidates.filter((c) => c.eligible)
  const ranked = eligible.map((c) => c.storyId)
  const openings = new Map<string, string>()
  const cands: EditorCandidate[] = eligible.map((c) => {
    const p = getItem(c.primary)!
    const opening = (readByDigest(c.binding?.digest) || '').replace(/\s+/g, ' ').slice(0, 600)
    openings.set(c.storyId, opening)
    const names = [...new Set([...c.members, ...c.attached].map((m) => ctx.sourceById.get(getItem(m)!.source_id)!.name))]
    const s = c.signals
    // rounded, so a re-run a few hours later asks the same question and reuses the answer
    const hn = s.hnPoints >= 100 ? Math.round(s.hnPoints / 50) * 50 : s.hnPoints >= 10 ? Math.round(s.hnPoints / 10) * 10 : s.hnPoints
    const signals = [`${s.firstPartySources} first-party source${s.firstPartySources === 1 ? '' : 's'}`, hn ? `about ${hn} Hacker News points` : null, s.aggregators ? `${s.aggregators} aggregator${s.aggregators === 1 ? '' : 's'} link to it` : null, c.versions.length > 1 ? `${c.versions.length} releases: ${c.versions.join(', ')}` : null]
      .filter(Boolean)
      .join(', ')
    return { id: c.storyId, title: c.title, sources: names, published: dateLabel(p.published, p.date_precision), signals, opening }
  })
  // the ranked-out clusters get a reason code from the same call; they are never picks
  const rank = loadStage<RankOut>(ctx, 'rank')
  const rest = rank.rest ?? [] // unfetched candidates get the code-checked 'unfetched' below
  const others: RankedOut[] = rest
    .map((c) => {
      const p = getItem(c.primary)
      const src = p ? ctx.sourceById.get(p.source_id) : undefined
      const opening = String(p?.content_text || p?.summary_text || '').replace(/\s+/g, ' ').slice(0, 200)
      openings.set(c.storyId, opening)
      return { id: c.storyId, title: c.title, source: src?.name ?? '', kind: src?.kind ?? '', opening }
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
      const r = await cachedComplete(ctx.writer, 'edit', EDITOR_SYSTEM, editorPrompt(depth, asked, others), editorSchema(asked.map((c) => c.id), others.map((o) => o.id)), 'edit', ctx.cfg.model)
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
  for (const id of Object.keys(out.duplicateOf)) if (out.cuts[id] !== 'duplicate') delete out.duplicateOf[id]
  for (const c of ft.candidates.filter((c) => !c.eligible)) out.cuts[c.storyId] = 'unfetched'
  const call = ctx.writer.calls.at(-1)
  const unchecked = Object.keys(out.unchecked).length
  const neutral = Object.values(out.cuts).filter((c) => c === NEUTRAL_CUT).length
  return {
    out,
    line: `${out.picks.length} picked from ${ranked.length} eligible candidates, ${others.length} ranked-out items coded${out.filled ? ` (${out.filled} from rank order)` : ''}, ${Object.keys(out.cuts).length} cut (${neutral} neutral)${unchecked ? ` (${unchecked} codes code could not check, made neutral)` : ''}${out.cached ? ', cached answer' : call && out.model ? `, 1 model call ${(call.ms / 1000).toFixed(0)}s` : ''}${out.fallback ? `; EDITOR ANSWER NOT USED (${out.fallback}), rank order used` : ''}`,
  }
}
