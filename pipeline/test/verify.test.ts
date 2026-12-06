// The entailment verifier, offline: answers recorded from the real verifier model by
// scripts/verifier-live.ts --record are replayed. Every one of the review's five mutations is
// caught, by the code judge where code can see it and by the verifier otherwise; the unmutated
// story passes both.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-verify-test-'))
const { judge } = await import('../src/stages/judge.ts')
const { verifyDraft, verdictFailures } = await import('../src/stages/verify.ts')
const { RecordedWriter } = await import('../src/writer/fake.ts')
const { VERIFIER_SYSTEM } = await import('../src/prompts.ts')
const { ctx, good, asStory, mutations } = await import('./fixtures/codex-story.ts')

const rec = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'verifier-recorded.json'), 'utf8'))
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const recorded = new RecordedWriter(
  'claude-cli-verifier',
  rec.answers.map((a: any) => ({ match: (system: string, prompt: string) => sha(system + '\u0000' + prompt) === a.promptSha, output: a.output, model: a.model })),
)
const texts = Object.entries(ctx.texts).map(([label, body]) => ({ label, role: label === 'T1' ? 'primary source, openai/codex releases (release)' : 'commentary, Simon Willison (post)', body: body as string, truncated: false }))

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
  const cleared = judge(structuredClone(d), asStory(d), ctx, new Set(v.verdicts.map((x) => x.i)))
  assert.equal(cleared.pass, true)
})

for (const m of mutations()) {
  test(`mutation "${m.name}" is rejected (code judge or verifier)`, async () => {
    const r = judge(structuredClone(m.draft), asStory(m.draft), ctx)
    const v = await verifyDraft(recorded, 'sonnet', r, { texts: texts as any }, m.name)
    const target = v.verdicts.find((x) => x.sentence === m.target)
    assert.ok(target, `the verifier saw the mutated sentence "${m.target}"`)
    assert.notEqual(target!.verdict, 'supported', `verifier: ${target!.reason}`)
    assert.equal(v.pass, false)
    // the story cannot be published: either code failed it, or the verifier cleared nothing
    const final = judge(structuredClone(m.draft), asStory(m.draft), ctx, new Set(v.verdicts.filter((x) => x.verdict === 'supported').map((x) => x.i)))
    assert.equal(final.pass && v.pass, false)
    assert.ok(verdictFailures(v).some((f) => f.includes(m.target.slice(0, 40))))
  })
}

test('which layer catches which mutation', async () => {
  const byName = Object.fromEntries(mutations().map((m) => [m.name, judge(structuredClone(m.draft), asStory(m.draft), ctx)]))
  // code can see these
  assert.equal(byName['wrong smaller version'].codePass, false)
  assert.equal(byName['invented old state'].codePass, false)
  assert.equal(byName['false sentence labelled advice'].codePass, false)
  // code flags these and leaves them to the verifier
  assert.ok(byName['reversed claim'].flags.some((f) => f.flag.startsWith('negation differs')))
  assert.ok(byName['appended unsupported benefit'].flags.some((f) => f.flag.includes('lifetime')))
  assert.equal(byName['reversed claim'].pass, false)
  assert.equal(byName['appended unsupported benefit'].pass, false)
})

test('a missing or repeated verdict counts as not stated', async () => {
  const d = good()
  const r = judge(structuredClone(d), asStory(d), ctx)
  const partial = new RecordedWriter('v', [{ match: () => true, output: { verdicts: [{ i: 0, reason: 'ok', verdict: 'supported' }, { i: 1, reason: 'ok', verdict: 'supported' }, { i: 1, reason: 'again', verdict: 'supported' }] } }])
  const v = await verifyDraft(partial, 'm', r, { texts: texts as any }, 'partial')
  assert.equal(v.pass, false)
  assert.equal(v.verdicts.find((x) => x.i === 1)!.verdict, 'not_stated')
  assert.equal(v.verdicts.find((x) => x.i === 2)!.reason, 'no verdict given')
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
