// Stage 8, write. One model call per story, one at a time. The writer sees only fetched text (as
// untrusted data) and returns the story's fields with one claim per sentence. Each draft goes
// straight to the code judge; a decoded draft that fails it gets one rewrite with the failures
// listed. A writer that fails to answer is not asked again here: the CLI writer already retried
// once, and that is the only transport retry.
import { cachedComplete } from '../modelCache.ts'
import { withMerged } from './edit.ts'
import { WRITER_SYSTEM, WRITER_SYSTEM_EARLIER, writerPrompt, retryPrompt, writerSchema, topicIds } from '../prompts.ts'
import { buildTexts, subjectsForCandidate, assembleStory, BindingError, promptText, type BoundCandidate, type StoryText } from '../story.ts'
import { judge, toDraft, type JudgeContext, type StoryDraft, type TypedFailure } from './judge.ts'
import type { Evidence } from '../modelCache.ts'
import { isReleaseId } from '../util.ts'
import { loadStage, type RunCtx } from '../run.ts'
import { getItem, metaOf } from '../items.ts'
import { isPost } from '../kinds.ts'
import type { FullTextOut } from './fulltext.ts'
import type { EditOut } from './edit.ts'

export interface Attempt {
  draft: StoryDraft | null
  failures: string[]
  codes?: TypedFailure[] // the failures as a retry sees them
  evidence?: Evidence // the exact system prompt and message the writer saw
  flags: number
  cached: boolean
  model: string | null
  ms: number
  error?: string // a fixed code: writer-<cli code> or unbound
}
export interface WriteOut {
  stories: { storyId: string; title: string; attempts: Attempt[]; codePass: boolean }[]
  calls: number
  cachedCalls: number
}

export interface StoryInputs {
  posts: boolean // a post on X is among the texts: the post rules go with every call
  texts: StoryText[]
  subjects: string[]
  base: string
  schema: object
  jctx: JudgeContext
}

/** Everything a story's model calls and judge need, rebuilt the same way at write and verify time. */
export function storyInputs(c: BoundCandidate, ctx: RunCtx): StoryInputs {
  const topics = ctx.topics.map((t) => t.name)
  const texts = buildTexts(c, ctx)
  const subjects = subjectsForCandidate(c, ctx)
  const posts = texts.some((t) => { const r = getItem(t.itemId); return !!r && isPost(r) })
  const primary = getItem(c.primary)!
  const src = ctx.sourceById.get(primary.source_id)!
  const base = writerPrompt({
    topics,
    subjects,
    title: c.title,
    train: c.versions.length > 1 ? { product: src.productName ?? primary.product ?? src.name, versions: c.versions } : undefined,
    texts: texts.map(promptText),
    posts,
  })
  const versions = c.versions.length > 1 ? c.versions.filter(isReleaseId) : []
  // a story from a post is what its author says, attributed by handle
  const author = isPost(primary) ? metaOf(primary).by : undefined
  // the schema and the judge know topics by id only; the reader's names stay data
  const ids = topicIds(topics)
  return { posts, texts, subjects, base, schema: writerSchema(ids), jctx: { texts: Object.fromEntries(texts.map((t) => [t.label, t.body])), cutShort: texts.filter((t) => t.truncated).map((t) => t.label), subjects, topics: ids, speakers: Object.fromEntries(texts.map((t) => [t.label, t.speaker])), ...(versions.length > 1 ? { versions } : {}), ...(author ? { author } : {}) } }
}

/** One writer call and its code verdict. Throws only for a writer failure (with a code). */
export async function writeOnce(ctx: RunCtx, c: BoundCandidate, inp: StoryInputs, prompt: string, label: string): Promise<{ attempt: Attempt; raw: object; cached: boolean }> {
  const t0 = performance.now()
  const r = await cachedComplete(ctx.writer, 'write', WRITER_SYSTEM, prompt, inp.schema, label, ctx.cfg.model, undefined, WRITER_SYSTEM_EARLIER)
  const draft = toDraft(r.output)
  const res = judge(structuredClone(draft), assembleStory(draft, c, inp.texts, ctx), inp.jctx)
  return { attempt: { draft, failures: res.failures, codes: res.codes, flags: res.flags.length, cached: r.cached, model: r.model, ms: Math.round(performance.now() - t0), evidence: r.evidence }, raw: r.output, cached: r.cached }
}

export type WrittenStory = WriteOut['stories'][number]

/** Write one candidate: the first draft, and one rewrite if the code judge fails it. */
export async function writeStory(ctx: RunCtx, c: BoundCandidate, tally: { calls: number; cachedCalls: number }): Promise<WrittenStory> {
  const attempts: Attempt[] = []
  let inp: StoryInputs | null = null
  try {
    inp = storyInputs(c, ctx)
  } catch (e) {
    if (!(e instanceof BindingError)) throw e
    attempts.push({ draft: null, failures: ['the primary text bound to this story is missing'], flags: 0, cached: false, model: null, ms: 0, error: 'unbound' })
  }
  let prompt = inp?.base ?? ''
  for (let i = 0; inp && i < 2; i++) {
    const t0 = performance.now()
    try {
      const w = await writeOnce(ctx, c, inp, prompt, `write ${c.storyId}${i ? ' (rewrite)' : ''}`)
      if (w.cached) tally.cachedCalls++
      else tally.calls++
      attempts.push(w.attempt)
      if (!w.attempt.failures.length) break
      prompt = retryPrompt(inp.base, w.raw, w.attempt.codes ?? [])
    } catch (e: any) {
      tally.calls++
      attempts.push({ draft: null, failures: [`writer failed: ${e?.code ?? 'error'}`], flags: 0, cached: false, model: null, ms: Math.round(performance.now() - t0), error: `writer-${e?.code ?? 'error'}` })
      // F2: a writer that timed out or failed is asked once more, with the same prompt; a logged-out
      // writer is not (every call would fail the same way)
      if (i > 0 || /logged-out|login|auth/.test(String(e?.code ?? ''))) break
    }
  }
  const codePass = !!attempts.at(-1)?.draft && attempts.at(-1)!.failures.length === 0
  const a = attempts.map((x) => `${x.error ? x.error : x.failures.length ? `fail(${x.failures.length})` : `pass${x.flags ? ` (${x.flags} flagged)` : ''}`}${x.cached ? ' cached' : ` ${(x.ms / 1000).toFixed(0)}s`}`).join(', then ')
  console.log(`         ${codePass ? 'ok  ' : 'FAIL'} ${c.storyId}: ${a}`)
  return { storyId: c.storyId, title: c.title, attempts, codePass }
}

export async function writeStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const edit = loadStage<EditOut>(ctx, 'edit')
  const out: WriteOut = { stories: [], calls: 0, cachedCalls: 0 }
  for (const pick of edit.picks) {
    const c = withMerged(ft.candidates.find((x) => x.storyId === pick.id)!, edit, ft.candidates)
    out.stories.push(await writeStory(ctx, c, out))
  }
  const passed = out.stories.filter((s) => s.codePass).length
  return { out, line: `${out.stories.length} stories written, ${passed} passed the code judge, ${out.stories.filter((s) => s.attempts.length > 1).length} needed a rewrite; ${out.calls} model calls, ${out.cachedCalls} answers reused` }
}
