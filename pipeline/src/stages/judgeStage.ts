// Stage 9 as its own step: re-judge every written story against the bound texts, from scratch.
// The write stage already used the judge to decide on a rewrite; this pass is the code gate
// before the verifier, and it records the evidence for the provenance file.
import { judge, type JudgeResult } from './judge.ts'
import { assembleStory, BindingError } from '../story.ts'
import { storyInputs } from './write.ts'
import { loadStage, type RunCtx } from '../run.ts'
import type { FullTextOut } from './fulltext.ts'
import type { WriteOut, Attempt } from './write.ts'
import { withMerged, type EditOut } from './edit.ts'
import type { Story } from '../../../shared/edition.ts'

export interface JudgedStory {
  storyId: string
  codePass: boolean
  attempts: Omit<Attempt, 'draft'>[]
  result: JudgeResult | null
  story: Story | null
  draft: Attempt['draft']
  texts: { label: string; itemId: string; url: string; chars: number; truncated: boolean; file: string; digest: string; evidence: string }[]
  subjects: string[]
  error?: string
}
export interface JudgeOut {
  stories: JudgedStory[]
}

/** Judge one written story against its bound texts, from scratch. */
export function judgeOne(ctx: RunCtx, c: FullTextOut['candidates'][number], s: WriteOut['stories'][number]): JudgedStory {
  const last = s.attempts.at(-1)
  const base: JudgedStory = { storyId: s.storyId, codePass: false, attempts: s.attempts.map(({ draft, ...a }) => a), result: null, story: null, draft: last?.draft ?? null, texts: [], subjects: [] }
  try {
    const inp = storyInputs(c, ctx)
    base.texts = inp.texts.map((t) => ({ label: t.label, itemId: t.itemId, url: t.url, chars: t.chars, truncated: t.truncated, file: t.file, digest: t.digest, evidence: t.evidence }))
    base.subjects = inp.subjects
    if (last?.draft) {
      base.story = assembleStory(last.draft, c, inp.texts, ctx)
      base.result = judge(structuredClone(last.draft), base.story, inp.jctx)
      base.codePass = base.result.codePass
    }
  } catch (e) {
    if (!(e instanceof BindingError)) throw e
    base.error = 'unbound'
  }
  return base
}

export function judgeStage(ctx: RunCtx) {
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const w = loadStage<WriteOut>(ctx, 'write')
  const out: JudgeOut = { stories: [] }
  const edit = loadStage<EditOut>(ctx, 'edit')
  for (const s of w.stories) out.stories.push(judgeOne(ctx, withMerged(ft.candidates.find((x) => x.storyId === s.storyId)!, edit, ft.candidates), s))
  const pass = out.stories.filter((s) => s.codePass)
  const snippets = pass.reduce((n, s) => n + (s.result?.stats.snippetsFound ?? 0), 0)
  const flagged = pass.reduce((n, s) => n + (s.result?.flags.length ?? 0), 0)
  return { out, line: `${pass.length}/${out.stories.length} stories pass the code judge (${snippets} snippets found in their cited texts, ${flagged} sentences flagged for the verifier); ${out.stories.length - pass.length} go on to the verify stage's rewrite rules` }
}
