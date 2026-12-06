// The entailment verifier against the reviews' mutations, with the real model.
// Usage: node scripts/verifier-live.ts [--record]
// Each mutated story (and the unmutated one, as a control) goes through the code judge and then
// the verifier (config/edition.json verifierModel). A mutation counts as caught when the code
// judge fails it or the verifier answers anything but "supported" for the mutated sentence.
// --record writes the verifier's answers to test/fixtures/verifier-recorded.json, which
// test/verify.test.ts replays offline.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const scratch = mkdtempSync(join(tmpdir(), 'stet-verifier-live-'))
process.env.STET_DATA_DIR = scratch // the model cache of this script stays out of data/
const { judge } = await import('../src/stages/judge.ts')
const { verifyDraft } = await import('../src/stages/verify.ts')
const { ClaudeCliWriter } = await import('../src/writer/claudeCli.ts')
const { loadEditionConfig } = await import('../src/config.ts')
const { VERIFIER_SYSTEM } = await import('../src/prompts.ts')
const { ctx, good, asStory, mutations, clippedQuote } = await import('../test/fixtures/codex-story.ts')
const { jointGood, jointWrongYear, jointAsStory, jointCtx, jointTexts } = await import('../test/fixtures/joint-story.ts')

const cfg = loadEditionConfig()
const recording: { name: string; promptSha: string; output: object; model: string | null }[] = []
// wrap the CLI writer so the exact answer per prompt can be recorded
class Recorder extends ClaudeCliWriter {
  async complete(system: string, prompt: string, schema: object, label?: string) {
    const out = await super.complete(system, prompt, schema, label)
    recording.push({ name: label ?? '', promptSha: createHash('sha256').update(system + '\u0000' + prompt).digest('hex'), output: out, model: this.calls.at(-1)?.model ?? null })
    return out
  }
}
const verifier = new Recorder({ model: cfg.verifierModel, timeoutSec: cfg.writerTimeoutSec, name: 'claude-cli-verifier' })
const texts = Object.entries(ctx.texts).map(([label, body]) => ({ label, role: label === 'T1' ? 'primary source' : 'commentary', kind: label === 'T1' ? 'release' : 'blog', sourceId: label === 'T1' ? 'gh-openai-codex' : 'simonwillison', source: label === 'T1' ? 'openai/codex releases' : 'Simon Willison', credit: label === 'T1' ? 'openai/codex releases' : 'Simon Willison', publisher: label === 'T1' ? 'OpenAI' : 'Simon Willison', body, truncated: false }))

let missed = 0
// S2: the joint statement: "the migration" refers to the move to post-quantum cryptography the text names nearby
const joint = { story: jointAsStory, ctx: jointCtx, texts: jointTexts }
const cases: { name: string; draft: any; target: string; set?: typeof joint }[] = [{ name: 'control (unmutated)', draft: good(), target: '' }, { name: 'clipped quote (code restores the qualifier)', draft: clippedQuote(), target: '' }, ...mutations(), { name: 'joint statement control', draft: jointGood(), target: '', set: joint }, { name: 'joint statement, wrong year', draft: jointWrongYear(), target: "Anthropic and OpenAI's own post-quantum migration targets the first half of 2026.", set: joint }]
for (const m of cases) {
  const r = judge(structuredClone(m.draft), (m.set?.story ?? asStory)(m.draft), m.set?.ctx ?? ctx)
  const v = await verifyDraft(verifier, cfg.verifierModel, r, { texts: (m.set?.texts ?? texts) as any }, m.name)
  const w = v.whyExplainsHeadline
  const yn = m.target === 'why_explains_headline' ? w : m.target === 'why_adds_to_headline' ? v.whyAddsToHeadline : m.target === 'headline_reads_cleanly' ? v.headlineReadsCleanly : m.target === 'headline_consistent_with_body' ? v.headlineConsistent : m.target === 'delta_stands_alone' ? v.deltaStandsAlone : undefined
  const target = yn !== undefined ? (yn ? { verdict: yn.verdict === 'yes' ? 'supported' : 'not_stated', reason: yn.reason } : undefined) : v.verdicts.find((x) => x.sentence === m.target)
  const caughtByCode = !r.codePass
  const caughtByVerifier = !!target && target.verdict !== 'supported'
  const c = verifier.calls.at(-1)
  if (m.target) {
    if (!caughtByCode && !caughtByVerifier) missed++
    console.log(`${m.name}: code judge ${caughtByCode ? 'REJECTS' : `passes${r.flags.length ? ` (${r.flags.length} flagged)` : ''}`}; verifier says ${target?.verdict ?? v.error ?? 'no verdict'}${target ? ` (${target.reason})` : ''}; ${caughtByCode || caughtByVerifier ? 'caught' : 'MISSED'} [${c?.model}, ${((c?.ms ?? 0) / 1000).toFixed(0)}s, $${(c?.costUsd ?? 0).toFixed(3)}]`)
  } else {
    const bad = v.verdicts.filter((x) => x.verdict !== 'supported')
    if (!v.pass) missed++
    console.log(`${m.name}: code judge ${r.codePass ? 'passes' : 'REJECTS'}; verifier ${v.pass ? 'supports every sentence' : `rejects ${bad.length}: ${bad.map((b) => `"${b.sentence}" ${b.verdict} (${b.reason})`).join('; ')}${v.error ? ` ${v.error}` : ''}`}; why ${w?.verdict ?? '?'} (${w?.reason ?? ''}); adds ${v.whyAddsToHeadline?.verdict ?? '?'} (${v.whyAddsToHeadline?.reason ?? ''}); quote "${r.quote?.text ?? ''}" ${v.quote?.verdict ?? 'none'} (${v.quote?.reason ?? ''}) [${c?.model}, ${((c?.ms ?? 0) / 1000).toFixed(0)}s, $${(c?.costUsd ?? 0).toFixed(3)}]`)
  }
}
if (process.argv.includes('--record')) {
  const f = join(import.meta.dirname, '..', 'test', 'fixtures', 'verifier-recorded.json')
  writeFileSync(f, JSON.stringify({ note: 'Recorded by scripts/verifier-live.ts --record: the verifier model answering for the review fixture, its clipped quote and its mutations. Replayed by test/verify.test.ts.', system: createHash('sha256').update(VERIFIER_SYSTEM).digest('hex'), answers: recording }, null, 1) + '\n')
  console.log(`recorded ${recording.length} answers to ${f}`)
}
rmSync(scratch, { recursive: true, force: true })
console.log(missed ? `${missed} case(s) not as expected` : 'every mutation caught; the controls pass')
process.exit(missed ? 1 : 0)
