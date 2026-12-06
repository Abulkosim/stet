// From a candidate to what the writer reads, and from the writer's draft to the contract's Story.
import { getItem, type ItemRow } from './items.ts'
import { getText, readText, readByDigest, withHeader, publishedForEdition, type TextBinding, type Evidence } from './texts.ts'
import { subjectsFor, titleNames } from './subjects.ts'
import { metaOf } from './items.ts'
import { isPost, isVideo, sentByYou, itemKind, itemSourceName, promptSourceName } from './kinds.ts'
import { NOT_TRANSCRIBED } from './youtube.ts'
import type { RunCtx } from './run.ts'
import type { Candidate } from './stages/rank.ts'
import { storyQuote, type StoryDraft } from './stages/judge.ts'
import type { SourceRef, Story, SourceKind } from '../../shared/edition.ts'

export const PRIMARY_CAP = 24000
export const OTHER_CAP = 6000
export const TOTAL_CAP = 45000
export const CHARS_PER_MINUTE = 1200 // about 240 words a minute

export interface StoryText {
  label: string
  itemId: string
  url: string
  role: string // shown to the writer: "primary source, OpenAI news (blog)"
  body: string // header + (possibly cut) text
  chars: number // full fetched length
  truncated: boolean
  digest: string // sha256 of the stored body (data/texts/<digest>.txt)
  file: string
  evidence: Evidence
}

export type BoundCandidate = Candidate & { binding: TextBinding | null }

export class BindingError extends Error {}

/**
 * The texts of a story, primary first as T1. T1 is always the body the full-text stage bound to
 * the story (by digest); if that body is gone the story cannot be written or judged.
 */
export function buildTexts(c: BoundCandidate, ctx: RunCtx): StoryText[] {
  const b = c.binding
  if (!b || b.itemId !== c.primary) throw new BindingError('the primary text is not bound to this story')
  const primaryBody = readByDigest(b.digest)
  if (!primaryBody) throw new BindingError(`the bound primary text ${b.file} is missing or damaged`)
  const out: StoryText[] = []
  let total = 0
  const bodies: string[] = []
  const versions = new Set<string>()
  const ids = [c.primary, ...c.members.filter((m) => m !== c.primary), ...c.attached.slice(0, 2)]
  for (const id of ids) {
    const r = getItem(id)
    if (!r) {
      if (id === c.primary) throw new BindingError('the primary item is gone')
      continue
    }
    const isPrimary = id === c.primary
    const rec = getText(id)
    const full = isPrimary ? primaryBody : readText(rec)
    const digest = isPrimary ? b.digest : rec?.digest
    if (!full || !digest) continue
    // the same notes reach us two or three times (a GitHub release, the docs changelog, the repo
    // CHANGELOG.md): one text per version, and no text that repeats another
    const sig = full.replace(/\s+/g, ' ').slice(0, 400)
    const ver = r.version ? `${r.product}@${r.version}` : null
    if (!isPrimary) {
      if (ver && versions.has(ver)) continue
      if (bodies.some((x) => x.includes(sig) || sig.includes(x.slice(0, 200)))) continue
    }
    if (ver) versions.add(ver)
    bodies.push(sig)
    const cap = Math.min(isPrimary ? PRIMARY_CAP : OTHER_CAP, TOTAL_CAP - total)
    if (cap < 500) break
    const src = ctx.sourceById.get(r.source_id)!
    const truncated = full.length > cap
    const body = truncated ? full.slice(0, cap).replace(/\s+\S*$/, '') : full
    total += body.length
    const role = `${isPrimary ? 'primary source' : src.role === 'aggregator' || isPost(r) || isVideo(r) ? 'commentary' : 'also covered by'}, ${promptSourceName(r, src)} (${itemKind(r, src)})`
    const url = isPrimary ? b.url : rec!.url
    const headerRec = isPrimary ? (rec && rec.digest === b.digest ? rec : undefined) : rec
    out.push({
      label: `T${out.length + 1}`,
      itemId: id,
      url,
      role,
      body: withHeader({ ...r, url }, src, headerRec, body),
      chars: full.length,
      truncated,
      digest,
      file: `${digest}.txt`,
      evidence: isPrimary ? b.evidence : ((rec?.evidence as Evidence) ?? 'partial'),
    })
  }
  return out
}

/** Names the delta may open with: the organisation and product of the cluster's own sources. */
export function subjectsForCandidate(c: Candidate, ctx: RunCtx): string[] {
  const rows = [...new Set([c.primary, ...c.members])].map((m) => getItem(m)!).filter(Boolean)
  const primary = getItem(c.primary)
  // a post is only its author's word: the story names the author by handle, and only that
  if (primary && isPost(primary)) {
    const by = metaOf(primary).by
    return by && /^@[A-Za-z0-9_]{1,15}$/.test(by) ? [by] : []
  }
  // posts, videos and sent links say nothing about who a story is about: their sources are not names
  const named = rows.filter((r) => !isPost(r) && !isVideo(r) && !sentByYou(r))
  const out = subjectsFor(named.map((r) => ({ source: ctx.sourceById.get(r.source_id)! })))
  // a sent article that leads its story: the names in its own title
  // (a page's title is untrusted: only short plain names, which cannot carry an instruction)
  if (primary && sentByYou(primary) && !out.length) out.push(...titleNames(primary.title).filter((n) => /^[A-Za-z0-9][A-Za-z0-9 .+-]{1,29}$/.test(n) && n.split(' ').length <= 3).slice(0, 6))
  return out
}

function noteFor(r: ItemRow, ctx: RunCtx, c: Candidate): string | undefined {
  const src = ctx.sourceById.get(r.source_id)!
  if (src.role === 'aggregator' || c.attached.includes(r.id)) return 'links to this story'
  const primary = getItem(c.primary)!
  if (r.version && r.version !== primary.version) return `${src.productName ?? r.product} ${r.version}`
  if (r.version) return src.kind === 'release' ? 'release notes' : 'changelog entry'
  return undefined
}

export function sourceRef(r: ItemRow, ctx: RunCtx, note?: string, url = r.url): SourceRef {
  const src = ctx.sourceById.get(r.source_id)!
  const published = publishedForEdition(r.published, r.date_precision)
  // a video says it was not transcribed; a sent link says so
  const m = metaOf(r)
  const notes = [note, isVideo(r) ? NOT_TRANSCRIBED : null, m.sentByYou ? 'sent by you' : null].filter((x): x is string => !!x)
  const n = [...new Set(notes)].join('; ')
  return { name: itemSourceName(r, src), kind: itemKind(r, src), url, ...(published ? { published } : {}), ...(n ? { note: n } : {}) }
}

/** Evidence the edition may claim: the bound primary's, and never "full" for a text cut short. */
export function evidenceFor(t1: StoryText | undefined): Evidence {
  if (!t1) return 'listing'
  if (t1.evidence === 'listing') return 'listing'
  if (t1.truncated || t1.evidence === 'partial') return 'partial'
  return 'full'
}

export function assembleStory(d: StoryDraft, c: BoundCandidate, texts: StoryText[], ctx: RunCtx): Story {
  const primary = getItem(c.primary)!
  const t1 = texts[0]
  if (!t1 || t1.itemId !== c.primary || !c.binding || t1.digest !== c.binding.digest) throw new BindingError('T1 is not the bound primary text')
  // one reference per source; a release train lists its other versions in the note
  const bySource = new Map<string, ItemRow[]>()
  for (const id of [...c.members, ...c.attached]) {
    const r = getItem(id)
    if (!r || r.id === primary.id || r.url === c.binding.url) continue
    bySource.set(r.source_id, [...(bySource.get(r.source_id) ?? []), r])
  }
  const alsoIn: SourceRef[] = []
  for (const [sid, rows] of bySource) {
    const first = rows[0]
    let note = noteFor(first, ctx, c)
    const others = rows.slice(1).map((r) => r.version).filter(Boolean)
    if (others.length) note = `${note ? note + '; ' : ''}also ${others.join(', ')}`
    if (sid === primary.source_id && !first.version) continue
    alsoIn.push(sourceRef(first, ctx, note))
  }
  // the quote: whole source sentences in the source's own characters, from the text code found
  // them in; dropped when code cannot find them (never the story)
  const rq = storyQuote(d, Object.fromEntries(texts.map((t) => [t.label, t.body]))).quote
  const qt = rq ? texts.find((t) => t.label === rq.label) : undefined
  const quote = rq && qt ? { text: rq.text, source: ctx.sourceById.get(getItem(qt.itemId)!.source_id)!.name } : undefined
  const s = c.signals
  return {
    id: c.storyId,
    topic: d.topic,
    headline: d.headline,
    delta: d.delta,
    why: d.why,
    whatChanged: d.whatChanged,
    details: d.details,
    ...(quote ? { quote } : {}),
    // the link is the URL whose body was read and bound, never another
    primary: sourceRef(primary, ctx, undefined, c.binding.url),
    alsoIn,
    ...(s.hnPoints > 0 && s.hnUrl ? { discussion: { points: s.hnPoints, comments: s.hnComments, url: s.hnUrl } } : {}),
    evidence: evidenceFor(t1),
    readMinutes: Math.max(1, Math.round((t1.chars ?? 0) / CHARS_PER_MINUTE)),
  }
}
