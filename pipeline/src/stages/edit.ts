// Stage 7, edit. One model call sees the candidates (title, sources, signals, the first 600
// characters of the primary text, all as untrusted data) and returns the edition's stories in
// order and a reason code for cutting each of the others. config/edition.json sets the depth.
// Picks are checked: known ids only, no repeats, exactly the depth; missing slots are filled
// from the ranked list. If the editor fails, the ranked list is the edition.
import { getItem } from '../items.ts'
import { readByDigest } from '../texts.ts'
import { cachedComplete } from '../modelCache.ts'
import { EDITOR_SYSTEM, EDITOR_REASONS, editorPrompt, editorSchema, type CutReason, type EditorCandidate } from '../prompts.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { FullTextOut } from './fulltext.ts'

export interface EditOut {
  picks: { id: string; by: 'editor' | 'rank' }[] // story ids, in order
  cuts: Record<string, CutReason> // story id -> reason code
  model: string | null
  cached: boolean
  fallback?: string // error code when the editor could not be used
  filled: number // slots filled from the ranked list
}

/** The editor's answer, checked against the ranked eligible list. Pure, so it can be tested. */
export function applyEditorAnswer(ranked: string[], depth: number, answer: { picks?: { id: string }[]; cuts?: { id: string; reason: string }[] } | null): Pick<EditOut, 'picks' | 'cuts' | 'filled'> {
  const known = new Set(ranked)
  const picks: EditOut['picks'] = []
  const seen = new Set<string>()
  for (const p of answer?.picks ?? []) {
    if (!p || !known.has(p.id) || seen.has(p.id) || picks.length >= depth) continue
    seen.add(p.id)
    picks.push({ id: p.id, by: 'editor' })
  }
  const cuts: Record<string, CutReason> = {}
  for (const c of answer?.cuts ?? []) {
    if (!c || !known.has(c.id) || seen.has(c.id)) continue
    cuts[c.id] = (EDITOR_REASONS as string[]).includes(c.reason) ? (c.reason as CutReason) : 'ranked-lower'
  }
  // underfilled (empty, repeated or unknown picks): fill from the ranked list, best first,
  // skipping what the editor cut as a duplicate or outside the topics
  let filled = 0
  for (const id of ranked) {
    if (picks.length >= depth) break
    if (seen.has(id) || cuts[id] === 'duplicate' || cuts[id] === 'off-topic') continue
    seen.add(id)
    delete cuts[id]
    picks.push({ id, by: 'rank' })
    filled++
  }
  for (const id of ranked) if (!seen.has(id) && !cuts[id]) cuts[id] = 'ranked-lower'
  return { picks, cuts, filled }
}

export async function editStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  // ft.candidates is in rank order (best first); that order is the fallback
  const eligible = ft.candidates.filter((c) => c.eligible)
  const ranked = eligible.map((c) => c.storyId)
  const cands: EditorCandidate[] = eligible.map((c) => {
    const p = getItem(c.primary)!
    const opening = (readByDigest(c.binding?.digest) || '').replace(/\s+/g, ' ').slice(0, 600)
    const names = [...new Set([...c.members, ...c.attached].map((m) => ctx.sourceById.get(getItem(m)!.source_id)!.name))]
    const s = c.signals
    // rounded, so a re-run a few hours later asks the same question and reuses the answer
    const hn = s.hnPoints >= 100 ? Math.round(s.hnPoints / 50) * 50 : s.hnPoints >= 10 ? Math.round(s.hnPoints / 10) * 10 : s.hnPoints
    const signals = [`${s.firstPartySources} first-party source${s.firstPartySources === 1 ? '' : 's'}`, hn ? `about ${hn} Hacker News points` : null, s.aggregators ? `${s.aggregators} aggregator${s.aggregators === 1 ? '' : 's'} link to it` : null, c.versions.length > 1 ? `${c.versions.length} releases: ${c.versions.join(', ')}` : null]
      .filter(Boolean)
      .join(', ')
    return { id: c.storyId, title: c.title, sources: names, published: p.published, signals, opening }
  })
  // The question lists candidates in a stable order (by id, not by score), so small score changes
  // between runs do not change it; the signals carry the rank information.
  const asked = [...cands].sort((a, b) => a.id.localeCompare(b.id))
  const depth = Math.min(ctx.cfg.depth, ranked.length)
  const out: EditOut = { picks: [], cuts: {}, model: null, cached: false, filled: 0 }
  let answer: any = null
  if (ranked.length) {
    try {
      const r = await cachedComplete(ctx.writer, 'edit', EDITOR_SYSTEM, editorPrompt(depth, asked), editorSchema(asked.map((c) => c.id)), 'edit', ctx.cfg.model)
      out.model = r.model
      out.cached = r.cached
      answer = r.output
    } catch (e: any) {
      // the editor failed: the ranked list is the edition, and provenance says so
      out.fallback = e?.code ?? 'editor-error'
    }
  }
  Object.assign(out, applyEditorAnswer(ranked, depth, answer))
  for (const c of ft.candidates.filter((c) => !c.eligible)) out.cuts[c.storyId] = 'unfetched'
  const call = ctx.writer.calls.at(-1)
  return {
    out,
    line: `${out.picks.length} picked from ${ranked.length} eligible candidates${out.filled ? ` (${out.filled} filled from rank order)` : ''}, ${Object.keys(out.cuts).length} cut${out.cached ? ', cached answer' : call && out.model ? `, 1 model call ${(call.ms / 1000).toFixed(0)}s` : ''}${out.fallback ? `; EDITOR FAILED (${out.fallback}), rank order used` : ''}`,
  }
}
