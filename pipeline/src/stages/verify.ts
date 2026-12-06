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
import { VERIFIER_SYSTEM, verifierPrompt, verifierSchema, verifierAnswerProblems, retryPrompt, type Verdict, type VerifierSentence } from '../prompts.ts'
import { assembleStory, BindingError } from '../story.ts'
import { judge, clip, type JudgeResult, type StoryDraft, type TypedFailure, type Field } from './judge.ts'
import { storyInputs, writeOnce, type StoryInputs } from './write.ts'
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
  pass: boolean // every sentence supported and why explains the headline
  model: string | null
  cached: boolean
  ms: number
  evidence?: Evidence // the exact system prompt and message the verifier saw
  error?: string
}
export interface VerifiedStory {
  storyId: string
  pass: boolean
  reason: 'verified' | 'could not verify'
  rounds: VerifyRound[]
  rewrite: { failures: string[]; codes?: TypedFailure[]; codePass: boolean; model: string | null; evidence?: Evidence; error?: string } | null
  draft: StoryDraft | null
  story: Story | null
  result: JudgeResult | null
  quoteDropped?: string
}
export interface VerifyOut {
  model: string
  stories: VerifiedStory[]
  calls: number
}

/** Ask the verifier about one judged draft. An answer that breaks its contract fails closed. */
export async function verifyDraft(verifier: Writer, model: string, result: JudgeResult, inp: Pick<StoryInputs, 'texts'>, label: string): Promise<VerifyRound> {
  const t0 = performance.now()
  const sents: VerifierSentence[] = result.sentences.map((s) => ({ i: s.i, field: s.field, sentence: s.sentence, snippet: s.snippet, cites: s.text, notes: s.flags }))
  const qi = result.sentences.length
  if (result.quote) sents.push({ i: qi, field: 'quote', sentence: result.quote.text, snippet: '', cites: result.quote.label, notes: [], context: result.quote.context })
  const prompt = verifierPrompt(sents, inp.texts.map((t) => ({ label: t.label, role: t.role, body: t.body, truncated: t.truncated })))
  const expected = sents.map((s) => s.i)
  try {
    const r = await cachedComplete(verifier, 'verify', VERIFIER_SYSTEM, prompt, verifierSchema(), label, model, (o) => verifierAnswerProblems(o, expected))
    const got = new Map<number, { verdict: Verdict; reason: string }>((r.output.verdicts as any[]).map((v) => [v.i, { verdict: v.verdict, reason: String(v.reason).trim().slice(0, 300) }]))
    const nOf = new Map(result.sentences.map((s) => [s.i, s.n]))
    const all: SentenceVerdict[] = sents.map((s) => ({ i: s.i, field: s.field, n: nOf.get(s.i), sentence: s.sentence, cites: s.cites, ...got.get(s.i)! }))
    const verdicts = all.filter((v) => v.field !== 'quote')
    const quote = all.find((v) => v.field === 'quote') ?? null
    const w = r.output.why_explains_headline
    const why = { verdict: w.verdict as 'yes' | 'no', reason: String(w.reason).trim().slice(0, 300) }
    return { verdicts, quote, whyExplainsHeadline: why, pass: verdicts.every((v) => v.verdict === 'supported') && why.verdict === 'yes', model: r.model, cached: r.cached, ms: Math.round(performance.now() - t0), evidence: r.evidence }
  } catch (e: any) {
    return { verdicts: [], quote: null, whyExplainsHeadline: null, pass: false, model: null, cached: false, ms: Math.round(performance.now() - t0), error: `verifier-${String(e?.code ?? 'error').replace(/[^\w-]/g, '')}` }
  }
}

/** The verifier's failures, for people (provenance, logs). */
export function verdictFailures(round: VerifyRound): string[] {
  if (round.error) return [`the verifier could not answer (${round.error})`]
  const out = round.verdicts.filter((v) => v.verdict !== 'supported').map((v) => `${v.verdict === 'contradicted' ? 'contradicted by' : 'not stated in'} ${v.cites || 'the texts'}: ${v.field} "${clip(v.sentence, 120)}" (${clip(v.reason, 120)})`)
  if (round.whyExplainsHeadline?.verdict === 'no') out.push(`the first sentence of why does not explain the headline (${clip(round.whyExplainsHeadline.reason, 120)})`)
  return out
}

/** The verifier's failures as a retry sees them: codes, field and sentence number; its words only as untrusted detail. */
export function verdictCodes(round: VerifyRound): TypedFailure[] {
  const out: TypedFailure[] = round.verdicts
    .filter((v) => v.verdict !== 'supported')
    .map((v) => ({ code: v.verdict === 'contradicted' ? 'contradicted' : 'not-stated', field: v.field as Field, ...(v.n ? { n: v.n } : {}), untrusted: v.reason.slice(0, 200) }))
  if (round.whyExplainsHeadline?.verdict === 'no') out.push({ code: 'why-off-headline', field: 'why', n: 1, untrusted: round.whyExplainsHeadline.reason.slice(0, 200) })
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

export async function verifyStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const judged = loadStage<JudgeOut>(ctx, 'judge')
  const model = ctx.cfg.verifierModel
  const out: VerifyOut = { model, stories: [], calls: 0 }
  for (const j of judged.stories) {
    const v: VerifiedStory = { storyId: j.storyId, pass: false, reason: 'could not verify', rounds: [], rewrite: null, draft: j.draft, story: j.story, result: j.result }
    out.stories.push(v)
    if (!j.codePass || !j.draft || !j.result) continue
    const c = ft.candidates.find((x) => x.storyId === j.storyId)!
    let inp: StoryInputs
    try {
      inp = storyInputs(c, ctx)
    } catch (e) {
      if (e instanceof BindingError) continue
      throw e
    }
    const r1 = await verifyDraft(ctx.verifier, model, j.result, inp, `verify ${j.storyId}`)
    if (!r1.cached) out.calls++
    v.rounds.push(r1)
    if (r1.pass) {
      v.result = judge(structuredClone(j.draft), j.story!, inp.jctx, new Set(r1.verdicts.map((x) => x.i)))
      v.pass = v.result.pass
      if (v.pass) {
        v.reason = 'verified'
        withVerifiedQuote(v, r1)
      }
    } else if (!r1.error) {
      // one rewrite with the verifier's failures as typed codes
      try {
        const w = await writeOnce(ctx, c, inp, retryPrompt(inp.base, j.draft, verdictCodes(r1)), `write ${j.storyId} (rewrite after verifier)`)
        v.rewrite = { failures: w.attempt.failures, codes: w.attempt.codes, codePass: w.attempt.failures.length === 0, model: w.attempt.model, evidence: w.attempt.evidence }
        if (w.attempt.draft && v.rewrite.codePass) {
          const story = assembleStory(w.attempt.draft, c, inp.texts, ctx)
          const res = judge(structuredClone(w.attempt.draft), story, inp.jctx)
          const r2 = await verifyDraft(ctx.verifier, model, res, inp, `verify ${j.storyId} (after rewrite)`)
          if (!r2.cached) out.calls++
          v.rounds.push(r2)
          v.draft = w.attempt.draft
          v.story = story
          v.result = r2.pass ? judge(structuredClone(w.attempt.draft), story, inp.jctx, new Set(r2.verdicts.map((x) => x.i))) : res
          v.pass = r2.pass && v.result.pass
          if (v.pass) {
            v.reason = 'verified'
            withVerifiedQuote(v, r2)
          }
        }
      } catch (e: any) {
        v.rewrite = { failures: [], codePass: false, model: null, error: `writer-${e?.code ?? 'error'}` }
      }
    }
    const summary = v.rounds.map((r) => (r.error ? r.error : `${r.verdicts.filter((x) => x.verdict === 'supported').length}/${r.verdicts.length} supported, why ${r.whyExplainsHeadline?.verdict ?? '?'}${r.quote ? `, quote ${r.quote.verdict}` : ''}${r.cached ? ' cached' : ` ${(r.ms / 1000).toFixed(0)}s`}`)).join(', rewrite, then ')
    console.log(`         ${v.pass ? 'ok  ' : 'CUT '} ${j.storyId}: ${summary}`)
  }
  const pass = out.stories.filter((s) => s.pass).length
  const sentences = out.stories.reduce((n, s) => n + (s.rounds.at(-1)?.verdicts.length ?? 0), 0)
  return { out, line: `${pass}/${out.stories.length} stories verified by ${model} (${sentences} sentences in final rounds), ${out.stories.filter((s) => s.rewrite).length} rewritten after the verifier; ${out.calls} verifier calls` }
}
