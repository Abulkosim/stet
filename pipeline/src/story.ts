// From a candidate to what the writer reads, and from the writer's draft to the contract's Story.
import { getItem, type ItemRow } from './items.ts'
import { getText, readText, withHeader } from './texts.ts'
import { subjectsFor } from './subjects.ts'
import type { RunCtx } from './run.ts'
import type { Candidate } from './stages/rank.ts'
import { norm, type StoryDraft } from './stages/judge.ts'
import type { SourceRef, Story, SourceKind } from '../../shared/edition.ts'

export const PRIMARY_CAP = 24000
export const OTHER_CAP = 6000
export const TOTAL_CAP = 45000
export const CHARS_PER_MINUTE = 1200 // about 240 words a minute

export interface StoryText {
  label: string
  itemId: string
  url: string
  role: string // shown to the writer: "primary, OpenAI news (blog)"
  body: string // header + (possibly cut) text
  chars: number // full fetched length
  truncated: boolean
}

export function buildTexts(c: Candidate, ctx: RunCtx): StoryText[] {
  const out: StoryText[] = []
  let total = 0
  const bodies: string[] = []
  const versions = new Set<string>()
  const ids = [c.primary, ...c.members.filter((m) => m !== c.primary), ...c.attached.slice(0, 2)]
  for (const id of ids) {
    const r = getItem(id)
    if (!r) continue
    const rec = getText(id)
    const full = readText(rec)
    if (!full) continue
    // the same notes reach us two or three times (a GitHub release, the docs changelog, the repo
    // CHANGELOG.md): one text per version, and no text that repeats another
    const sig = full.replace(/\s+/g, ' ').slice(0, 400)
    const ver = r.version ? `${r.product}@${r.version}` : null
    if (ver && versions.has(ver)) continue
    if (bodies.some((b) => b.includes(sig) || sig.includes(b.slice(0, 200)))) continue
    if (ver) versions.add(ver)
    bodies.push(sig)
    const isPrimary = id === c.primary
    const cap = Math.min(isPrimary ? PRIMARY_CAP : OTHER_CAP, TOTAL_CAP - total)
    if (cap < 500) break
    const src = ctx.sourceById.get(r.source_id)!
    const truncated = full.length > cap
    const body = truncated ? full.slice(0, cap).replace(/\s+\S*$/, '') : full
    total += body.length
    const role = `${isPrimary ? 'primary source' : src.role === 'aggregator' ? 'commentary' : 'also covered by'}, ${src.name} (${src.kind})`
    out.push({ label: `T${out.length + 1}`, itemId: id, url: r.url, role, body: withHeader(r, src, rec, body), chars: full.length, truncated })
  }
  return out
}

export function subjectsForCandidate(c: Candidate, ctx: RunCtx): string[] {
  const rows = c.members.map((m) => getItem(m)!).filter(Boolean)
  // names in the primary title, and in the first sentence of the primary text ("Qwen4-35B-A3B by
  // the Alibaba Qwen Team is out on Hugging Face!") so the maker, not the host, can lead
  const first = readText(getText(c.primary)).replace(/\s+/g, ' ').slice(0, 300).split(/(?<=[.!?])\s/)[0] ?? ''
  const out = subjectsFor(rows.map((r) => ({ source: ctx.sourceById.get(r.source_id)!, title: r.title })), getItem(c.primary)!.title)
  for (const n of subjectsFor([], first)) if (!out.includes(n)) out.push(n)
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

export function sourceRef(r: ItemRow, ctx: RunCtx, note?: string): SourceRef {
  const src = ctx.sourceById.get(r.source_id)!
  return { name: src.name, kind: src.kind as SourceKind, url: r.url, ...(r.published ? { published: r.published } : {}), ...(note ? { note } : {}) }
}

export function assembleStory(d: StoryDraft, c: Candidate, texts: StoryText[], ctx: RunCtx): Story {
  const primary = getItem(c.primary)!
  // one reference per source; a release train lists its other versions in the note
  const bySource = new Map<string, ItemRow[]>()
  for (const id of [...c.members, ...c.attached]) {
    const r = getItem(id)
    if (!r || r.url === primary.url) continue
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
  // the quote's source is the text it was found in
  let quote = d.quote?.text ? { ...d.quote } : undefined
  if (quote) {
    const q = norm(quote.text)
    const t = texts.find((x) => norm(x.body).includes(q))
    if (t) quote.source = ctx.sourceById.get(getItem(t.itemId)!.source_id)!.name
  }
  const t1 = texts.find((t) => t.itemId === c.primary)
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
    primary: sourceRef(primary, ctx),
    alsoIn,
    ...(s.hnPoints > 0 && s.hnUrl ? { discussion: { points: s.hnPoints, comments: s.hnComments, url: s.hnUrl } } : {}),
    evidence: t1?.truncated ? 'partial' : 'full',
    readMinutes: Math.max(1, Math.round((t1?.chars ?? 0) / CHARS_PER_MINUTE)),
  }
}

/** The writer's JSON to a draft: an empty quote means none. */
export function toDraft(o: any): StoryDraft {
  return {
    topic: o.topic,
    headline: (o.headline ?? '').trim(),
    delta: o.delta,
    whatChanged: (o.whatChanged ?? '').trim(),
    why: (o.why ?? '').trim(),
    details: (o.details ?? []).map((x: string) => x.trim()).filter(Boolean),
    quote: o.quote?.text?.trim() ? { text: o.quote.text.trim(), source: o.quote.source?.trim() || 'source' } : null,
    claims: (o.claims ?? []).map((c: any) => ({ ...c, advice: !!c.advice })),
  }
}
