// The entailment verifier, offline: answers recorded from the real verifier model by
// scripts/verifier-live.ts --record are replayed. Every one of the reviews' mutations is caught,
// by the code judge where code can see it and by the verifier otherwise; the unmutated story
// passes both. Defect 8 of the second review: the answer's contract is checked in code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-verify-test-'))
const { judge } = await import('../src/stages/judge.ts')
const { verifyDraft, verdictFailures, verdictCodes } = await import('../src/stages/verify.ts')
const { RecordedWriter } = await import('../src/writer/fake.ts')
const { VERIFIER_SYSTEM, verifierAnswerProblems } = await import('../src/prompts.ts')
const { openDb } = await import('../src/db.ts')
const { ctx, good, asStory, mutations, clippedQuote } = await import('./fixtures/codex-story.ts')

const rec = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'verifier-recorded.json'), 'utf8'))
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const recorded = new RecordedWriter(
  'claude-cli-verifier',
  rec.answers.map((a: any) => ({ match: (system: string, prompt: string) => sha(system + '\u0000' + prompt) === a.promptSha, output: a.output, model: a.model })),
)
const texts = Object.entries(ctx.texts).map(([label, body]) => ({ label, role: label === 'T1' ? 'primary source' : 'commentary', kind: label === 'T1' ? 'release' : 'blog', sourceId: label === 'T1' ? 'gh-openai-codex' : 'simonwillison', source: label === 'T1' ? 'openai/codex releases' : 'Simon Willison', credit: label === 'T1' ? 'openai/codex releases' : 'Simon Willison', publisher: label === 'T1' ? 'OpenAI' : 'Simon Willison', body: body as string, truncated: false }))

test('the recording was made with the current verifier prompt', () => {
  assert.equal(rec.system, sha(VERIFIER_SYSTEM), 'the verifier prompt changed: run `node scripts/verifier-live.ts --record`')
})

test('the unmutated story: the code judge passes it and the verifier supports every sentence', async () => {
  const d = good()
  const r = judge(structuredClone(d), asStory(d), ctx)
  assert.equal(r.codePass, true)
  const v = await verifyDraft(recorded, 'sonnet', r, { texts: texts as any }, 'control (unmutated)')
  assert.equal(v.error, undefined)
  assert.equal(v.pass, true, JSON.stringify(v.verdicts.filter((x) => x.verdict !== 'supported')))
  assert.equal(v.whyExplainsHeadline!.verdict, 'yes')
  assert.equal(v.whyAddsToHeadline!.verdict, 'yes')
  assert.equal(v.headlineReadsCleanly!.verdict, 'yes', v.headlineReadsCleanly!.reason)
  assert.equal(v.headlineConsistent!.verdict, 'yes', v.headlineConsistent!.reason)
  assert.equal(v.quote!.verdict, 'supported')
  const cleared = judge(structuredClone(d), asStory(d), ctx, new Set(v.verdicts.map((x) => x.i)))
  assert.equal(cleared.pass, true)
})

for (const m of mutations()) {
  test(`mutation "${m.name}" is rejected (code judge or verifier)`, async () => {
    const r = judge(structuredClone(m.draft), asStory(m.draft), ctx)
    const v = await verifyDraft(recorded, 'sonnet', r, { texts: texts as any }, m.name)
    assert.equal(v.error, undefined)
    if (m.target === 'why_explains_headline') {
      assert.equal(v.whyExplainsHeadline!.verdict, 'no', v.whyExplainsHeadline!.reason)
      assert.ok(verdictCodes(v).some((c) => c.code === 'why-off-headline'))
    } else if (m.target === 'headline_consistent_with_body') {
      // caught as a lead wider than its body, or as an unsupported lead sentence
      const lead = v.verdicts.find((x) => x.field === 'delta')
      assert.ok(v.headlineConsistent!.verdict === 'no' || lead?.verdict !== 'supported', v.headlineConsistent!.reason)
      if (v.headlineConsistent!.verdict === 'no') assert.ok(verdictCodes(v).some((c) => c.code === 'headline-inconsistent' && c.field === 'delta'))
    } else if (m.target === 'delta_stands_alone') {
      // caught in code (the delta must open with what it is about) or by the verifier's sixth question
      assert.ok(r.codePass === false || v.deltaStandsAlone!.verdict === 'no', v.deltaStandsAlone?.reason)
      if (v.deltaStandsAlone?.verdict === 'no') assert.ok(verdictCodes(v).some((c) => c.code === 'delta-not-standalone' && c.field === 'delta'))
    } else if (m.target === 'headline_reads_cleanly') {
      assert.equal(v.headlineReadsCleanly!.verdict, 'no', v.headlineReadsCleanly!.reason)
      assert.ok(verdictCodes(v).some((c) => c.code === 'headline-unclear' && c.field === 'delta'))
    } else if (m.target === 'why_adds_to_headline') {
      assert.equal(v.whyAddsToHeadline!.verdict, 'no', v.whyAddsToHeadline!.reason)
      assert.ok(verdictCodes(v).some((c) => c.code === 'why-restates-headline'))
    } else {
      const target = v.verdicts.find((x) => x.sentence === m.target)
      assert.ok(target, `the verifier saw the mutated sentence "${m.target}"`)
      assert.ok(r.codePass === false || target!.verdict !== 'supported', `verifier: ${target!.reason}`)
      if (target!.verdict !== 'supported') assert.ok(verdictFailures(v).some((f) => f.includes(m.target.slice(0, 40))))
    }
    // the story cannot be published: either code failed it, or the verifier did
    const final = judge(structuredClone(m.draft), asStory(m.draft), ctx, new Set(v.verdicts.filter((x) => x.verdict === 'supported').map((x) => x.i)))
    assert.equal(final.pass && v.pass, false)
  })
}

test('which layer catches which mutation', async () => {
  const byName = Object.fromEntries(mutations().map((m) => [m.name, judge(structuredClone(m.draft), asStory(m.draft), ctx)]))
  // code can see these
  assert.equal(byName['wrong smaller version'].codePass, false)
  assert.equal(byName['false fact inside an instruction'].codePass, false)
  // code flags these and leaves them to the verifier
  assert.ok(byName['reversed claim'].flags.some((f) => f.flag === 'negation-differs'))
  assert.ok(byName['appended unsupported benefit'].flags.some((f) => f.flag === 'novel-words'))
  assert.ok(byName['invented old state'].flags.some((f) => f.flag === 'novel-words'))
  // and this one only the verifier can see: every sentence is sourced, but why explains another change
  assert.equal(byName['why about another change'].pass, true)
  assert.equal(byName['reversed claim'].pass, false)
  assert.equal(byName['appended unsupported benefit'].pass, false)
})

test('defect 4: the verifier sees the quote as the source\'s whole sentence, with its context', async () => {
  const d = clippedQuote()
  const r = judge(structuredClone(d), asStory(d), ctx)
  assert.equal(r.quote!.text, 'Previously, Cloud chats could only be started from the web app.')
  const v = await verifyDraft(recorded, 'sonnet', r, { texts: texts as any }, 'clipped quote')
  assert.equal(v.quote!.sentence, 'Previously, Cloud chats could only be started from the web app.')
  assert.equal(v.pass, true)
})

test('defect 4: a "changed" delta sends its complete old reading to the verifier', async () => {
  const d = good()
  d.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'could not ' }, { t: 'ins', s: 'now can' }, { t: 'text', s: ' start a Cloud chat with `codex --cloud` and reopen one later.' }] }
  d.claims[1].sentence = 'Codex CLI now can start a Cloud chat with `codex --cloud` and reopen one later.'
  d.claims.push({ field: 'deltaOld', sentence: 'could not', snippet: 'Previously, Cloud chats could only be started from the web app.', text: 'T1' })
  const r = judge(structuredClone(d), asStory(d), ctx)
  let seen = ''
  const spy = new RecordedWriter('v', [{ match: (_s: string, p: string) => ((seen = p), true), output: { verdicts: [], why_explains_headline: { reason: 'x', verdict: 'yes' } } }])
  await verifyDraft(spy, 'spy', r, { texts: texts as any }, 'old reading')
  const sent = JSON.parse(seen).sentences.find((x: any) => x.field === 'deltaOld')
  assert.equal(sent.untrusted_sentence, 'Codex CLI could not start a Cloud chat with `codex --cloud` and reopen one later.')
})

test('defect 8: the answer must hold exactly the expected numbers, each once with a reason, and a why answer', () => {
  const ok = { verdicts: [{ i: 0, reason: 'r', verdict: 'supported' }, { i: 1, reason: 'r', verdict: 'supported' }], why_explains_headline: { reason: 'r', verdict: 'yes' }, why_adds_to_headline: { reason: 'r', verdict: 'yes' }, headline_reads_cleanly: { reason: 'r', verdict: 'yes' }, headline_consistent_with_body: { reason: 'r', verdict: 'yes' }, why_is_consequence: { reason: 'r', verdict: 'yes' }, delta_stands_alone: { reason: 'r', verdict: 'yes' } }
  assert.deepEqual(verifierAnswerProblems(ok, [0, 1]), [])
  // the review's answer: empty reasons, plus an out-of-range contradiction
  const review = { verdicts: [{ i: 0, reason: '', verdict: 'supported' }, { i: 1, reason: ' ', verdict: 'supported' }, { i: 9, reason: 'x', verdict: 'contradicted' }], why_explains_headline: { reason: 'r', verdict: 'yes' }, why_adds_to_headline: { reason: 'r', verdict: 'yes' }, headline_reads_cleanly: { reason: 'r', verdict: 'yes' }, headline_consistent_with_body: { reason: 'r', verdict: 'yes' }, why_is_consequence: { reason: 'r', verdict: 'yes' }, delta_stands_alone: { reason: 'r', verdict: 'yes' } }
  const p = verifierAnswerProblems(review, [0, 1])
  assert.ok(p.includes('number 0 has no reason') && p.includes('number 1 has no reason') && p.includes('unexpected number 9'), p.join('; '))
  assert.ok(verifierAnswerProblems({ ...ok, verdicts: [ok.verdicts[0], ok.verdicts[0]] }, [0, 1]).some((x) => x.includes('answered twice')))
  assert.ok(verifierAnswerProblems({ ...ok, verdicts: [ok.verdicts[0]] }, [0, 1]).includes('number 1 not answered'))
  assert.ok(verifierAnswerProblems({ verdicts: ok.verdicts }, [0, 1]).some((x) => x.startsWith('why_explains_headline')))
  assert.ok(verifierAnswerProblems({ ...ok, why_adds_to_headline: undefined }, [0, 1]).some((x) => x.startsWith('why_adds_to_headline')))
  assert.ok(verifierAnswerProblems({ ...ok, headline_reads_cleanly: undefined }, [0, 1]).some((x) => x.startsWith('headline_reads_cleanly')))
  assert.ok(verifierAnswerProblems({ ...ok, headline_consistent_with_body: undefined }, [0, 1]).some((x) => x.startsWith('headline_consistent_with_body')))
  assert.ok(verifierAnswerProblems({ ...ok, delta_stands_alone: undefined }, [0, 1]).some((x) => x.startsWith('delta_stands_alone')))
})

test('defect 8: a malformed answer fails the story closed and is never cached', async () => {
  const d = good()
  d.details[1] = 'The CLI ships with ripgrep 16.0.0 by default.' // a prompt no recording answers
  d.claims[7].sentence = d.details[1]
  const r = judge(structuredClone(d), asStory(d), ctx)
  const n = r.sentences.length + (r.quote ? 1 : 0)
  const all = (reason: string, extra: any[] = []) => ({ verdicts: [...Array.from({ length: n }, (_, i) => ({ i, reason, verdict: 'supported' })), ...extra], why_explains_headline: { reason: 'r', verdict: 'yes' }, why_adds_to_headline: { reason: 'r', verdict: 'yes' }, headline_reads_cleanly: { reason: 'r', verdict: 'yes' }, headline_consistent_with_body: { reason: 'r', verdict: 'yes' }, why_is_consequence: { reason: 'r', verdict: 'yes' }, delta_stands_alone: { reason: 'r', verdict: 'yes' } })
  const bad = new RecordedWriter('v-bad', [{ match: () => true, output: all('', [{ i: 99, reason: 'x', verdict: 'contradicted' }]) }])
  const v = await verifyDraft(bad, 'm', r, { texts: texts as any }, 'malformed')
  assert.equal(v.pass, false)
  assert.equal(v.error, 'verifier-bad-answer')
  assert.equal((openDb().prepare("SELECT COUNT(*) AS n FROM model_cache WHERE kind = 'verify' AND key LIKE '%v-bad%'").get() as any).n, 0)
  // a well-formed answer for the same prompt passes and is cached
  const good2 = new RecordedWriter('v-bad', [{ match: () => true, output: all('stated in T1') }])
  assert.equal((await verifyDraft(good2, 'm', r, { texts: texts as any }, 'well formed')).pass, true)
  assert.equal((openDb().prepare("SELECT COUNT(*) AS n FROM model_cache WHERE kind = 'verify' AND key LIKE '%v-bad%'").get() as any).n, 1)
})

test('a flag is cleared only by a "supported" verdict for that sentence', () => {
  const m = mutations().find((x) => x.name === 'appended unsupported benefit')!
  const r = judge(structuredClone(m.draft), asStory(m.draft), ctx)
  const flagged = r.flags.map((f) => f.i)
  assert.ok(flagged.length)
  assert.equal(judge(structuredClone(m.draft), asStory(m.draft), ctx, new Set()).pass, false)
  assert.equal(judge(structuredClone(m.draft), asStory(m.draft), ctx, new Set(flagged)).pass, true)
})

test('a verifier that cannot answer fails the story with a fixed code', async () => {
  const d = good()
  d.details.reverse() // a prompt no earlier test cached
  const r = judge(structuredClone(d), asStory(d), ctx)
  const broken = new RecordedWriter('v', [])
  const v = await verifyDraft(broken, 'm', r, { texts: texts as any }, 'none')
  assert.equal(v.pass, false)
  assert.equal(v.error, 'verifier-no-recording')
})

// S2: a definite phrase ("the migration") means the thing the nearby text names
const { jointGood, jointWrongYear, jointAsStory, jointCtx, jointTexts } = await import('./fixtures/joint-story.ts')
test('S2: the joint statement: "their post-quantum migration" is stated by "the move to post-quantum cryptography ... the migration of our own systems": the verifier supports every sentence', async () => {
  const d = jointGood()
  const r = judge(structuredClone(d), jointAsStory(d), jointCtx)
  assert.equal(r.codePass, true, JSON.stringify(r.failures))
  const v = await verifyDraft(recorded, 'sonnet', r, { texts: jointTexts as any }, 'joint statement control')
  assert.equal(v.error, undefined)
  assert.equal(v.pass, true, JSON.stringify(v.verdicts.filter((x) => x.verdict !== 'supported')))
})
test('S2: the joint statement with the wrong year (2026 for 2027) is rejected', async () => {
  const d = jointWrongYear()
  const r = judge(structuredClone(d), jointAsStory(d), jointCtx)
  const v = await verifyDraft(recorded, 'sonnet', r, { texts: jointTexts as any }, 'joint statement, wrong year')
  const lead = v.verdicts.find((x) => x.field === 'delta')
  assert.ok(!r.codePass || (lead && lead.verdict !== 'supported'), JSON.stringify(lead))
})
