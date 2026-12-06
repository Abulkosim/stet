// Stage 10, verify. After the code judge, an entailment verifier: one model call per story,
// through the same Writer interface as the writer but with its own system prompt and its own
// model (config/edition.json verifierModel). Its only job is to break the story: for every
// sentence and its snippet it answers supported, contradicted or not_stated, seeing the source
// texts but not the writer's prompt or reasoning. Any sentence not "supported" fails the story;
// the writer gets one rewrite with those failures listed, the rewrite must pass the code judge
// and the verifier again, and otherwise the story is cut as "could not verify".
import { cachedComplete } from '../modelCache.ts'
import { VERIFIER_SYSTEM, verifierPrompt, verifierSchema, retryPrompt, VERDICTS, type Verdict, type VerifierSentence } from '../prompts.ts'
import { assembleStory, BindingError } from '../story.ts'
import { judge, clip, type JudgeResult, type StoryDraft } from './judge.ts'
import { storyInputs, writeOnce, type StoryInputs } from './write.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { FullTextOut } from './fulltext.ts'
import type { JudgeOut } from './judgeStage.ts'
import type { Writer } from '../writer/writer.ts'
import type { Story } from '../../../shared/edition.ts'

export interface SentenceVerdict {
  i: number
  field: string
  sentence: string
  cites: string
  verdict: Verdict
  reason: string
}
export interface VerifyRound {
  verdicts: SentenceVerdict[]
  pass: boolean
  model: string | null
  cached: boolean
  ms: number
  error?: string
}
export interface VerifiedStory {
  storyId: string
  pass: boolean
  reason: 'verified' | 'could not verify'
  rounds: VerifyRound[]
  rewrite: { failures: string[]; codePass: boolean; model: string | null; error?: string } | null
  draft: StoryDraft | null
  story: Story | null
  result: JudgeResult | null
}
export interface VerifyOut {
  model: string
  stories: VerifiedStory[]
  calls: number
}

/** Ask the verifier about one judged draft. Missing or repeated verdicts count as not_stated. */
export async function verifyDraft(verifier: Writer, model: string, result: JudgeResult, inp: Pick<StoryInputs, 'texts'>, label: string): Promise<VerifyRound> {
  const t0 = performance.now()
  const sents: VerifierSentence[] = result.sentences.map((s) => ({ i: s.i, field: s.field, sentence: s.sentence, snippet: s.snippet, cites: s.text, advice: s.advice, notes: s.flags }))
  const prompt = verifierPrompt(sents, inp.texts.map((t) => ({ label: t.label, role: t.role, body: t.body, truncated: t.truncated })))
  try {
    const r = await cachedComplete(verifier, 'verify', VERIFIER_SYSTEM, prompt, verifierSchema(), label, model)
    const got = new Map<number, { verdict: Verdict; reason: string }>()
    const dup = new Set<number>()
    for (const v of r.output.verdicts as { i: number; verdict: Verdict; reason: string }[]) {
      if (got.has(v.i)) dup.add(v.i)
      got.set(v.i, { verdict: (VERDICTS as readonly string[]).includes(v.verdict) ? v.verdict : 'not_stated', reason: String(v.reason ?? '').slice(0, 200) })
    }
    const verdicts: SentenceVerdict[] = sents.map((s) => {
      const g = dup.has(s.i) ? { verdict: 'not_stated' as Verdict, reason: 'two verdicts for one sentence' } : (got.get(s.i) ?? { verdict: 'not_stated' as Verdict, reason: 'no verdict given' })
      return { i: s.i, field: s.field, sentence: s.sentence, cites: s.advice ? '' : s.cites, verdict: g.verdict, reason: g.reason }
    })
    return { verdicts, pass: verdicts.every((v) => v.verdict === 'supported'), model: r.model, cached: r.cached, ms: Math.round(performance.now() - t0) }
  } catch (e: any) {
    return { verdicts: [], pass: false, model: null, cached: false, ms: Math.round(performance.now() - t0), error: `verifier-${e?.code ?? 'error'}` }
  }
}

export function verdictFailures(round: VerifyRound): string[] {
  if (round.error) return [`the verifier could not answer (${round.error})`]
  return round.verdicts.filter((v) => v.verdict !== 'supported').map((v) => `${v.verdict === 'contradicted' ? 'contradicted by' : 'not stated in'} ${v.cites || 'the texts'}: ${v.field} "${clip(v.sentence, 120)}" (${clip(v.reason, 120)})`)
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
      if (v.pass) v.reason = 'verified'
    } else if (!r1.error) {
      // one rewrite with the verifier's failures listed
      const failures = verdictFailures(r1)
      try {
        const w = await writeOnce(ctx, c, inp, retryPrompt(inp.base, j.draft, failures), `write ${j.storyId} (rewrite after verifier)`)
        v.rewrite = { failures: w.attempt.failures, codePass: w.attempt.failures.length === 0, model: w.attempt.model }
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
          if (v.pass) v.reason = 'verified'
        }
      } catch (e: any) {
        v.rewrite = { failures: [], codePass: false, model: null, error: `writer-${e?.code ?? 'error'}` }
      }
    }
    const summary = v.rounds.map((r) => (r.error ? r.error : `${r.verdicts.filter((x) => x.verdict === 'supported').length}/${r.verdicts.length} supported${r.cached ? ' cached' : ` ${(r.ms / 1000).toFixed(0)}s`}`)).join(', rewrite, then ')
    console.log(`         ${v.pass ? 'ok  ' : 'CUT '} ${j.storyId}: ${summary}`)
  }
  const pass = out.stories.filter((s) => s.pass).length
  const sentences = out.stories.reduce((n, s) => n + (s.rounds.at(-1)?.verdicts.length ?? 0), 0)
  return { out, line: `${pass}/${out.stories.length} stories verified by ${model} (${sentences} sentences in final rounds), ${out.stories.filter((s) => s.rewrite).length} rewritten after the verifier; ${out.calls} verifier calls` }
}
