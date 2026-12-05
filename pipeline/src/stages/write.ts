// Stage 8, write. One model call per story, one at a time. The writer sees only fetched text and
// returns the story's fields with a verbatim snippet for every factual sentence. Each draft goes
// straight to the judge; a draft that fails gets one retry with the failures listed.
import { cachedComplete } from '../modelCache.ts'
import { WRITER_SYSTEM, writerPrompt, retryPrompt, writerSchema } from '../prompts.ts'
import { buildTexts, subjectsForCandidate, assembleStory, toDraft } from '../story.ts'
import { judge, type StoryDraft } from './judge.ts'
import { loadStage, type RunCtx } from '../run.ts'
import { getItem } from '../items.ts'
import type { FullTextOut } from './fulltext.ts'
import type { EditOut } from './edit.ts'

export interface Attempt {
  draft: StoryDraft
  failures: string[]
  cached: boolean
  model: string | null
  ms: number
  error?: string
}
export interface WriteOut {
  stories: { storyId: string; title: string; attempts: Attempt[]; pass: boolean }[]
  calls: number
  cachedCalls: number
}

export async function writeStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const edit = loadStage<EditOut>(ctx, 'edit')
  const topics = ctx.topics.map((t) => t.name)
  const schema = writerSchema(topics)
  const out: WriteOut = { stories: [], calls: 0, cachedCalls: 0 }
  for (const pick of edit.picks) {
    const c = ft.candidates.find((x) => x.storyId === pick.id)!
    const texts = buildTexts(c, ctx)
    const subjects = subjectsForCandidate(c, ctx)
    const primary = getItem(c.primary)!
    const src = ctx.sourceById.get(primary.source_id)!
    const base = writerPrompt({
      topics,
      subjects,
      title: c.title,
      train: c.versions.length > 1 ? { product: src.productName ?? primary.product ?? src.name, versions: c.versions } : undefined,
      texts: texts.map((t) => ({ label: t.label, role: t.role, body: t.body, truncated: t.truncated })),
    })
    const jctx = { texts: Object.fromEntries(texts.map((t) => [t.label, t.body])), subjects, topics }
    const attempts: Attempt[] = []
    let prompt = base
    for (let i = 0; i < 2; i++) {
      const t0 = performance.now()
      try {
        const r = await cachedComplete(ctx.writer, 'write', WRITER_SYSTEM, prompt, schema, `write ${c.storyId}${i ? ' (retry)' : ''}`, ctx.cfg.model)
        if (r.cached) out.cachedCalls++
        else out.calls++
        const draft = toDraft(r.output)
        const res = judge(draft, assembleStory(draft, c, texts, ctx), jctx)
        attempts.push({ draft, failures: res.failures, cached: r.cached, model: r.model, ms: Math.round(performance.now() - t0) })
        if (res.pass) break
        prompt = retryPrompt(base, r.output, res.failures)
      } catch (e: any) {
        out.calls++
        attempts.push({ draft: null as any, failures: [`writer error: ${String(e?.message ?? e).slice(0, 200)}`], cached: false, model: null, ms: Math.round(performance.now() - t0), error: String(e?.message ?? e) })
      }
    }
    const pass = attempts.at(-1)!.failures.length === 0
    out.stories.push({ storyId: c.storyId, title: c.title, attempts, pass })
    const a = attempts.map((x) => `${x.failures.length ? `fail(${x.failures.length})` : 'pass'}${x.cached ? ' cached' : ` ${(x.ms / 1000).toFixed(0)}s`}`).join(', then ')
    console.log(`         ${pass ? 'ok  ' : 'FAIL'} ${c.storyId}: ${a}`)
  }
  const passed = out.stories.filter((s) => s.pass).length
  return { out, line: `${out.stories.length} stories written, ${passed} passed the judge, ${out.stories.filter((s) => s.attempts.length > 1).length} needed a retry; ${out.calls} model calls, ${out.cachedCalls} answers reused` }
}
