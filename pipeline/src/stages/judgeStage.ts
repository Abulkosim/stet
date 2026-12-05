// Stage 9 as its own step: re-judge every written story against the texts on disk, from scratch.
// The write stage already used the judge to decide on a retry; this pass is the gate that decides
// what may be published, and it records the evidence for data/editions/<date>.provenance.json.
import { judge, type JudgeResult } from './judge.ts'
import { buildTexts, subjectsForCandidate, assembleStory } from '../story.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { FullTextOut } from './fulltext.ts'
import type { WriteOut } from './write.ts'
import type { Story } from '../../../shared/edition.ts'

export interface JudgedStory {
  storyId: string
  pass: boolean
  attempts: { failures: string[]; cached: boolean; model: string | null; ms: number }[]
  result: JudgeResult | null
  story: Story | null
  texts: { label: string; itemId: string; url: string; chars: number; truncated: boolean }[]
  subjects: string[]
}
export interface JudgeOut {
  stories: JudgedStory[]
}

export function judgeStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const w = loadStage<WriteOut>(ctx, 'write')
  const topics = ctx.topics.map((t) => t.name)
  const out: JudgeOut = { stories: [] }
  for (const s of w.stories) {
    const c = ft.candidates.find((x) => x.storyId === s.storyId)!
    const texts = buildTexts(c, ctx)
    const subjects = subjectsForCandidate(c, ctx)
    const last = s.attempts.at(-1)!
    let result: JudgeResult | null = null
    let story: Story | null = null
    if (last.draft) {
      story = assembleStory(last.draft, c, texts, ctx)
      result = judge(structuredClone(last.draft), story, { texts: Object.fromEntries(texts.map((t) => [t.label, t.body])), subjects, topics })
    }
    out.stories.push({
      storyId: s.storyId,
      pass: !!result?.pass,
      attempts: s.attempts.map((a) => ({ failures: a.failures, cached: a.cached, model: a.model, ms: a.ms })),
      result,
      story,
      texts: texts.map((t) => ({ label: t.label, itemId: t.itemId, url: t.url, chars: t.chars, truncated: t.truncated })),
      subjects,
    })
  }
  const pass = out.stories.filter((s) => s.pass)
  const snippets = pass.reduce((n, s) => n + (s.result?.stats.snippetsFound ?? 0), 0)
  return { out, line: `${pass.length}/${out.stories.length} stories pass (${snippets} snippets found verbatim); ${out.stories.length - pass.length} go to the trims as "could not verify"` }
}
