// Stage 10, verify. After the code judge, an entailment verifier: one model call per story,
// through the same Writer interface as the writer but with its own system prompt and its own
// model (config/edition.json verifierModel). Its only job is to break the story: for every
// sentence and its snippet (the complete old reading of a "changed" edit included) it answers
// supported, contradicted or not_stated, seeing the source texts but not the writer's prompt or
// reasoning. It also sees the quote with the passage around it, and answers whether the first
// sentence of why explains the headline's change.
// Its answer must hold exactly the expected numbers, each once with a reason, and the why answer;
// anything else fails the story closed and is not cached. Any sentence not "supported", or a "no"
// for why, fails the story; the writer gets one rewrite with those failures as typed codes, the
// rewrite must pass the code judge and the verifier again, and otherwise the story is cut as
// "could not verify". A quote the verifier does not support is dropped; the story stays.
import { cachedComplete, type Evidence } from '../modelCache.ts'
import { VERIFIER_SYSTEM, WRITER_SYSTEM, WRITER_SYSTEM_EARLIER, verifierPrompt, verifierSchema, verifierAnswerProblems, retryPrompt, headlineWhyPrompt, headlineWhySchema, type Verdict, type VerifierSentence, NEUTRAL_CUT } from '../prompts.ts'
import { assembleStory, BindingError, promptText } from '../story.ts'
import { judge, clip, toDraft, FACTUAL_CODES, inHeadlineOrWhy, touchesDelta, normaliseSegments, type JudgeResult, type StoryDraft, type TypedFailure, type Field } from './judge.ts'
import { storyInputs, writeOnce, writeStory, type StoryInputs } from './write.ts'
import { judgeOne, type JudgedStory } from './judgeStage.ts'
import { deltaText } from '../../../shared/edition.ts'
import { getItem } from '../items.ts'
import { readByDigest } from '../texts.ts'
import { itemKind } from '../kinds.ts'
import { withMerged, type EditOut } from './edit.ts'
import type { BoundCandidate } from '../story.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { FullTextOut } from './fulltext.ts'
import type { JudgeOut } from './judgeStage.ts'
import type { Writer } from '../writer/writer.ts'
import type { Story } from '../../../shared/edition.ts'

export interface SentenceVerdict {
  i: number
  field: string
  n?: number
  sentence: string
  cites: string
  verdict: Verdict
  reason: string
}
export interface VerifyRound {
  verdicts: SentenceVerdict[] // the story's sentences
  quote: SentenceVerdict | null // the quote, read against its context
  whyExplainsHeadline: { verdict: 'yes' | 'no'; reason: string } | null
  whyAddsToHeadline?: { verdict: 'yes' | 'no'; reason: string } | null
  headlineReadsCleanly?: { verdict: 'yes' | 'no'; reason: string } | null
  headlineConsistent?: { verdict: 'yes' | 'no'; reason: string } | null
  whyIsConsequence?: { verdict: 'yes' | 'no'; reason: string } | null
  pass: boolean // every sentence supported, and why explains the headline and adds to it
  model: string | null
  cached: boolean
  ms: number
  evidence?: Evidence // the exact system prompt and message the verifier saw
  error?: string
}
export interface EditorialRound {
  failures: TypedFailure[] // what this rewrite was asked to fix
  model: string | null
  cached: boolean
  evidence?: Evidence
  headline: string
  why: string
  result: 'pass' | 'fact' | 'writing' | 'error'
  error?: string
}
export interface VerifiedStory {
  storyId: string
  pass: boolean
  reason: 'verified' | 'could not verify' | 'failed the writing check' | 'source unavailable' | 'folded into another story' | 'swapped out'
  // the trim reason when not published, said only as far as it is known (E8)
  cutCode?: 'unverified' | 'writing-check' | 'source-unavailable' | 'check-failed' | 'duplicate' | 'too-small'
  duplicateOf?: string // folded into this story (E1)
  brief?: { result: 'pass' | 'fact' | 'writing' | 'error'; model: string | null; cached: boolean; evidence?: Evidence; error?: string } // the short form tried after the rewrites failed (E4)
  failures?: TypedFailure[] // what the story failed last, when cut
  rounds: VerifyRound[]
  editorial?: EditorialRound[] // the headline-and-why rewrites
  refill?: { replaces: string } // a candidate written in place of a cut pick
  written?: Pick<JudgedStory, 'attempts' | 'texts' | 'subjects'> // for a refill: what the judge stage records for a pick
  rewrite: { failures: string[]; codes?: TypedFailure[]; codePass: boolean; model: string | null; evidence?: Evidence; error?: string } | null
  draft: StoryDraft | null
  story: Story | null
  result: JudgeResult | null
  quoteDropped?: string
}
export interface VerifyOut {
  model: string
  stories: VerifiedStory[] // picks in edit order, then refills in the order written
  calls: number // verifier calls
  writerCalls?: number // rewrites and refills
  refills?: { storyId: string; replaces: string; published: boolean }[]
  folds?: { storyId: string; into: string; why: string }[] // E1: two stories about one subject
  secondLook?: { lowest: string; tried: string | null; published: boolean; why: string } // E10
  order?: string[] // E3: the published stories in reading order, decided on what survived
}

/** Ask the verifier about one judged draft. An answer that breaks its contract fails closed. */
export async function verifyDraft(verifier: Writer, model: string, result: JudgeResult, inp: Pick<StoryInputs, 'texts'> & { posts?: boolean }, label: string): Promise<VerifyRound> {
  const t0 = performance.now()
  const sents: VerifierSentence[] = result.sentences.map((s) => ({ i: s.i, field: s.field, sentence: s.sentence, snippet: s.snippet, cites: s.text, notes: s.flags }))
  const qi = result.sentences.length
  if (result.quote) sents.push({ i: qi, field: 'quote', sentence: result.quote.text, snippet: '', cites: result.quote.label, notes: [], context: result.quote.context })
  const prompt = verifierPrompt(sents, inp.texts.map(promptText), !!inp.posts)
  const expected = sents.map((s) => s.i)
  try {
    const r = await cachedComplete(verifier, 'verify', VERIFIER_SYSTEM, prompt, verifierSchema(), label, model, (o) => verifierAnswerProblems(o, expected))
    const got = new Map<number, { verdict: Verdict; reason: string }>((r.output.verdicts as any[]).map((v) => [v.i, { verdict: v.verdict, reason: String(v.reason).trim().slice(0, 300) }]))
    const nOf = new Map(result.sentences.map((s) => [s.i, s.n]))
    const all: SentenceVerdict[] = sents.map((s) => ({ i: s.i, field: s.field, n: nOf.get(s.i), sentence: s.sentence, cites: s.cites, ...got.get(s.i)! }))
    const verdicts = all.filter((v) => v.field !== 'quote')
    const quote = all.find((v) => v.field === 'quote') ?? null
    const yn = (w: any) => ({ verdict: w.verdict as 'yes' | 'no', reason: String(w.reason).trim().slice(0, 300) })
    const why = yn(r.output.why_explains_headline)
    const adds = yn(r.output.why_adds_to_headline)
    const reads = yn(r.output.headline_reads_cleanly)
    const consistent = yn(r.output.headline_consistent_with_body)
    const consequence = yn(r.output.why_is_consequence)
    return { verdicts, quote, whyExplainsHeadline: why, whyAddsToHeadline: adds, headlineReadsCleanly: reads, headlineConsistent: consistent, whyIsConsequence: consequence, pass: verdicts.every((v) => v.verdict === 'supported') && [why, adds, reads, consistent, consequence].every((x) => x.verdict === 'yes'), model: r.model, cached: r.cached, ms: Math.round(performance.now() - t0), evidence: r.evidence }
  } catch (e: any) {
    return { verdicts: [], quote: null, whyExplainsHeadline: null, pass: false, model: null, cached: false, ms: Math.round(performance.now() - t0), error: `verifier-${String(e?.code ?? 'error').replace(/[^\w-]/g, '')}` }
  }
}

/** The verifier's failures, for people (provenance, logs). */
export function verdictFailures(round: VerifyRound): string[] {
  if (round.error) return [`the verifier could not answer (${round.error})`]
  const out = round.verdicts.filter((v) => v.verdict !== 'supported').map((v) => `${v.verdict === 'contradicted' ? 'contradicted by' : 'not stated in'} ${v.cites || 'the texts'}: ${v.field} "${clip(v.sentence, 120)}" (${clip(v.reason, 120)})`)
  if (round.whyExplainsHeadline?.verdict === 'no') out.push(`the first sentence of why does not explain the headline (${clip(round.whyExplainsHeadline.reason, 120)})`)
  if (round.whyAddsToHeadline?.verdict === 'no') out.push(`the first sentence of why adds nothing to the headline (${clip(round.whyAddsToHeadline.reason, 120)})`)
  if (round.headlineReadsCleanly?.verdict === 'no') out.push(`the headline or delta does not read cleanly (${clip(round.headlineReadsCleanly.reason, 120)})`)
  if (round.headlineConsistent?.verdict === 'no') out.push(`the headline or delta disagrees with the body (${clip(round.headlineConsistent.reason, 120)})`)
  if (round.whyIsConsequence?.verdict === 'no') out.push(`why does not state a consequence (${clip(round.whyIsConsequence.reason, 120)})`)
  return out
}

/** The verifier's failures as a retry sees them: codes, field and sentence number; its words only as untrusted detail. */
export function verdictCodes(round: VerifyRound): TypedFailure[] {
  const out: TypedFailure[] = round.verdicts
    .filter((v) => v.verdict !== 'supported')
    .map((v) => ({ code: v.verdict === 'contradicted' ? 'contradicted' : 'not-stated', field: v.field as Field, ...(v.n ? { n: v.n } : {}), untrusted: v.reason.slice(0, 200) }))
  if (round.whyExplainsHeadline?.verdict === 'no') out.push({ code: 'why-off-headline', field: 'why', n: 1, untrusted: round.whyExplainsHeadline.reason.slice(0, 200) })
  if (round.whyAddsToHeadline?.verdict === 'no') out.push({ code: 'why-restates-headline', field: 'why', n: 1, untrusted: round.whyAddsToHeadline.reason.slice(0, 200) })
  // the delta is the line the reader sees first; the loop then rewrites headline, delta and why
  if (round.headlineReadsCleanly?.verdict === 'no') out.push({ code: 'headline-unclear', field: 'delta', untrusted: round.headlineReadsCleanly.reason.slice(0, 200) })
  if (round.headlineConsistent?.verdict === 'no') out.push({ code: 'headline-inconsistent', field: 'delta', untrusted: round.headlineConsistent.reason.slice(0, 200) })
  if (round.whyIsConsequence?.verdict === 'no') out.push({ code: 'why_is_consequence', field: 'why', untrusted: round.whyIsConsequence.reason.slice(0, 200) })
  return out
}

/** The story as published after verification: a quote the verifier did not support is dropped. */
function withVerifiedQuote(v: VerifiedStory, round: VerifyRound) {
  if (!v.story?.quote) return
  if (round.quote?.verdict !== 'supported') {
    const { quote: _q, ...rest } = v.story
    v.story = rest as Story
    v.quoteDropped = round.quote ? `verifier: ${round.quote.verdict}` : 'not verified'
  }
}

type Check = { draft: StoryDraft; story: Story; result: JudgeResult; round: VerifyRound | null; kind: 'pass' | 'fact' | 'writing'; codes: TypedFailure[] }

/** The code judge, then (when it passes) the verifier: one verdict on a draft. */
async function check(ctx: RunCtx, c: BoundCandidate, inp: StoryInputs, draft: StoryDraft, label: string, out: VerifyOut, v: VerifiedStory): Promise<Check> {
  const story = assembleStory(draft, c, inp.texts, ctx)
  const result = judge(structuredClone(draft), story, inp.jctx)
  if (!result.codePass) return { draft, story, result, round: null, kind: result.codes.some((x) => FACTUAL_CODES.has(x.code)) ? 'fact' : 'writing', codes: result.codes }
  const round = await verifyDraft(ctx.verifier, ctx.cfg.verifierModel, result, inp, label)
  if (!round.cached) out.calls++
  v.rounds.push(round)
  if (round.error) return { draft, story, result, round, kind: 'fact', codes: [] }
  const codes = verdictCodes(round)
  const fact = codes.filter((x) => FACTUAL_CODES.has(x.code))
  if (fact.length) return { draft, story, result, round, kind: 'fact', codes }
  if (codes.length) return { draft, story, result, round, kind: 'writing', codes }
  const cleared = judge(structuredClone(draft), story, inp.jctx, new Set(round.verdicts.map((x) => x.i)))
  return { draft, story, result: cleared, round, kind: cleared.pass ? 'pass' : 'fact', codes: cleared.codes }
}

/** The headline and why from the editorial rewrite, around the unchanged body. */
export function withHeadlineWhy(d: StoryDraft, o: any): StoryDraft {
  const delta = o?.delta && Array.isArray(o.delta.segments) ? { kind: o.delta.kind, segments: normaliseSegments(o.delta.segments) } : null
  const fields = new Set(delta ? ['headline', 'delta', 'deltaOld', 'why'] : ['headline', 'why'])
  const claims = (Array.isArray(o?.claims) ? o.claims : [])
    .filter((x: any) => fields.has(x?.field))
    .map((x: any) => ({ field: x.field, sentence: String(x.sentence ?? ''), snippet: String(x.snippet ?? ''), text: String(x.text ?? '') }))
  return { ...d, headline: String(o?.headline ?? '').trim(), why: String(o?.why ?? '').trim(), ...(delta ? { delta } : {}), claims: [...d.claims.filter((x) => !fields.has(x.field)), ...claims] }
}

/**
 * Take one written story to its verdict: the verifier, one full rewrite for a failure of fact the
 * verifier found, then up to three headline-and-why rewrites for writing failures there.
 */
export async function settleStory(ctx: RunCtx, c: BoundCandidate, inp: StoryInputs, j: Pick<JudgedStory, 'draft' | 'codePass' | 'result'>, v: VerifiedStory, out: VerifyOut) {
  if (!j.draft) {
    v.cutCode = 'unverified'
    return
  }
  let s = await check(ctx, c, inp, j.draft, `verify ${c.storyId}`, out, v)
  // a failure of fact the verifier found: one full rewrite (the write stage already gave the code judge's)
  if (s.kind === 'fact' && s.round && !s.round.error) {
    try {
      const w = await writeOnce(ctx, c, inp, retryPrompt(inp.base, s.draft, s.codes), `write ${c.storyId} (rewrite after verifier)`)
      if (!w.cached) out.writerCalls = (out.writerCalls ?? 0) + 1
      v.rewrite = { failures: w.attempt.failures, codes: w.attempt.codes, codePass: w.attempt.failures.length === 0, model: w.attempt.model, evidence: w.attempt.evidence }
      if (w.attempt.draft) s = await check(ctx, c, inp, w.attempt.draft, `verify ${c.storyId} (after rewrite)`, out, v)
    } catch (e: any) {
      v.rewrite = { failures: [], codePass: false, model: null, error: `writer-${e?.code ?? 'error'}` }
    }
  }
  // writing failures in the headline or why: up to three rewrites of those two fields
  if (s.kind === 'writing' && inHeadlineOrWhy(s.codes)) {
    v.editorial = []
    for (let k = 0; k < 3 && s.kind !== 'pass' && inHeadlineOrWhy(s.codes); k++) {
      const asked = s.codes
      const withDelta = touchesDelta(asked)
      const shown = withDelta ? s.draft.delta.segments.map((g) => (g.t === 'del' ? `{-${g.s}-}` : g.t === 'ins' ? `{+${g.s}+}` : g.s)).join('') : deltaText(s.draft.delta)
      const prompt = headlineWhyPrompt(inp.base, { headline: s.draft.headline, delta: shown, whatChanged: s.draft.whatChanged, why: s.draft.why, details: s.draft.details }, asked, withDelta)
      try {
        const r = await cachedComplete(ctx.writer, 'write', WRITER_SYSTEM, prompt, headlineWhySchema(withDelta), `write ${c.storyId} (headline and why, ${k + 1})`, ctx.cfg.model, undefined, WRITER_SYSTEM_EARLIER)
        if (!r.cached) out.writerCalls = (out.writerCalls ?? 0) + 1
        const next = await check(ctx, c, inp, withHeadlineWhy(s.draft, r.output), `verify ${c.storyId} (headline and why, ${k + 1})`, out, v)
        v.editorial.push({ failures: asked, model: r.model, cached: r.cached, evidence: r.evidence, headline: next.draft.headline, why: next.draft.why, result: next.kind })
        s = next
      } catch (e: any) {
        v.editorial.push({ failures: asked, model: null, cached: false, headline: s.draft.headline, why: s.draft.why, result: 'error', error: `writer-${e?.code ?? 'error'}` })
        break
      }
    }
  }
  v.draft = s.draft
  v.story = s.story
  v.result = s.result
  if (s.kind === 'pass') {
    v.pass = true
    v.reason = 'verified'
    withVerifiedQuote(v, s.round!)
  } else {
    v.pass = false
    // a failure of fact the checks found is "a sentence the source did not support"; a verifier
    // that could not answer is a check that did not run, never a claim about the source
    const checkErr = s.kind === 'fact' && !!s.round?.error && !s.codes.length
    v.cutCode = checkErr ? 'check-failed' : s.kind === 'fact' ? 'unverified' : 'writing-check'
    v.reason = s.kind === 'fact' ? 'could not verify' : 'failed the writing check'
    v.failures = s.codes
  }
}

/** A strong story (E4): in the editor's top three, or with two or more first-party sources. */
export const isStrong = (c: BoundCandidate, pickIndex: number) => pickIndex >= 0 && (pickIndex < 3 || (c.signals?.firstPartySources ?? 0) >= 2)

/** The brief's instructions, added to the writer's own message as fixed fields (no draft words). */
export const BRIEF_RULES = [
  'Write the short form of this story: a brief.',
  'headline and delta as usual.',
  'whatChanged: one or two sentences, the change itself.',
  'why: exactly one sentence that contains what the reader must or can do, the deadline or the number that bounds it, and the main caveat.',
  'details: an empty list. quote: text and label empty.',
]

/**
 * E4: a strong story whose rewrites failed gets one try in brief form, through the same judge and
 * verifier. It replaces the cut only if it passes; otherwise the cut keeps its own true reason.
 */
export async function tryBrief(ctx: RunCtx, c: BoundCandidate, inp: StoryInputs, v: VerifiedStory, out: VerifyOut) {
  const base = JSON.parse(inp.base)
  const prompt = JSON.stringify({ ...base, task: 'Write the brief described in form_rules. Return the JSON object described in the system prompt.', form: 'brief', form_rules: BRIEF_RULES }, null, 1)
  const binp: StoryInputs = { ...inp, jctx: { ...inp.jctx, brief: true } }
  try {
    const r = await cachedComplete(ctx.writer, 'write', WRITER_SYSTEM, prompt, inp.schema, `write ${c.storyId} (brief)`, ctx.cfg.model, undefined, WRITER_SYSTEM_EARLIER)
    if (!r.cached) out.writerCalls = (out.writerCalls ?? 0) + 1
    const draft = toDraft(r.output)
    draft.details = []
    draft.quote = null
    const s = await check(ctx, c, binp, draft, `verify ${c.storyId} (brief)`, out, v)
    v.brief = { result: s.kind, model: r.model, cached: r.cached, evidence: r.evidence }
    if (s.kind !== 'pass') return
    v.draft = s.draft
    v.story = s.story
    v.result = s.result
    v.pass = true
    v.reason = 'verified'
    delete v.cutCode
    delete v.failures
    withVerifiedQuote(v, s.round!)
  } catch (e: any) {
    v.brief = { result: 'error', model: null, cached: false, error: `writer-${e?.code ?? 'error'}` }
  }
}

/** The urls of the texts a story's sentences cite (E1: one text, one story). */
function citedUrls(v: VerifiedStory, inp: StoryInputs | null): Set<string> {
  const byLabel = new Map((inp?.texts ?? []).map((t) => [t.label, t.url]))
  return new Set((v.result?.sentences ?? []).map((x) => byLabel.get(x.text)).filter((u): u is string => !!u))
}

const ACT = /\b(deprecat\w*|breaking|no longer|must|requires?|required|will stop|stops?|removed?|removes|expires?|expiring|deadline|migrat\w*|exits? \d|price[sd]?|pricing|\$\d|costs?|billing|security|vulnerab\w*|cve-\d|rate limits?|quotas?|lifetime|retention|opt[- ]out)\b|\bfrom (january|february|march|april|may|june|july|august|september|october|november|december) \d/i
const RESEARCH = /\b(paper|research|study|studies|benchmark\w*|measured|measures|we propose|arxiv|evaluation|proposal|proposes)\b/i

/**
 * E3, by a code rule on what survived: 0 a change builders must act on (behaviour, deadlines,
 * cost, migration), 1 a new capability, 2 research and commentary. Lower reads first.
 */
export function substanceTier(text: string, kind: string): 0 | 1 | 2 {
  if (['paper', 'post', 'thread', 'video'].includes(kind) || RESEARCH.test(text.slice(0, 200))) return 2
  if (ACT.test(text)) return 0
  return 1
}
const storyTier = (st: Story) => substanceTier(`${st.headline} ${deltaText(st.delta)} ${st.why} ${st.whatChanged}`, st.primary.kind)

function summary(v: VerifiedStory): string {
  const rounds = v.rounds.map((r) => (r.error ? r.error : `${r.verdicts.filter((x) => x.verdict === 'supported').length}/${r.verdicts.length} supported, why ${r.whyExplainsHeadline?.verdict ?? '?'}/${r.whyAddsToHeadline?.verdict ?? '?'}, reads ${r.headlineReadsCleanly?.verdict ?? '?'}, agrees ${r.headlineConsistent?.verdict ?? '?'}${r.quote ? `, quote ${r.quote.verdict}` : ''}${r.cached ? ' cached' : ` ${(r.ms / 1000).toFixed(0)}s`}`)).join('; ')
  const ed = v.editorial?.length ? `; ${v.editorial.length} headline-and-why rewrite${v.editorial.length > 1 ? 's' : ''}` : ''
  return `${rounds || (v.failures ?? []).map((f) => f.code).join(', ') || 'no draft'}${ed}${v.pass ? '' : ` -> ${v.reason}`}`
}

export async function verifyStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const edit = loadStage<EditOut>(ctx, 'edit')
  const judged = loadStage<JudgeOut>(ctx, 'judge')
  const model = ctx.cfg.verifierModel
  const out: VerifyOut = { model, stories: [], calls: 0, writerCalls: 0, refills: [] }
  const byId = new Map(ft.candidates.map((c) => [c.storyId, withMerged(c, edit, ft.candidates)]))

  const one = async (c: BoundCandidate, j: Pick<JudgedStory, 'draft' | 'codePass' | 'result' | 'story'> & { error?: string }, refill?: string) => {
    const v: VerifiedStory = { storyId: c.storyId, pass: false, reason: 'could not verify', cutCode: 'unverified', rounds: [], rewrite: null, draft: j.draft, story: j.story, result: j.result, ...(refill ? { refill: { replaces: refill } } : {}) }
    out.stories.push(v)
    let inp: StoryInputs | null = null
    try {
      inp = storyInputs(c, ctx)
    } catch (e) {
      if (!(e instanceof BindingError)) throw e
    }
    if (!inp) {
      v.cutCode = 'source-unavailable'
      v.reason = 'source unavailable'
    }
    if (inp && !j.error) await settleStory(ctx, c, inp, j, v, out)
    console.log(`         ${v.pass ? 'ok  ' : 'CUT '} ${c.storyId}${refill ? ` (refill for ${refill})` : ''}: ${summary(v)}`)
    return v
  }

  for (const j of judged.stories) await one(byId.get(j.storyId)!, j)

  // E4: a strong pick whose rewrites failed gets one try as a brief
  const pickIndex = new Map(edit.picks.map((p, i) => [p.id, i]))
  for (const v of out.stories.filter((x) => !x.pass && !x.refill && x.draft && (x.cutCode === 'writing-check' || x.cutCode === 'unverified'))) {
    const c = byId.get(v.storyId)!
    if (!isStrong(c, pickIndex.get(v.storyId) ?? -1)) continue
    try {
      await tryBrief(ctx, c, storyInputs(c, ctx), v, out)
    } catch (e) {
      if (!(e instanceof BindingError)) throw e
    }
    console.log(`         ${v.pass ? 'ok  ' : 'CUT '} ${v.storyId} (brief): ${v.brief?.result ?? 'not tried'}`)
  }

  // E1: no two stories cite the same text or share a primary subject and version; the lower one
  // folds into the higher as "also in", and its slot is refilled
  out.folds = []
  const inputs = new Map<string, StoryInputs | null>()
  const inputsOf = (id: string) => {
    if (!inputs.has(id)) {
      try {
        inputs.set(id, storyInputs(byId.get(id)!, ctx))
      } catch {
        inputs.set(id, null)
      }
    }
    return inputs.get(id)!
  }
  const subjectKey = (id: string) => {
    const c = byId.get(id)!
    const ver = c.versions?.[0] ?? getItem(c.primary)?.version
    const subj = inputsOf(id)?.subjects?.[0]
    return subj && ver ? `${subj.toLowerCase()}@${ver}` : null
  }
  const fold = (v: VerifiedStory): boolean => {
    for (const h of out.stories) {
      if (h === v || !h.pass || !h.story || out.stories.indexOf(h) > out.stories.indexOf(v)) continue
      const a = citedUrls(h, inputsOf(h.storyId)), b = citedUrls(v, inputsOf(v.storyId))
      const shared = [...b].find((u) => a.has(u))
      const sk = subjectKey(v.storyId)
      const sameSubject = !!sk && sk === subjectKey(h.storyId)
      if (!shared && !sameSubject) continue
      v.pass = false
      v.cutCode = 'duplicate'
      v.reason = 'folded into another story'
      v.duplicateOf = h.storyId
      if (v.story && !h.story.alsoIn.some((x) => x.url === v.story!.primary.url) && h.story.primary.url !== v.story.primary.url) h.story.alsoIn.push({ ...v.story.primary, note: v.story.primary.note ? `${v.story.primary.note}; also covered` : 'also covered' })
      out.folds!.push({ storyId: v.storyId, into: h.storyId, why: shared ? 'cites a text the story above cites' : 'the same subject and version' })
      console.log(`         FOLD ${v.storyId} into ${h.storyId}: ${out.folds!.at(-1)!.why}`)
      return true
    }
    return false
  }
  for (const v of out.stories) if (v.pass) fold(v)

  // refill every cut pick from the ranked candidates the editor did not pick
  const picked = new Set(edit.picks.map((p) => p.id))
  // a refill is a candidate the editor cut only for space (below the cut): never one it called
  // off-topic, a duplicate, a roundup or anything else it judged it to be
  const queue = ft.candidates.filter((c) => c.eligible && !picked.has(c.storyId) && (edit.cuts[c.storyId] ?? NEUTRAL_CUT) === NEUTRAL_CUT)
  const tally = { calls: 0, cachedCalls: 0 }
  const target = Math.min(ctx.cfg.depth, edit.picks.length)
  for (const cut of out.stories.filter((x) => !x.pass && !x.refill)) {
    if (out.stories.filter((x) => x.pass).length >= target) break
    while (queue.length) {
      const c = queue.shift()!
      const written = await writeStory(ctx, c, tally)
      const j = judgeOne(ctx, c, written)
      const v = await one(c, j, cut.storyId)
      v.written = { attempts: j.attempts, texts: j.texts, subjects: j.subjects }
      if (v.pass) fold(v)
      out.refills!.push({ storyId: c.storyId, replaces: cut.storyId, published: v.pass })
      if (v.pass) break
    }
  }

  // E10: one second look. The lowest surviving story against the three best cut candidates whose
  // full text was fetched; one that clearly outranks it on substance is written, and replaces it
  // only if it passes
  const alive = out.stories.filter((x) => x.pass && x.story)
  const rankOf = (v: VerifiedStory) => [storyTier(v.story!), v.refill ? 100 + ft.candidates.findIndex((c) => c.storyId === v.storyId) : pickIndex.get(v.storyId) ?? 50] as const
  const lowest = [...alive].sort((a, b) => rankOf(b)[0] - rankOf(a)[0] || rankOf(b)[1] - rankOf(a)[1])[0]
  if (lowest) {
    const written = new Set(out.stories.map((x) => x.storyId))
    const look = queue.filter((c) => !written.has(c.storyId)).slice(0, 3)
    const tierOf = (c: BoundCandidate) => substanceTier(`${c.title} ${(readByDigest(c.binding?.digest) || '').slice(0, 600)}`, getItem(c.primary) ? itemKind(getItem(c.primary)!, ctx.sourceById.get(getItem(c.primary)!.source_id)!) : 'blog')
    const lt = storyTier(lowest.story!)
    const better = look.find((c) => tierOf(c) < lt)
    out.secondLook = { lowest: lowest.storyId, tried: better?.storyId ?? null, published: false, why: better ? `tier ${tierOf(better)} against tier ${lt}` : `none of ${look.length} clearly outranks it` }
    if (better) {
      const w = await writeStory(ctx, better, tally)
      const j = judgeOne(ctx, better, w)
      const v = await one(better, j, lowest.storyId)
      v.written = { attempts: j.attempts, texts: j.texts, subjects: j.subjects }
      if (v.pass && !fold(v)) {
        lowest.pass = false
        lowest.cutCode = 'too-small'
        lowest.reason = 'swapped out'
        out.secondLook.published = true
        console.log(`         SWAP ${lowest.storyId} out for ${better.storyId} (second look)`)
      }
    }
  }

  // E3: the reading order, decided on what survived: substance tier first, then the editor's
  // order; a refill never takes the place of the pick it replaced
  out.order = out.stories.filter((x) => x.pass && x.story).sort((a, b) => rankOf(a)[0] - rankOf(b)[0] || rankOf(a)[1] - rankOf(b)[1]).map((x) => x.storyId)
  out.writerCalls = (out.writerCalls ?? 0) + tally.calls

  const pass = out.stories.filter((s) => s.pass).length
  const sentences = out.stories.reduce((n, s) => n + (s.rounds.at(-1)?.verdicts.length ?? 0), 0)
  const refilled = out.refills!.filter((r) => r.published).length
  return {
    out,
    line: `${pass}/${out.stories.length} stories verified by ${model} (${sentences} sentences in final rounds), ${out.stories.filter((s) => s.rewrite).length} rewritten after the verifier, ${out.stories.filter((s) => s.editorial?.length).length} through the headline-and-why loop; ${out.refills!.length ? `${out.refills!.length} refill candidate${out.refills!.length > 1 ? 's' : ''} written, ${refilled} published; ` : ''}${out.calls} verifier calls, ${out.writerCalls} writer calls`,
  }
}
