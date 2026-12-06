// The code judge. Findings 1, 2 and 9 of docs/reviews/2026-12-05-codex-pipeline.md: each
// mutation the review made to a passing story must now be rejected by code, or (where code cannot
// decide) flagged so that only the verifier can let it through (see verify.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { judge, sentences, hardTokens, hasToken, norm, normaliseSegments, toDraft, adviceProblem, negations, type StoryDraft, type JudgeContext } from '../src/stages/judge.ts'
import { validateEdition } from '../../shared/edition.ts'

import { T1, T2, ctx, good, asStory } from './fixtures/codex-story.ts'

const run = (d: StoryDraft, c = ctx) => judge(d, asStory(d), c)
const has = (r: { failures: string[] }, s: string) => assert.ok(r.failures.some((f) => f.includes(s)), `expected a failure containing "${s}", got:\n${r.failures.join('\n')}`)

test('a story whose every sentence is supported passes', () => {
  const r = run(good())
  assert.deepEqual(r.failures, [])
  assert.deepEqual(r.flags, [])
  assert.equal(r.pass, true)
  assert.equal(r.sentences.length, 8)
  assert.equal(r.stats.advice, 1)
})

// ---------- the review's five mutations ----------

test('finding 1, mutation 1: a reversed claim with a genuine snippet is flagged; only the verifier can clear it', () => {
  const d = good()
  d.details[0] = 'Remote plugin installs never verify the digest and signature of signed archives.'
  d.claims[6].sentence = d.details[0]
  const r = run(d)
  assert.equal(r.pass, false)
  assert.ok(r.flags.some((f) => f.flag.startsWith('negation differs')), JSON.stringify(r.flags))
  // even when everything else is fine, the flag blocks until the verifier answers "supported"
  assert.equal(r.codePass, true)
})

test('finding 1, mutation 2: a claim covering only part of the sentence no longer covers it', () => {
  const d = good()
  d.details[0] = 'Remote plugin installs verify the digest and signature of signed archives and grant lifetime support.'
  d.claims[6].sentence = 'Remote plugin installs verify the digest and signature of signed archives.'
  const r = run(d)
  assert.equal(r.pass, false)
  has(r, 'no claim for this details sentence')
  has(r, 'claim for a details sentence that is not in the story')
})

test('finding 1, mutation 2b: with an exact claim, the appended benefit is flagged for the verifier', () => {
  const d = good()
  d.details[0] = 'Remote plugin installs verify the digest and signature of signed archives and grant lifetime support.'
  d.claims[6].sentence = d.details[0]
  const r = run(d)
  assert.equal(r.pass, false)
  assert.ok(r.flags.some((f) => f.flag.includes('grant') && f.flag.includes('lifetime')), JSON.stringify(r.flags))
})

test('finding 1, mutation 3: a smaller version inside a bigger one fails (6.0.0 is not in 16.0.0)', () => {
  const d = good()
  d.details[1] = 'The CLI ships with ripgrep 6.0.0.'
  d.claims[7] = { field: 'details', sentence: d.details[1], snippet: 'The CLI now ships with ripgrep', text: 'T1' }
  const r = run(d)
  assert.equal(r.pass, false)
  has(r, '"6.0.0" is not in T1 as a whole token')
})

test('finding 2, mutation 4: an invented struck old state has no snippet and fails', () => {
  const d = good()
  d.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'charged for every query ' }, { t: 'ins', s: 'now starts a Cloud chat with `codex --cloud`' }, { t: 'text', s: ' and reopens one later.' }] }
  let r = run(d)
  has(r, 'no claim for this deltaOld sentence')
  // a claim with an invented snippet does not help either
  d.claims.push({ field: 'deltaOld', sentence: 'charged for every query', snippet: 'Codex CLI charged for every query', text: 'T1' })
  r = run(d)
  has(r, 'snippet not in the fetched text (T1)')
  // a real old state, sourced, passes the code judge
  d.delta.segments[1] = { t: 'del', s: 'started Cloud chats only from the web app ' }
  d.claims[d.claims.length - 1] = { field: 'deltaOld', sentence: 'started Cloud chats only from the web app', snippet: 'Previously, Cloud chats could only be started from the web app.', text: 'T1' }
  r = run(d)
  assert.deepEqual(r.failures, [])
})

test('finding 2, mutation 5: a false sentence labelled advice fails (no writer-declared exemption)', () => {
  const d = good()
  d.why = '`codex exec` now honors configured approvals for new chats. Cloud chats are free forever.'
  d.claims[5] = { field: 'why', sentence: 'Cloud chats are free forever.', snippet: '', text: '' }
  const r = run(d)
  assert.equal(r.pass, false)
  has(r, 'must be an instruction to the reader')
})

// ---------- the rest of findings 1, 2, 9 ----------

test('finding 9: a snippet must be in the text its label names, not another', () => {
  const d = good()
  d.details.push('The approval policy is inherited by forks.')
  d.claims.push({ field: 'details', sentence: 'The approval policy is inherited by forks.', snippet: 'says the approval policy is inherited by forks', text: 'T1' })
  const r = run(d)
  has(r, 'snippet is in T2, not in T1 as cited')
  d.claims[d.claims.length - 1].text = 'T2'
  assert.deepEqual(run(d).failures, [])
})

test('a hard token must be in the cited text, not merely in some text', () => {
  const t = { ...ctx, texts: { T1, T2: T2 + '\nThe CLI ships with ripgrep 17.0.0.' } }
  const d = good()
  d.details[1] = 'The CLI ships with ripgrep 17.0.0.'
  d.claims[7] = { field: 'details', sentence: d.details[1], snippet: 'The CLI now ships with ripgrep', text: 'T1' }
  has(run(d, t), '"17.0.0" is not in T1 as a whole token')
})

test('two claims for one sentence fail; each sentence takes exactly one', () => {
  const d = good()
  d.claims.push({ ...d.claims[6] })
  has(run(d), '2 claims for one details sentence')
})

test('advice: an instruction with a number, a date or an unknown name fails', () => {
  const corpus = norm(T1)
  assert.equal(adviceProblem('Check your approval settings.', 1, corpus), null)
  assert.equal(adviceProblem('If you script `codex exec`, check your approval settings.', 1, corpus), null)
  assert.match(adviceProblem('Check your approval settings.', 0, corpus)!, /first sentence/)
  assert.match(adviceProblem('Plan to upgrade within 30 days.', 1, corpus)!, /number/)
  assert.match(adviceProblem('Plan the upgrade before December.', 1, corpus)!, /date/)
  assert.match(adviceProblem('Check whether Kubernetes jobs still pass.', 1, corpus)!, /Kubernetes/)
  assert.match(adviceProblem('Upgrading is safe.', 1, corpus)!, /instruction/)
})

test('two advice sentences fail', () => {
  const d = good()
  d.why += ' Review your scripts.'
  d.claims.push({ field: 'why', sentence: 'Review your scripts.', snippet: '', text: '' })
  has(run(d), '2 advice sentences; at most one')
})

test('hard tokens match on token boundaries', () => {
  const t = norm('Ships ripgrep 16.0.0, flag --cloud-env and v2.1.337. Costs $20 per month (25% off).')
  assert.equal(hasToken(t, '16.0.0'), true)
  assert.equal(hasToken(t, '6.0.0'), false)
  assert.equal(hasToken(t, '16.0'), false)
  assert.equal(hasToken(t, '2.1.337'), true)
  assert.equal(hasToken(t, 'v2.1.337'), true)
  assert.equal(hasToken(t, '2.1.33'), false)
  assert.equal(hasToken(t, '--cloud'), false)
  assert.equal(hasToken(t, '--cloud-env'), true)
  assert.equal(hasToken(t, '$20'), true)
  assert.equal(hasToken(t, '25'), true)
  assert.equal(hasToken(t, '2'), false)
})

test('polarity groups', () => {
  assert.deepEqual(negations('X never verifies Y'), ['not'])
  assert.deepEqual(negations("X doesn't verify Y"), ['not'])
  assert.deepEqual(negations('X verifies Y'), [])
  assert.deepEqual(negations('The API drops support for v1'), ['remove'])
})

// ---------- the writing rules (design reviews) ----------

test('the delta opens with the organisation or product a reader recognises', () => {
  const d = good()
  d.delta = { kind: 'added', segments: [{ t: 'text', s: 'Cloud chats ' }, { t: 'ins', s: 'now start from the terminal' }, { t: 'text', s: '.' }] }
  d.claims[1].sentence = 'Cloud chats now start from the terminal.'
  has(run(d), 'delta must open with the organisation or product')
  const g = { ...ctx, subjects: ['Google', 'Gemini API', 'Gemini'] }
  const e = good()
  e.delta = { kind: 'added', segments: [{ t: 'text', s: 'Interactions API ' }, { t: 'ins', s: 'now starts a Cloud chat with `codex --cloud`' }, { t: 'text', s: '.' }] }
  assert.ok(judge(e, asStory(e), g).failures.some((f) => f.includes('delta must open with')))
  e.delta.segments[0].s = 'Gemini Interactions API '
  assert.ok(!judge(e, asStory(e), g).failures.some((f) => f.includes('delta must open with')))
})

test('an inserted phrase starts with its verb, at a phrase boundary', () => {
  const d = good()
  d.delta = { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI now starts a Cloud chat with ' }, { t: 'ins', s: 'the `codex --cloud` flag' }, { t: 'text', s: '.' }] }
  d.claims[1].sentence = 'Codex CLI now starts a Cloud chat with the `codex --cloud` flag.'
  const r = run(d)
  has(r, 'must start with its verb')
  has(r, 'sits inside a phrase')
})

test('segments carry their own spaces: normalised in code, valid for the contract', () => {
  const segs = normaliseSegments([
    { t: 'text', s: 'Anthropic and OpenAI' },
    { t: 'del', s: 'planned their migration for later' },
    { t: 'ins', s: 'now target the first half of 2027' },
    { t: 'text', s: '.' },
  ])
  assert.equal(segs.map((g) => g.s).join(''), 'Anthropic and OpenAI planned their migration for later now target the first half of 2027.')
  assert.equal(segs[1].s.endsWith(' '), true, 'the struck phrase and the inserted phrase never touch')
  const e: any = { schemaVersion: 1, number: 1, date: '2026-12-06', generatedAt: '2026-12-06T00:00:00Z', window: { from: '2026-12-04T00:00:00Z', to: '2026-12-06T00:00:00Z' }, counts: { sourcesRead: 1, itemsSeen: 1, routine: 0, kept: 1, cut: 0 }, stories: [{ ...asStory(good()), delta: { kind: 'changed', segments: segs } }], trims: [], noise: [] }
  assert.deepEqual(validateEdition(e), [])
  const raw = toDraft({ delta: { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI can now' }, { t: 'ins', s: 'start Cloud chats' }, { t: 'text', s: '.' }] } })
  assert.equal(raw.delta.segments.map((g) => g.s).join(''), 'Codex CLI can now start Cloud chats.')
})

test('the first sentence of why stands alone', () => {
  const d = good()
  d.why = 'These approvals now apply to `codex exec` for new chats. Check your approval settings if you script `codex exec`.'
  d.claims[4].sentence = 'These approvals now apply to `codex exec` for new chats.'
  has(run(d), 'the first sentence of why must stand alone')
})

test('whatChanged does not restate the delta', () => {
  const d = good()
  d.whatChanged = 'Codex CLI now starts a Cloud chat with `codex --cloud` and reopens one later. `codex resume --cloud` reopens a Cloud chat, and `--env` picks the environment.'
  d.claims[2] = { field: 'whatChanged', sentence: 'Codex CLI now starts a Cloud chat with `codex --cloud` and reopens one later.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' }
  has(run(d), 'whatChanged opens by restating the delta')
})

test('style: em dashes, selling words and unknown topics fail', () => {
  const d = good()
  d.why = '`codex exec` now honors configured approvals for new chats — a powerful change. Check your approval settings if you script `codex exec`.'
  d.claims[4].sentence = '`codex exec` now honors configured approvals for new chats — a powerful change.'
  d.topic = 'Fun'
  const r = run(d)
  has(r, 'why has an em dash')
  has(r, 'selling word "powerful"')
  has(r, 'topic "Fun"')
})

test('a quote must be verbatim and about the story', () => {
  const d = good()
  d.quote = { text: 'Remote plugin installs are now safe.', source: 'x' }
  has(run(d), 'quote is not verbatim')
  const e = good()
  const texts = { ...ctx.texts, T1: T1 + '\nThe earlier checkpoint performed best on this sample, even as reward trended upward.' }
  e.quote = { text: 'The earlier checkpoint performed best on this sample, even as reward trended upward.', source: 'x' }
  has(judge(e, asStory(e), { ...ctx, texts }), 'quote shares no word')
})

test('helpers: sentences, hard tokens, normalisation', () => {
  assert.deepEqual(sentences('Claude Code 2.1.337 shipped. It adds e.g. hooks. Done.'), ['Claude Code 2.1.337 shipped.', 'It adds e.g. hooks.', 'Done.'])
  assert.deepEqual(hardTokens('Run `codex --cloud` on 0.174.0 with CLAUDE_CODE_X=1 and --env, 25% off.').sort(), ['--env', '0.174.0', '1', '25%', 'CLAUDE_CODE_X', 'codex --cloud'].sort())
  assert.equal(norm('NIST’s  “post-quantum”\n`standards`'), 'nist\'s "post-quantum" standards')
})
