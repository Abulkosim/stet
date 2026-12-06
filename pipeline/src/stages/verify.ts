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
import { VERIFIER_SYSTEM, WRITER_SYSTEM, WRITER_SYSTEM_EARLIER, WRITER_BRIEF_SYSTEM, briefSchema, briefFormProblems, verifierPrompt, verifierSchema, verifierAnswerProblems, retryPrompt, headlineWhyPrompt, headlineWhySchema, type Verdict, type VerifierSentence, NEUTRAL_CUT } from '../prompts.ts'
import { assembleStory, BindingError, promptText } from '../story.ts'
import { consequenceTier, datedFirst, isMustAct, LISTING, candidateFacts, type Tier } from '../tiers.ts'
import { judge, clip, toDraft, headlineOf, sentences as splitSentences, FACTUAL_CODES, inHeadlineOrWhy, LOOP_FIELDS, touchesDelta, normaliseSegments, type JudgeResult, type StoryDraft, type TypedFailure, type Field } from './judge.ts'
import { storyInputs, writeOnce, writeStory, type StoryInputs } from './write.ts'
import { judgeOne, type JudgedStory } from './judgeStage.ts'
import { deltaText } from '../../../shared/edition.ts'
import { getItem } from '../items.ts'
import { readByDigest } from '../texts.ts'
import { itemKind } from '../kinds.ts'
import { withMerged, originsFor, RELEVANCE_CUTS, RELEVANCE_LOWERS, type EditOut } from './edit.ts'
import type { RankOut } from './rank.ts'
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
  deltaStandsAlone?: { verdict: 'yes' | 'no'; reason: string } | null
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
  // A6: production failures (writer-failed, draft-invalid, check-failed, writing-check) are never
  // said as a fact about the source; only "unverified" is, and only after the verifier's verdict
  cutCode?: 'unverified' | 'writing-check' | 'source-unavailable' | 'check-failed' | 'writer-failed' | 'draft-invalid' | 'duplicate' | 'too-small'
  pruned?: { removed: { field: string; n: number; verdict: string }[]; form: 'full' | 'brief'; result: 'pass' | 'fact' | 'writing' } // A3: sentences the verifier did not support, cut from the story
  form?: 'full' | 'brief' // a brief: by E4, by A3, or a listing (A5)
  duplicateOf?: string // folded into this story (E1)
  brief?: { result: 'pass' | 'fact' | 'writing' | 'error'; model: string | null; cached: boolean; evidence?: Evidence; error?: string } // the short form tried after the rewrites failed (E4)
  failures?: TypedFailure[] // what the story failed last, when cut
  rounds: VerifyRound[]
  editorial?: EditorialRound[] // the headline-and-why rewrites
  sourceTerms?: 'pass' | 'fact' | 'writing' | 'error' // R2: the one rewrite of a marked line or why the verifier found not stated, in the source's own terms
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
  swaps?: { out: string; in: string; tierOut: number; tierBefore: number; tierAfter: number | null; published: boolean }[] // F1
  tiers?: Record<string, { tier: number; firstParty: boolean; relay: boolean; proposed?: number; lowered?: string }>
  outranked?: string[] // S1: confirmed tier 0 or 1 first-party candidates never written: their cut reason says why
  origins?: Record<string, string> // F4: origins found for refills and swap candidates, id -> story
  secondLook?: { lowest: string; tried: string | null; published: boolean; why: string; tiers?: { lowest: number; challengerBefore?: number; challengerAfter?: number } } // E10, A5: compared again once the challenger is verified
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
    const alone = yn(r.output.delta_stands_alone)
    return { verdicts, quote, whyExplainsHeadline: why, whyAddsToHeadline: adds, headlineReadsCleanly: reads, headlineConsistent: consistent, whyIsConsequence: consequence, deltaStandsAlone: alone, pass: verdicts.every((v) => v.verdict === 'supported') && [why, adds, reads, consistent, consequence, alone].every((x) => x.verdict === 'yes'), model: r.model, cached: r.cached, ms: Math.round(performance.now() - t0), evidence: r.evidence }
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
  if (round.deltaStandsAlone?.verdict === 'no') out.push(`the marked line does not stand alone (${clip(round.deltaStandsAlone.reason, 120)})`)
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
  if (round.deltaStandsAlone?.verdict === 'no') out.push({ code: 'delta-not-standalone', field: 'delta', untrusted: round.deltaStandsAlone.reason.slice(0, 200) })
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
  let round = await verifyDraft(ctx.verifier, ctx.cfg.verifierModel, result, inp, label)
  // F2: a verifier that timed out or failed is asked once more in the same run
  if (round.error && round.error !== 'verifier-bad-answer') {
    out.calls++
    v.rounds.push(round)
    round = await verifyDraft(ctx.verifier, ctx.cfg.verifierModel, result, inp, `${label} (retry)`)
  }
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
  const fields = new Set(delta ? ['headline', 'delta', 'deltaOld', 'why'] : ['why'])
  const claims = (Array.isArray(o?.claims) ? o.claims : [])
    .filter((x: any) => fields.has(x?.field))
    .map((x: any) => ({ field: x.field, sentence: String(x.sentence ?? ''), snippet: String(x.snippet ?? ''), text: String(x.text ?? '') }))
  // A1: the headline is never written on its own; it is the delta as it reads now
  return { ...d, headline: headlineOf(delta ?? d.delta), why: String(o?.why ?? '').trim(), ...(delta ? { delta } : {}), claims: [...d.claims.filter((x) => !fields.has(x.field)), ...claims] }
}

/**
 * Take one written story to its verdict: the verifier, one full rewrite for a failure of fact the
 * verifier found, then up to three headline-and-why rewrites for writing failures there.
 */
export async function settleStory(ctx: RunCtx, c: BoundCandidate, inp: StoryInputs, j: Pick<JudgedStory, 'draft' | 'codePass' | 'result'>, v: VerifiedStory, out: VerifyOut) {
  if (!j.draft) {
    // no draft: the writer did not answer (or answered nothing usable); nothing was checked
    v.cutCode = 'writer-failed'
    v.reason = 'could not verify'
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
  // A3: cut the sentence, not the story. Sentences the verifier did not support after the
  // rewrite are removed with their claims, and what remains is checked again
  if (s.kind === 'fact' && s.round && !s.round.error) {
    const next = await pruneUnsupported(ctx, c, inp, s, out, v)
    if (next) s = next
  }
  // F5, C3, T2: a sentence that leans on the marked line or talks about the story itself is cut,
  // not the story, in what changed, why or the details; the story fails on it only when a field
  // would be left empty (then the rewrite below runs). Tried before, during and after the rewrites.
  const LEAN = new Set(['dangling-referent', 'story-meta'])
  const pruneLeaning = async () => {
    if (s.kind !== 'writing') return false
    const lean = s.codes.filter((x) => !!x.n && LEAN.has(x.code) && (x.field === 'whatChanged' || x.field === 'details' || x.field === 'why'))
    const rest = s.codes.filter((x) => !lean.includes(x))
    if (!lean.length || !rest.every((x) => !!x.field && LOOP_FIELDS.has(x.field))) return false
    const d = dropSentences(s.draft, lean.map((x) => ({ field: x.field!, n: x.n! })))
    if (!splitSentences(d.whatChanged).length || !splitSentences(d.why).length) return false
    const brief = !fitsFull(d)
    const next = await check(ctx, c, brief ? { ...inp, jctx: { ...inp.jctx, brief: true } } : inp, brief ? briefForm(d) : d, `verify ${c.storyId} (sentences that lean on the marked line cut)`, out, v)
    v.pruned = { removed: [...(v.pruned?.removed ?? []), ...lean.map((x) => ({ field: x.field!, n: x.n!, verdict: x.code }))], form: brief ? 'brief' : 'full', result: next.kind }
    if (brief && next.kind === 'pass') v.form = 'brief'
    s = next
    return true
  }
  await pruneLeaning()
  // writing failures in the headline or why: up to three rewrites of those two fields
  const readingRewrite = async (k: number, labelNote = '') => {
    const asked = s.codes
    const withDelta = touchesDelta(asked)
    const shown = withDelta ? s.draft.delta.segments.map((g) => (g.t === 'del' ? `{-${g.s}-}` : g.t === 'ins' ? `{+${g.s}+}` : g.s)).join('') : deltaText(s.draft.delta)
    const prompt = headlineWhyPrompt(inp.base, { headline: s.draft.headline, delta: shown, whatChanged: s.draft.whatChanged, why: s.draft.why, details: s.draft.details }, asked, withDelta)
    try {
      const r = await cachedComplete(ctx.writer, 'write', WRITER_SYSTEM, prompt, headlineWhySchema(withDelta), `write ${c.storyId} (headline and why, ${k + 1}${labelNote})`, ctx.cfg.model, undefined, WRITER_SYSTEM_EARLIER)
      if (!r.cached) out.writerCalls = (out.writerCalls ?? 0) + 1
      const next = await check(ctx, c, inp, withHeadlineWhy(s.draft, r.output), `verify ${c.storyId} (headline and why, ${k + 1}${labelNote})`, out, v)
      v.editorial!.push({ failures: asked, model: r.model, cached: r.cached, evidence: r.evidence, headline: next.draft.headline, why: next.draft.why, result: next.kind })
      s = next
      return true
    } catch (e: any) {
      v.editorial!.push({ failures: asked, model: null, cached: false, headline: s.draft.headline, why: s.draft.why, result: 'error', error: `writer-${e?.code ?? 'error'}` })
      return false
    }
  }
  if (s.kind === 'writing' && inHeadlineOrWhy(s.codes)) {
    v.editorial = []
    for (let k = 0; k < 3 && s.kind !== 'pass' && inHeadlineOrWhy(s.codes); k++) {
      if (await pruneLeaning()) continue
      if (!(await readingRewrite(k))) break
    }
    await pruneLeaning()
  }
  // R2: a marked line, its struck words or a why sentence the verifier found not stated gets one
  // targeted rewrite in the source's own terms (no added qualifier, no wider subject), with the
  // verifier's reason, and is verified again; only a second failure cuts it
  if (s.kind === 'fact' && s.round && !s.round.error && !s.result.codes.some((x) => FACTUAL_CODES.has(x.code) && x.code !== 'not-stated')) {
    const bad = s.round.verdicts.filter((x) => x.verdict !== 'supported')
    if (bad.length && bad.every((x) => x.verdict === 'not_stated' && (x.field === 'delta' || x.field === 'deltaOld' || x.field === 'why'))) {
      const asked: TypedFailure[] = bad.map((x) => ({ code: 'source-terms', field: x.field as Field, ...(x.n ? { n: x.n } : {}), untrusted: x.reason.slice(0, 200) }))
      const withDelta = touchesDelta(asked)
      const shown = withDelta ? s.draft.delta.segments.map((g) => (g.t === 'del' ? `{-${g.s}-}` : g.t === 'ins' ? `{+${g.s}+}` : g.s)).join('') : deltaText(s.draft.delta)
      const prompt = headlineWhyPrompt(inp.base, { headline: s.draft.headline, delta: shown, whatChanged: s.draft.whatChanged, why: s.draft.why, details: s.draft.details }, asked, withDelta)
      v.editorial = v.editorial ?? []
      try {
        const r = await cachedComplete(ctx.writer, 'write', WRITER_SYSTEM, prompt, headlineWhySchema(withDelta), `write ${c.storyId} (in the source's terms)`, ctx.cfg.model, undefined, WRITER_SYSTEM_EARLIER)
        if (!r.cached) out.writerCalls = (out.writerCalls ?? 0) + 1
        const next = await check(ctx, c, inp, withHeadlineWhy(s.draft, r.output), `verify ${c.storyId} (in the source's terms)`, out, v)
        v.editorial.push({ failures: asked, model: r.model, cached: r.cached, evidence: r.evidence, headline: next.draft.headline, why: next.draft.why, result: next.kind })
        v.sourceTerms = next.kind
        s = next
        // S2: fact first, then reading: a rewrite that fixed the fact but reads badly gets one reading rewrite
        await pruneLeaning()
        if (s.kind === 'writing' && inHeadlineOrWhy(s.codes)) await readingRewrite(v.editorial.length, ', after the source-terms rewrite')
        await pruneLeaning()
      } catch (e: any) {
        v.editorial.push({ failures: asked, model: null, cached: false, headline: s.draft.headline, why: s.draft.why, result: 'error', error: `writer-${e?.code ?? 'error'}` })
        v.sourceTerms = 'error'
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
    // "unverified" only when the verifier itself found a sentence contradicted or not stated
    const verifierSaid = s.kind === 'fact' && !!s.round && !s.round.error && s.round.verdicts.some((x) => x.verdict !== 'supported')
    v.cutCode = checkErr ? 'check-failed' : verifierSaid ? 'unverified' : s.kind === 'fact' ? 'draft-invalid' : 'writing-check'
    v.reason = s.kind === 'fact' ? 'could not verify' : 'failed the writing check'
    v.failures = s.codes
  }
}

const PRUNABLE = new Set(['whatChanged', 'why', 'details'])

/** A draft without the given sentences (field and number as the judge counts them), and without their claims. */
export function dropSentences(d: StoryDraft, drop: { field: string; n: number }[]): StoryDraft {
  const gone = new Set<string>()
  const keep = (field: 'whatChanged' | 'why', text: string) =>
    splitSentences(text)
      .filter((x, k) => {
        const out = drop.some((g) => g.field === field && g.n === k + 1)
        if (out) gone.add(`${field}\u0000${x}`)
        return !out
      })
      .join(' ')
  // details: sentence numbers run across the items; an item with a dropped sentence goes whole
  let k = 0
  const details = d.details.filter((det) => {
    const ss = splitSentences(det)
    const hit = ss.some(() => drop.some((g) => g.field === 'details' && g.n === ++k))
    if (hit) for (const x of ss) gone.add(`details\u0000${x}`)
    return !hit
  })
  const out = { ...d, whatChanged: keep('whatChanged', d.whatChanged), why: keep('why', d.why), details }
  out.claims = d.claims.filter((c) => !gone.has(`${c.field}\u0000${c.sentence}`) && !(c.field === 'details' && [...gone].some((g) => g === `details\u0000${c.sentence}`)))
  return out
}

/** The brief form of a verified draft: the delta, one or two sentences of what changed, the first of why, nothing else. */
export function briefForm(d: StoryDraft): StoryDraft {
  const wc = splitSentences(d.whatChanged)
  const wy = splitSentences(d.why)
  const drop = [...wc.slice(2).map((_, k) => ({ field: 'whatChanged', n: k + 3 })), ...wy.slice(1).map((_, k) => ({ field: 'why', n: k + 2 }))]
  const x = dropSentences(d, drop)
  return { ...x, details: [], claims: x.claims.filter((c) => c.field !== 'details'), quote: null }
}
const fitsFull = (d: StoryDraft) => { const wc = splitSentences(d.whatChanged).length, wy = splitSentences(d.why).length; return wc >= 2 && wc <= 4 && wy >= 2 && wy <= 3 && d.details.length >= 2 && d.details.length <= 4 }

/**
 * A3: the verifier marked some sentences of what changed, why (not its first) or the details as
 * not supported or contradicted: those sentences go, and what remains is judged and verified
 * again, as a full story when the counts still allow it, else as a brief. A failing delta or first
 * sentence of why cannot be cut: the story is.
 */
async function pruneUnsupported(ctx: RunCtx, c: BoundCandidate, inp: StoryInputs, s: Check, out: VerifyOut, v: VerifiedStory): Promise<Check | null> {
  const bad = (s.round?.verdicts ?? []).filter((x) => x.verdict !== 'supported')
  if (!bad.length || bad.some((x) => !PRUNABLE.has(x.field) || !x.n || (x.field === 'why' && x.n === 1))) return null
  // only the verifier's own findings are cut; a code-judge failure of fact is not prunable here
  if (s.result.codes.some((x) => FACTUAL_CODES.has(x.code))) return null
  let d = dropSentences(s.draft, bad.map((x) => ({ field: x.field, n: x.n! })))
  if (!splitSentences(d.why).length || !splitSentences(d.whatChanged).length) return null
  const brief = !fitsFull(d)
  if (brief) d = briefForm(d)
  const next = await check(ctx, c, brief ? { ...inp, jctx: { ...inp.jctx, brief: true } } : inp, d, `verify ${c.storyId} (unsupported sentences cut)`, out, v)
  v.pruned = { removed: bad.map((x) => ({ field: x.field, n: x.n!, verdict: x.verdict })), form: brief ? 'brief' : 'full', result: next.kind }
  if (next.kind !== 'pass') return null
  if (brief) v.form = 'brief'
  return next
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
  const prompt = JSON.stringify({ ...base, task: 'Write this story as a brief, as the system prompt describes. Return the JSON object described there.', form: 'brief', form_rules: BRIEF_RULES }, null, 1)
  const binp: StoryInputs = { ...inp, jctx: { ...inp.jctx, brief: true } }
  try {
    // its own system prompt and schema; an answer that breaks the brief's form is not judged
    const r = await cachedComplete(ctx.writer, 'write', WRITER_BRIEF_SYSTEM, prompt, briefSchema(base.topic_ids ?? []), `write ${c.storyId} (brief)`, ctx.cfg.model, briefFormProblems)
    if (!r.cached) out.writerCalls = (out.writerCalls ?? 0) + 1
    const draft = toDraft(r.output)
    const s = await check(ctx, c, binp, draft, `verify ${c.storyId} (brief)`, out, v)
    v.brief = { result: s.kind, model: r.model, cached: r.cached, evidence: r.evidence }
    if (s.kind !== 'pass') return
    v.form = 'brief'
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

// A5: a story is ranked by its consequence for the reader, never by the kind of its source: a
// maintainer's post that tokens expire tomorrow reads before a model listing with a price
/**
 * A5, F1: the consequence tier of a story or a candidate, on its words (src/tiers.ts). 0 a change
 * the reader must act on, 1 cost, limits or access, 2 a first-party capability shipped, 3 a
 * listing, research, a benchmark, commentary, a preview or a relay. Lower reads first.
 */
export function substanceTier(text: string, _kind?: string, firstParty = true): 0 | 1 | 2 | 3 {
  return consequenceTier(text, { firstParty })
}
const storyText = (st: Story) => `${st.headline}. ${st.whatChanged}`
/** A listing (a model added to a picker or a pass) is a brief unless it changes cost or access the reader must act on (A5). */
export const isListingStory = (st: Story) => LISTING.test(`${st.headline} ${deltaText(st.delta)}`) && !isMustAct(storyText(st))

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

  // E4: a strong pick whose rewrites failed gets one try as a brief; F2: so does any story Stet
  // could not finish (no draft, an invalid one, a check that never ran), before it is cut
  const pickIndex = new Map(edit.picks.map((p, i) => [p.id, i]))
  const production = new Set(['writer-failed', 'draft-invalid', 'check-failed'])
  for (const v of out.stories.filter((x) => !x.pass && !x.refill && (production.has(x.cutCode ?? '') || (x.draft && (x.cutCode === 'writing-check' || x.cutCode === 'unverified'))))) {
    const c = byId.get(v.storyId)!
    if (!production.has(v.cutCode ?? '') && !isStrong(c, pickIndex.get(v.storyId) ?? -1)) continue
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
  // a release is keyed by its product and version, never its organisation's (two SDKs of one
  // company at one version are two releases)
  const subjectKey = (id: string) => {
    const c = byId.get(id)!
    const p = getItem(c.primary)
    const ver = c.versions?.[0] ?? p?.version
    return p?.product && ver ? `${p.product.toLowerCase()}@${ver}` : null
  }
  const relayUrls = new Set<string>()
  for (const c of byId.values()) for (const id of [c.primary, ...c.members]) {
    const r = getItem(id)
    if (r && ctx.sourceById.get(r.source_id)?.role === 'aggregator') relayUrls.add(r.url)
  }
  const fold = (v: VerifiedStory): boolean => {
    for (const h of out.stories) {
      if (h === v || !h.pass || !h.story || out.stories.indexOf(h) > out.stories.indexOf(v)) continue
      // a shared roundup or recap is no proof of one subject: only texts that are not relays count
      const a = citedUrls(h, inputsOf(h.storyId)), b = citedUrls(v, inputsOf(v.storyId))
      const shared = [...b].find((u) => a.has(u) && !relayUrls.has(u))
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
  // F4: origins for every story that will be written here (refills and swap candidates), as the
  // edit stage computed them for its picks: the post a recap relays joins the story as a text
  let rankRest: RankOut['rest'] = []
  try {
    rankRest = loadStage<RankOut>(ctx, 'rank').rest ?? []
  } catch {
    // a run resumed from its saved fulltext stage alone: the window's recaps are the candidates'
  }
  const recaps = [...ft.candidates, ...rankRest].flatMap((c) => [c.primary, ...c.members, ...c.attached]).map((id) => getItem(id)).filter((r): r is NonNullable<typeof r> => !!r && ctx.sourceById.get(r.source_id)?.role === 'aggregator')
  const taken = new Set<string>([...edit.picks.map((p) => p.id), ...Object.keys(edit.origins ?? {}), ...Object.values(edit.origins ?? {})])
  out.origins = {}
  const originDone = new Set<string>()
  const withOrigins = (c0: BoundCandidate): BoundCandidate => {
    const c = byId.get(c0.storyId) ?? c0
    if (originDone.has(c.storyId)) return c
    originDone.add(c.storyId)
    for (const x of out.stories) taken.add(x.storyId)
    const ids = originsFor(c, ft.candidates, ctx.sourceById, new Set([...taken, c.storyId]), recaps)
    if (!ids.length) return c
    const prim = ids.map((id) => byId.get(id)?.primary).filter((x): x is string => !!x)
    const merged = { ...c, attached: [...prim, ...c.attached.filter((a) => !prim.includes(a))] }
    byId.set(c.storyId, merged)
    for (const id of ids) {
      out.origins![id] = c.storyId
      taken.add(id)
      const k = queue.findIndex((q) => q.storyId === id)
      if (k >= 0) queue.splice(k, 1)
    }
    console.log(`         ORIGIN ${ids.join(', ')} joins ${c.storyId}`)
    return merged
  }
  const target = Math.min(ctx.cfg.depth, edit.picks.length)
  for (const cut of out.stories.filter((x) => !x.pass && !x.refill)) {
    if (out.stories.filter((x) => x.pass).length >= target) break
    while (queue.length) {
      const c = withOrigins(queue.shift()!)
      const written = await writeStory(ctx, c, tally)
      const j = judgeOne(ctx, c, written)
      const v = await one(c, j, cut.storyId)
      v.written = { attempts: j.attempts, texts: j.texts, subjects: j.subjects }
      if (v.pass) fold(v)
      out.refills!.push({ storyId: c.storyId, replaces: cut.storyId, published: v.pass })
      if (v.pass) break
    }
  }

  // F1: selection follows consequence, decided on verified pieces. While a tier-3 story (a
  // benchmark, a listing, research, commentary, a preview, a relay) is in the edition and a
  // first-party change the reader must act on, or one in cost, limits or access, waits unwritten
  // with its full text, that candidate is written and verified, and it takes the weakest tier-3
  // story's place if it passes and is still tier 0 to 2 on what it became. Up to three swaps.
  const facts = new Map<string, ReturnType<typeof candidateFacts>>()
  const factsOf = (id: string) => {
    if (!facts.has(id)) facts.set(id, candidateFacts(byId.get(id)!, ctx.sourceById))
    return facts.get(id)!
  }
  // S1: the editor's confirmed tier, when it answered: ordering, the tier-3 cap and swaps use it
  const confirmed = edit.confirmed ?? {}
  const tierOf = (id: string): Tier => confirmed[id]?.tier ?? factsOf(id).tier
  const tierOfStory = (v: VerifiedStory): Tier => confirmed[v.storyId]?.tier ?? writtenTier(v)
  const writtenTier = (v: VerifiedStory): Tier => {
    const f = factsOf(v.storyId)
    // a brief is the short form of the change: its tier is the fetched primary text's (C4)
    const brief = v.form === 'brief' || v.brief?.result === 'pass' || !(v.story!.details ?? []).length
    if (brief) return f.tier
    // the consequence the reader is told: the marked line, what changed and why it matters
    return consequenceTier(`${storyText(v.story!)} ${v.story!.why ?? ''}`, { firstParty: f.firstParty, relay: f.relay })
  }
  const rankOf = (v: VerifiedStory) => [tierOfStory(v), datedFirst(storyText(v.story!)), v.refill ? 100 + ft.candidates.findIndex((c) => c.storyId === v.storyId) : pickIndex.get(v.storyId) ?? 50] as const
  const cmp = (a: readonly number[], b: readonly number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  out.swaps = []
  // S1: a candidate the editor rejected on relevance (a cut reason or a lowered tier) is never swapped in
  const rejected = (id: string) => RELEVANCE_CUTS.has(edit.cuts[id] ?? NEUTRAL_CUT) || RELEVANCE_LOWERS.has(confirmed[id]?.lowered ?? '')
  const pool = ft.candidates.filter((c) => c.eligible && !picked.has(c.storyId) && !rejected(c.storyId))
  const tried = new Set(out.stories.map((x) => x.storyId))
  let swaps = 0
  for (let attempt = 0; swaps < 3 && attempt < 5; attempt++) {
    const alive = out.stories.filter((x) => x.pass && x.story)
    // challengers: first-party, full text, confirmed tier 0 or 1, never written yet
    const challengers = pool
      .filter((c) => !tried.has(c.storyId) && c.binding?.evidence === 'full' && factsOf(c.storyId).firstParty && tierOf(c.storyId) <= 1)
      .map((c, k) => ({ c, tier: tierOf(c.storyId), dated: factsOf(c.storyId).dated, k }))
      .sort((a, b) => a.tier - b.tier || a.dated - b.dated || a.k - b.k)
    const best = challengers[0]
    if (!best) break
    // a confirmed tier 0 change takes the weakest weaker story's place; a tier 1 change only a tier 3 story's
    const weak = alive.filter((v) => (best.tier === 0 ? tierOfStory(v) >= 1 : tierOfStory(v) === 3)).sort((a, b) => cmp(rankOf(b), rankOf(a)))[0]
    if (!weak) break
    tried.add(best.c.storyId)
    const w = await writeStory(ctx, withOrigins(best.c), tally)
    const j = judgeOne(ctx, withOrigins(best.c), w)
    const v = await one(withOrigins(best.c), j, weak.storyId)
    v.written = { attempts: j.attempts, texts: j.texts, subjects: j.subjects }
    // decided on the verified piece: it must still read as a change of tier 0 to 2
    const after = v.pass && v.story ? writtenTier(v) : null
    const outTier = tierOfStory(weak)
    const rec = { out: weak.storyId, in: best.c.storyId, tierOut: outTier, tierBefore: best.tier, tierAfter: after, published: false }
    if (v.pass && after !== null && after <= 2 && !fold(v)) {
      weak.pass = false
      weak.cutCode = 'too-small'
      weak.reason = 'swapped out'
      rec.published = true
      swaps++
      console.log(`         SWAP ${weak.storyId} (tier ${outTier}) out for ${best.c.storyId} (tier ${best.tier})`)
    } else if (v.pass) {
      v.pass = false
      v.cutCode = 'too-small'
      v.reason = 'swapped out'
    }
    out.swaps.push(rec)
  }
  // at most two tier-3 stories, and only when no verified tier 0 to 2 candidate is left
  const third = out.stories.filter((x) => x.pass && x.story && tierOfStory(x) === 3).sort((a, b) => cmp(rankOf(a), rankOf(b)))
  for (const v of third.slice(2)) {
    v.pass = false
    v.cutCode = 'too-small'
    v.reason = 'a third story of benchmarks, listings or commentary'
    console.log(`         CUT  ${v.storyId}: a third tier-3 story`)
  }
  // S1: a confirmed tier 0 or 1 first-party change that was never written says so in its cut reason
  const writtenIds = new Set(out.stories.map((x) => x.storyId))
  out.outranked = ft.candidates.filter((c) => c.eligible && !writtenIds.has(c.storyId) && !rejected(c.storyId) && (edit.cuts[c.storyId] ?? NEUTRAL_CUT) === NEUTRAL_CUT && factsOf(c.storyId).firstParty && tierOf(c.storyId) <= 1).map((c) => c.storyId)
  out.tiers = Object.fromEntries(out.stories.filter((x) => x.story).map((x) => [x.storyId, { tier: tierOfStory(x), firstParty: factsOf(x.storyId).firstParty, relay: factsOf(x.storyId).relay, ...(confirmed[x.storyId] ? { proposed: confirmed[x.storyId].proposed, ...(confirmed[x.storyId].lowered ? { lowered: confirmed[x.storyId].lowered } : {}) } : {}) }]))

  // A5: a listing story is a brief unless it changes cost or access the reader must act on. Its
  // sentences are all verified already; the brief keeps the first ones and drops the rest
  for (const v of out.stories.filter((x) => x.pass && x.story && x.draft && x.form !== 'brief' && isListingStory(x.story))) {
    const c = byId.get(v.storyId)!
    const inp = inputsOf(v.storyId)
    if (!inp) continue
    const d = briefForm(v.draft!)
    const r = judge(structuredClone(d), assembleStory(d, c, inp.texts, ctx), { ...inp.jctx, brief: true }, new Set((v.result?.sentences ?? []).map((x) => x.i)))
    if (!r.codePass) continue
    v.draft = d
    v.story = assembleStory(d, c, inp.texts, ctx)
    v.result = r
    v.form = 'brief'
  }

  // E3: the reading order, decided on what survived: substance tier first, then the editor's
  // order; a refill never takes the place of the pick it replaced
  out.order = out.stories.filter((x) => x.pass && x.story).sort((a, b) => cmp(rankOf(a), rankOf(b))).map((x) => x.storyId)
  out.writerCalls = (out.writerCalls ?? 0) + tally.calls

  const pass = out.stories.filter((s) => s.pass).length
  const sentences = out.stories.reduce((n, s) => n + (s.rounds.at(-1)?.verdicts.length ?? 0), 0)
  const refilled = out.refills!.filter((r) => r.published).length
  return {
    out,
    line: `${pass}/${out.stories.length} stories verified by ${model} (${sentences} sentences in final rounds), ${out.stories.filter((s) => s.rewrite).length} rewritten after the verifier, ${out.stories.filter((s) => s.editorial?.length).length} through the headline-and-why loop; ${out.refills!.length ? `${out.refills!.length} refill candidate${out.refills!.length > 1 ? 's' : ''} written, ${refilled} published; ` : ''}${out.calls} verifier calls, ${out.writerCalls} writer calls`,
  }
}
