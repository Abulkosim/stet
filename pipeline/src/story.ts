// From a candidate to what the writer reads, and from the writer's draft to the contract's Story.
import { getItem, type ItemRow } from './items.ts'
import { getText, textRecForDigest, readText, readByDigest, withHeader, publishedForEdition, storeBody, type TextBinding, type Evidence, type TextRec } from './texts.ts'
import type { Source } from './types.ts'
import type { TextRole } from './prompts.ts'
import { subjectsFor, titleNames } from './subjects.ts'
import { metaOf } from './items.ts'
import { isPost, isVideo, sentByYou, itemKind, itemSourceName, isListingOnly } from './kinds.ts'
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
  jointWith?: string[] // F6: the co-signers' copies of a joint statement (item ids)
  itemId: string
  url: string
  role: TextRole // fixed by code
  kind: SourceKind
  sourceId: string
  source: string // the source's display name (untrusted: a feed, an account or a reader chose it)
  credit: string // who said it, as the edition prints it beside a quote from this text
  speaker: string // who says this text's words, decided by code from stored fields (E2); may be page data
  host: string // the page's host
  byline?: string // the page's author line, when it has one (page data)
  site?: string // the page's own site name (og:site_name; page data)
  org?: string // the configured source's organisation (trusted), when the source is a built-in one
  publisher?: string // a configured source's organisation, only when the text is that organisation's own word (no outside byline): trusted
  body: string // header + (possibly cut) text
  chars: number // full fetched length
  truncated: boolean
  digest: string // sha256 of the stored body (data/texts/<digest>.txt)
  file: string
  evidence: Evidence
}

export type BoundCandidate = Candidate & { binding: TextBinding | null }

export class BindingError extends Error {}

const cleanName = (v: unknown, max = 80): string | undefined => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!t || t.length > max || /^https?:/i.test(t) || /[<>{}]/.test(t)) return undefined
  return t
}
/**
 * A page's byline as a name: what an extractor glued after it (Substack's "Dec 4·25 min readShare",
 * a stray " .ai") is cut; one that still carries a date or a reading time is no name.
 */
export function cleanByline(v: unknown): string | undefined {
  let t = cleanName(v)
  if (!t) return undefined
  t = t.replace(/\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s?\d{1,2}(?:,?\s?\d{4})?\s*·.*$/, '').replace(/\s+\.[a-z]{2,6}$/i, '').trim()
  if (!t || /·|\d+\s?min\b|\bShare$|^\[?(submitted|posted|published|updated) on\b/i.test(t)) return undefined
  return t
}
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
const sameName = (a: string, b: string) => a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase())

/**
 * Who says a text's words (E2), from stored fields only: a post's author; for a built-in source,
 * its organisation unless the page's byline names someone else; for any other page, its byline,
 * else its site name, else its host. Host, byline, site and organisation are kept apart.
 */
export function speakerOf(r: ItemRow, src: Source, rec: Pick<TextRec, 'page_byline' | 'page_site'> | null | undefined, url = r.url): { speaker: string; host: string; byline?: string; site?: string; org?: string; ownWord: boolean } {
  const m = metaOf(r)
  const host = hostOf(url)
  if (isPost(r) && m.by) return { speaker: m.name ? `${m.name} (${m.by})` : m.by, host, ownWord: false }
  if (isVideo(r)) return { speaker: cleanName(m.name) ?? src.name, host, ownWord: false }
  const byline = cleanByline(rec?.page_byline) ?? cleanByline(m.byline)
  const site = cleanName(rec?.page_site, 60) ?? (sentByYou(r) ? cleanName(m.name, 60) : undefined)
  const builtIn = !src.added && src.method !== 'inbox' && !sentByYou(r)
  if (builtIn && src.role !== 'aggregator') {
    const outside = !!byline && !sameName(byline, src.org)
    return { speaker: outside ? byline! : src.org, host, ...(byline ? { byline } : {}), ...(site ? { site } : {}), org: src.org, ownWord: !outside }
  }
  if (builtIn) return { speaker: byline ?? src.org, host, ...(byline ? { byline } : {}), ...(site ? { site } : {}), org: src.org, ownWord: false }
  return { speaker: byline ?? site ?? host, host, ...(byline ? { byline } : {}), ...(site ? { site } : {}), ownWord: false }
}

/** The credit printed beside a quote (E7): the byline person, else the organisation, else the site's own name, never a feed's label or a bare host when the page names its site. */
export function creditOf(sp: ReturnType<typeof speakerOf>): string {
  return sp.byline ?? sp.org ?? sp.site ?? sp.speaker
}

/** A story text as the prompts take it. */
export const promptText = (t: StoryText) => ({ label: t.label, role: t.role, kind: t.kind, sourceId: t.sourceId, source: t.source, credit: t.credit, speaker: t.speaker, ...(t.org && !t.publisher ? { siteOf: t.org } : {}), ...(t.publisher ? { publisher: t.publisher } : {}), body: t.body, truncated: t.truncated })

/** A text no claim may cite: a listing (a video), a post X showed cut short, a sent link only listed. */
export function citable(r: ItemRow): boolean {
  if (isListingOnly(r) || isVideo(r)) return false
  if (isPost(r) && metaOf(r).evidence !== 'full') return false
  return true
}

export type PrimaryCut = 'not-transcribed' | 'post-cut-short' | 'post-unread'

/**
 * Why a bound primary cannot lead a story, judged on the text the writer will be given (after
 * truncation to PRIMARY_CAP): a listing is not a text, and a post is a text only whole.
 */
export function primaryProblem(pr: ItemRow, binding: TextBinding): { reason: string; cut: PrimaryCut } | null {
  if (isPost(pr) && metaOf(pr).unread) return { reason: 'the post could not be read', cut: 'post-unread' }
  if (binding.evidence === 'listing' || isListingOnly(pr) || isVideo(pr)) return { reason: 'only a listing was read (not transcribed)', cut: 'not-transcribed' }
  if (isPost(pr) && binding.evidence !== 'full') return { reason: 'the post was read cut short', cut: 'post-cut-short' }
  if (isPost(pr) && binding.chars > PRIMARY_CAP) return { reason: 'the post is longer than the writer is given', cut: 'post-cut-short' }
  return null
}

/**
 * The texts of a story, primary first as T1. T1 is always the body the full-text stage bound to
 * the story (by digest); if that body is gone the story cannot be written or judged.
 * Only citable texts are given: a video's listing and a post read cut short stay links ("also
 * in", the deeper layer), never texts. A post's quoted post is a text of its own, with its own
 * author and permalink, right after the post that quotes it.
 */
export function buildTexts(c: BoundCandidate, ctx: RunCtx): StoryText[] {
  const b = c.binding
  if (!b || b.itemId !== c.primary) throw new BindingError('the primary text is not bound to this story')
  const primaryBody = readByDigest(b.digest)
  if (!primaryBody) throw new BindingError(`the bound primary text ${b.file} is missing or damaged`)
  // the primary is judged again on the body the writer will be given (a resumed run's saved
  // binding is not trusted for it)
  const pr = getItem(c.primary)
  if (!pr) throw new BindingError('the primary item is gone')
  const problem = primaryProblem(pr, { ...b, chars: primaryBody.length })
  if (problem) throw new BindingError(`the primary cannot lead a story: ${problem.reason}`)
  const out: StoryText[] = []
  let total = 0
  const bodies: string[] = []
  const versions = new Set<string>()
  const cosigners = new Set<string>()
  const cosignerItems: string[] = []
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
    const cap = Math.min(isPrimary ? PRIMARY_CAP : OTHER_CAP, TOTAL_CAP - total)
    if (cap < 500) break
    const src = ctx.sourceById.get(r.source_id)!
    // eligibility first: an ineligible text never reserves a version or a body that a good one
    // of the same release would then lose to
    const evidence: Evidence = isPrimary ? b.evidence : ((rec?.evidence as Evidence) ?? 'partial')
    if (!isPrimary && (!citable(r) || evidence === 'listing')) continue
    if (!isPrimary && /\bjoint statement\b/i.test(r.title ?? '') && /\bjoint statement\b/i.test(pr.title ?? '') && src.org && !src.added && src.method !== 'inbox' && src.role !== 'aggregator') {
      cosigners.add(src.org)
      cosignerItems.push(id)
    }
    // A2: a recap, roundup or newsletter is never cited: a claim is cited from the text of the one
    // who made it. The recap stays "also in"; the originals it links are attached (stages/edit.ts)
    if (!isPrimary && src.role === 'aggregator') continue
    const truncated = full.length > cap
    // a post is citable only whole: one that would reach the writer cut is not given at all
    if (!isPrimary && truncated && isPost(r)) continue
    const sig = full.replace(/\s+/g, ' ').slice(0, 400)
    const ver = r.version ? `${r.product}@${r.version}` : null
    if (!isPrimary) {
      if (ver && versions.has(ver)) continue
      if (bodies.some((x) => x.includes(sig) || sig.includes(x.slice(0, 200)))) {
        // the same statement on another organisation's site: a joint statement, signed by both
        if (out[0] && bodies[0] && (bodies[0].includes(sig) || sig.includes(bodies[0].slice(0, 200))) && src.org && !src.added && src.method !== 'inbox' && src.role !== 'aggregator') {
          cosigners.add(src.org)
          cosignerItems.push(id)
        }
        continue
      }
    }
    if (ver) versions.add(ver)
    bodies.push(sig)
    const body = truncated ? full.slice(0, cap).replace(/\s+\S*$/, '') : full
    total += body.length
    const role: TextRole = isPrimary ? 'primary source' : src.role === 'aggregator' || isPost(r) ? 'commentary' : 'also covered by'
    const url = isPrimary ? b.url : rec!.url
    // the byline and site name are the bound body's own: a newer, different body's never serve it
    const headerRec = isPrimary ? (rec && rec.digest === b.digest ? rec : undefined) : rec
    // the byline is the one recorded with this exact body (text_meta), never a later fetch's
    const sp = speakerOf(r, src, isPrimary ? textRecForDigest(id, b.digest) : rec, url)
    out.push({
      label: `T${out.length + 1}`,
      itemId: id,
      url,
      role,
      kind: itemKind(r, src),
      sourceId: src.id,
      source: itemSourceName(r, src),
      credit: isPost(r) || isVideo(r) ? itemSourceName(r, src) : creditOf(sp),
      speaker: sp.speaker,
      host: sp.host,
      ...(sp.byline ? { byline: sp.byline } : {}),
      ...(sp.site ? { site: sp.site } : {}),
      ...(sp.org ? { org: sp.org } : {}),
      ...(sp.ownWord && !isPost(r) && !isVideo(r) ? { publisher: src.org } : {}),
      body: withHeader({ ...r, url }, src, headerRec, body),
      chars: full.length,
      truncated,
      digest,
      file: `${digest}.txt`,
      evidence,
    })
    // the post it quotes: someone else's words, a text of its own, citable only as theirs
    const q = isPost(r) ? metaOf(r).quoted : undefined
    if (q?.text && q.evidence === 'full' && /^@[A-Za-z0-9_]{1,15}$/.test(q.by) && q.text.length <= Math.min(OTHER_CAP, TOTAL_CAP - total)) {
      const credit = q.name ? `${q.name} (${q.by})` : q.by
      const qbody = `Title: ${q.text.replace(/\s+/g, ' ').slice(0, 80)}\nSource: ${credit}, a post on X, quoted by ${metaOf(r).by ?? 'the post above'}\nURL: ${q.url}\n\n${q.text}`
      const stored = storeBody(q.text)
      total += q.text.length
      out.push({ label: `T${out.length + 1}`, itemId: id, url: q.url, role: 'quoted post', kind: 'post', sourceId: src.id, source: credit, credit, speaker: credit, host: 'x.com', body: qbody, chars: q.text.length, truncated: false, digest: stored.digest, file: `${stored.digest}.txt`, evidence: 'full' })
    }
  }
  // a joint statement: credited to every organisation that published it as its own
  if (out[0] && out[0].publisher && cosigners.size) {
    const orgs = [out[0].publisher, ...[...cosigners].filter((o) => o !== out[0].publisher)]
    const joint = orgs.length === 2 ? orgs.join(' and ') : `${orgs.slice(0, -1).join(', ')} and ${orgs.at(-1)}`
    out[0] = { ...out[0], credit: joint, speaker: joint, jointWith: [...new Set(cosignerItems)].filter((x) => cosigners.has(ctx.sourceById.get(getItem(x)?.source_id ?? '')?.org ?? '')) }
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
  // F6: a joint statement is one source, named for its signatories; the co-signer's copy of the
  // same words is not a second source
  const joint = new Set(t1.jointWith ?? [])
  for (const id of [...c.members, ...c.attached]) {
    const r = getItem(id)
    if (!r || r.id === primary.id || r.url === c.binding.url || joint.has(r.id)) continue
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
  // a quoted post given to the writer is a source of its own, with its own author and permalink
  for (const t of texts) {
    if (t.role !== 'quoted post' || alsoIn.some((a) => a.url === t.url)) continue
    const by = metaOf(getItem(t.itemId) ?? ({ meta: null } as any)).by
    alsoIn.push({ name: t.credit, kind: 'post', url: t.url, ...(by ? { note: `quoted by ${by}` } : {}) })
  }
  // the quote: whole source sentences in the source's own characters, from the text code found
  // them in; dropped when code cannot find them (never the story)
  const rq = storyQuote(d, Object.fromEntries(texts.map((t) => [t.label, t.body]))).quote
  const qt = rq ? texts.find((t) => t.label === rq.label) : undefined
  // the credit printed beside the quote is derived from the text the passage was found in: a
  // post's author, the quoted post's own author, a source's name; never the place it came through
  const quote = rq && qt ? { text: rq.text, source: qt.credit } : undefined
  const s = c.signals
  return {
    id: c.storyId,
    // the writer answers a topic id; the edition prints the reader's name for it
    topic: /^t\d+$/.test(d.topic) ? (ctx.topics[Number(d.topic.slice(1)) - 1]?.name ?? d.topic) : d.topic,
    headline: d.headline,
    delta: d.delta,
    why: d.why,
    whatChanged: d.whatChanged,
    details: d.details,
    ...(quote ? { quote } : {}),
    // the link is the URL whose body was read and bound, never another
    primary: { ...sourceRef(primary, ctx, undefined, c.binding.url), ...(joint.size ? { name: t1.credit } : {}) },
    alsoIn,
    ...(s.hnPoints > 0 && s.hnUrl ? { discussion: { points: s.hnPoints, comments: s.hnComments, url: s.hnUrl } } : {}),
    evidence: evidenceFor(t1),
    readMinutes: Math.max(1, Math.round((t1.chars ?? 0) / CHARS_PER_MINUTE)),
  }
}
