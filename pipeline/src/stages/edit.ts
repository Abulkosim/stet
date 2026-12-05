// Stage 7, edit. One model call sees the candidates (title, sources, signals, the first 600
// characters of the primary text) and returns the edition's stories in order and a short reason
// for cutting each of the others. config/edition.json sets the depth.
import { getItem } from '../items.ts'
import { getText, readText } from '../texts.ts'
import { cachedComplete } from '../modelCache.ts'
import { EDITOR_SYSTEM, editorPrompt, editorSchema } from '../prompts.ts'
import { EM_DASH, SELLING } from './judge.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { FullTextOut } from './fulltext.ts'

export interface EditOut {
  picks: { id: string; reason: string }[] // story ids, in order
  cuts: Record<string, string> // story id -> why it was cut
  model: string | null
  cached: boolean
  fallback?: string
}

export function cleanReason(s: string): string {
  let r = s.replace(/\s*(—|\s–)\s*/g, ', ').replace(/\s+/g, ' ').trim().replace(/\.$/, '')
  if (SELLING.test(r)) r = 'not chosen by the editor'
  if (r.length > 80) r = r.slice(0, 77).replace(/\s+\S*$/, '') + '...'
  return r || 'not chosen by the editor'
}

export async function editStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const eligible = ft.candidates.filter((c) => c.eligible)
  const cands = eligible.map((c) => {
    const p = getItem(c.primary)!
    const opening = (readText(getText(c.primary)) || p.content_text || p.summary_text || '').replace(/\s+/g, ' ').slice(0, 600)
    const names = [...new Set([...c.members, ...c.attached].map((m) => ctx.sourceById.get(getItem(m)!.source_id)!.name))]
    const s = c.signals
    // rounded, so a re-run a few hours later asks the same question and reuses the answer
    const hn = s.hnPoints >= 100 ? Math.round(s.hnPoints / 50) * 50 : s.hnPoints >= 10 ? Math.round(s.hnPoints / 10) * 10 : s.hnPoints
    const signals = [`${s.firstPartySources} first-party source${s.firstPartySources === 1 ? '' : 's'}`, hn ? `about ${hn} Hacker News points` : null, s.aggregators ? `${s.aggregators} aggregator${s.aggregators === 1 ? '' : 's'} link to it` : null, c.versions.length > 1 ? `${c.versions.length} releases: ${c.versions.join(', ')}` : null]
      .filter(Boolean)
      .join(', ')
    return { id: c.storyId, title: c.title, sources: names, published: p.published, signals, opening }
  })
  // A stable order (by id, not by score): small score changes between runs must not change the
  // question. The signals carry the rank information.
  cands.sort((a, b) => a.id.localeCompare(b.id))
  const ids = cands.map((c) => c.id)
  const depth = Math.min(ctx.cfg.depth, ids.length)
  const out: EditOut = { picks: [], cuts: {}, model: null, cached: false }
  try {
    const r = await cachedComplete(ctx.writer, 'edit', EDITOR_SYSTEM, editorPrompt(depth, cands), editorSchema(ids), 'edit', ctx.cfg.model)
    out.model = r.model
    out.cached = r.cached
    const seen = new Set<string>()
    for (const p of r.output.picks as { id: string; reason: string }[]) {
      if (!ids.includes(p.id) || seen.has(p.id) || out.picks.length >= depth) continue
      seen.add(p.id)
      out.picks.push({ id: p.id, reason: p.reason })
    }
    for (const c of r.output.cuts as { id: string; why: string }[]) if (ids.includes(c.id) && !seen.has(c.id)) out.cuts[c.id] = cleanReason(c.why)
  } catch (e: any) {
    // The editor failed twice: fall back to rank order so the edition still ships, and say so.
    out.fallback = String(e?.message ?? e).slice(0, 300)
    for (const id of ids.slice(0, depth)) out.picks.push({ id, reason: 'rank order (editor unavailable)' })
  }
  for (const id of ids) if (!out.picks.some((p) => p.id === id) && !out.cuts[id]) out.cuts[id] = 'not chosen by the editor'
  for (const c of ft.candidates.filter((c) => !c.eligible)) out.cuts[c.storyId] = cleanReason(c.reason ?? 'primary text could not be fetched')
  const call = ctx.writer.calls.at(-1)
  return {
    out,
    line: `${out.picks.length} picked from ${ids.length} eligible candidates, ${Object.keys(out.cuts).length} cut${out.cached ? ', cached answer' : call ? `, 1 model call ${(call.ms / 1000).toFixed(0)}s` : ''}${out.fallback ? `; EDITOR FAILED, rank order used: ${out.fallback}` : ''}`,
  }
}
