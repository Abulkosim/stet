// Stage 6, full text. The primary text of each candidate and the texts of the other sources in
// its cluster, stored under data/texts/. A candidate whose primary text cannot be fetched
// cannot become a story. If the chosen primary fails, another first-party member whose text
// was fetched takes its place.
import { getItem } from '../items.ts'
import { isPost, isListingOnly, isVideo } from '../kinds.ts'
import { citable, PRIMARY_CAP } from '../story.ts'
import type { ItemRow } from '../items.ts'
import { ensureText, bindingOf, type TextRec, type TextBinding } from '../texts.ts'
import { loadStage, type RunCtx } from '../run.ts'
import { choosePrimary, type RankOut, type Candidate } from './rank.ts'

export const MIN_PRIMARY_CHARS = 150

export interface FullTextOut {
  candidates: (Candidate & { eligible: boolean; reason?: string; shortText?: boolean; cut?: 'not-transcribed' | 'post-cut-short'; binding: TextBinding | null; texts: Record<string, { ok: boolean; chars: number; method: string | null; reason: string | null }> })[]
  fetched: number
  failed: number
}

export type PrimaryCut = 'not-transcribed' | 'post-cut-short'

/**
 * Why a bound primary cannot lead a story, judged on the text the writer will be given (after
 * truncation to PRIMARY_CAP): a listing is not a text, and a post is a text only whole.
 */
export function primaryProblem(pr: ItemRow, binding: TextBinding): { reason: string; cut: PrimaryCut } | null {
  if (binding.evidence === 'listing' || isListingOnly(pr) || isVideo(pr)) return { reason: 'only a listing was read (not transcribed)', cut: 'not-transcribed' }
  if (isPost(pr) && binding.evidence !== 'full') return { reason: 'the post was read cut short', cut: 'post-cut-short' }
  if (isPost(pr) && binding.chars > PRIMARY_CAP) return { reason: 'the post is longer than the writer is given', cut: 'post-cut-short' }
  return null
}

export async function fulltextStage(ctx: RunCtx) {
  const rank = loadStage<RankOut>(ctx, 'rank')
  let fetched = 0
  let failed = 0
  const out: FullTextOut = { candidates: [], fetched: 0, failed: 0 }
  for (const c of rank.candidates) {
    const ids = [...c.members, ...c.attached.slice(0, 2)]
    const recs: Record<string, TextRec> = {}
    await Promise.all(
      ids.map(async (id) => {
        const r = getItem(id)!
        recs[id] = await ensureText(r, ctx.sourceById.get(r.source_id)!, ctx.now)
        if (recs[id].ok) fetched++
        else failed++
      }),
    )
    let primary = c.primary
    let reason: string | undefined
    if (!(recs[primary]?.ok && recs[primary].chars >= MIN_PRIMARY_CHARS)) {
      // only a text that could be cited can lead: never a video's listing or a post read cut short
      const okRows = c.members.filter((m) => recs[m]?.ok && recs[m].chars >= MIN_PRIMARY_CHARS && ctx.sourceById.get(getItem(m)!.source_id)!.role !== 'aggregator' && citable(getItem(m)!) && recs[m].evidence !== 'listing').map((m) => getItem(m)!)
      if (okRows.length) primary = choosePrimary(okRows, ctx.sourceById).id
      else reason = recs[primary]?.ok ? `primary text too short (${recs[primary].chars} chars)` : `primary text could not be fetched (${recs[primary]?.reason ?? 'unknown'})`
    }
    // the story's primary link, evidence and text are bound together here and checked again at
    // write, judge and publish time: item id, URL, extraction method, body digest
    let binding = reason ? null : bindingOf(recs[primary])
    if (!reason && !binding) reason = 'primary text could not be fetched (no stored body)'
    // a video's listing is never a story's text; a post is one only when its whole text was read
    let cut: PrimaryCut | undefined
    if (!reason && binding) {
      const e = primaryProblem(getItem(primary)!, binding)
      if (e) {
        ;({ reason, cut } = e)
        binding = null
      }
    }
    out.candidates.push({
      ...c,
      primary,
      members: [primary, ...c.members.filter((m) => m !== primary)],
      eligible: !reason,
      reason,
      ...(reason?.startsWith('primary text too short') ? { shortText: true } : {}),
      ...(cut ? { cut } : {}),
      binding,
      texts: Object.fromEntries(Object.entries(recs).map(([k, v]) => [k, { ok: !!v.ok, chars: v.chars, method: v.method, reason: v.reason }])),
    })
  }
  out.fetched = fetched
  out.failed = failed
  const eligible = out.candidates.filter((c) => c.eligible).length
  return { out, line: `${fetched} texts ok, ${failed} failed; ${eligible}/${out.candidates.length} candidates have their primary text` }
}
