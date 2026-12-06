// The code judge. Findings 1, 2 and 9 of docs/reviews/2026-12-05-codex-pipeline.md: each
// mutation the review made to a passing story must now be rejected by code, or (where code cannot
// decide) flagged so that only the verifier can let it through (see verify.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { judge, sentences, hardTokens, hasToken, norm, normaliseSegments, toDraft, negations, resolveQuote, storySentences, deltaOldText, FAILURE_RULES, type StoryDraft, type JudgeContext } from '../src/stages/judge.ts'
import { validateEdition } from '../../shared/edition.ts'

import { T1, T2, ctx, good, asStory } from './fixtures/codex-story.ts'

const run = (d: StoryDraft, c = ctx) => judge(d, asStory(d), c)
const has = (r: { failures: string[] }, s: string) => assert.ok(r.failures.some((f) => f.includes(s)), `expected a failure containing "${s}", got:\n${r.failures.join('\n')}`)
const code = (r: { codes: { code: string }[] }, c: string) => assert.ok(r.codes.some((f) => f.code === c), `expected code ${c}, got ${r.codes.map((f) => f.code).join(', ')}`)

test('a story whose every sentence is supported passes', () => {
  const r = run(good())
  assert.deepEqual(r.failures, [])
  assert.deepEqual(r.flags, [])
  assert.equal(r.pass, true)
  assert.equal(r.sentences.length, 7) // A1: no separate headline sentence
  // the quote is the source's own sentence, found by code from the writer's words
  assert.deepEqual(r.quote && { text: r.quote.text, label: r.quote.label }, { text: 'Previously, Cloud chats could only be started from the web app.', label: 'T1' })
})

// ---------- the review's five mutations ----------

test('finding 1, mutation 1: a reversed claim with a genuine snippet is flagged; only the verifier can clear it', () => {
  const d = good()
  d.details[0] = 'Remote plugin installs never verify the digest and signature of signed archives.'
  d.claims[6].sentence = d.details[0]
  const r = run(d)
  assert.equal(r.pass, false)
  assert.ok(r.flags.some((f) => f.flag === 'negation-differs'), JSON.stringify(r.flags))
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
  assert.ok(r.flags.some((f) => f.flag === 'novel-words'), JSON.stringify(r.flags))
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
  d.claims.push({ field: 'deltaOld', sentence: 'Codex CLI charged for every query.', snippet: 'Codex CLI charged for every query', text: 'T1' })
  r = run(d)
  has(r, 'snippet not in the fetched text (T1)')
  // a real old state, sourced, with only the change marked, passes the code judge
  d.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'could not ' }, { t: 'ins', s: 'can' }, { t: 'text', s: ' start a Cloud chat with `codex --cloud`.' }] }
  d.claims[1].sentence = 'Codex CLI can start a Cloud chat with `codex --cloud`.'
  d.claims[d.claims.length - 1] = { field: 'deltaOld', sentence: 'Codex CLI could not start a Cloud chat with `codex --cloud`.', snippet: 'Previously, Cloud chats could only be started from the web app.', text: 'T1' }
  r = run(d)
  assert.deepEqual(r.failures, [])
})

test('finding 2, mutation 5 and residual row 2: a false fact inside an instruction fails in code; no sentence goes without a snippet', () => {
  // no snippet: fails, whatever the sentence looks like
  const d = good()
  d.why = 'Reopen a Cloud chat later with `codex resume --cloud`. Check your billing settings because cloud chats are free forever.'
  d.claims[5] = { field: 'why', sentence: 'Check your billing settings because cloud chats are free forever.', snippet: '', text: '' }
  let r = run(d)
  assert.equal(r.codePass, false)
  code(r, 'no-snippet')
  // a genuine but unrelated snippet: the words the text never says fail
  d.claims[5] = { field: 'why', sentence: 'Check your billing settings because cloud chats are free forever.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' }
  r = run(d)
  assert.equal(r.codePass, false)
  code(r, 'novel-words')
})

test('defect 4: a quote is published as whole source sentences in the source\'s own characters', () => {
  // the qualifier comes back: the writer's fragment snaps to the complete sentence
  let q = resolveQuote({ text: 'Cloud chats could only be started from the web app.', label: 'T1' }, ctx.texts)
  assert.equal(q.quote!.text, 'Previously, Cloud chats could only be started from the web app.')
  assert.match(q.quote!.context, /The CLI now ships with ripgrep 16\.0\.0\. Previously, Cloud chats/)
  // case changes in a command do not survive: the source's characters are published
  q = resolveQuote({ text: 'START A CLOUD CHAT WITH `CODEX --CLOUD`', label: 'T1' }, ctx.texts)
  assert.match(q.quote!.text, /^Start a Cloud chat with `codex --cloud`/)
  // the metadata header is never quoted; a passage not in the source is dropped, the story stays
  assert.equal(resolveQuote({ text: 'Codex CLI 0.174.0', label: 'T1' }, { T1: 'Title: Codex CLI 0.174.0\nSource: x\n\nNothing else.' }).quote, null)
  const d = good()
  d.quote = { text: 'Remote plugin installs are now safe.', label: 'T1' }
  const r = run(d)
  assert.equal(r.quote, null)
  assert.match(r.quoteDropped!, /not found/)
  assert.equal(r.codePass, true, 'a bad quote drops the quote, not the story')
})

test('defect 4: a "changed" delta claims and verifies its complete old reading', () => {
  const d = good()
  d.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'had no such command ' }, { t: 'ins', s: 'now starts Cloud chats from the terminal' }, { t: 'text', s: ' and reopens them later.' }] }
  assert.equal(deltaOldText(d.delta), 'Codex CLI had no such command and reopens them later.')
  assert.equal(storySentences(d).find((s) => s.field === 'deltaOld')!.sentence, 'Codex CLI had no such command and reopens them later.')
  // whatever the writer's claim says, the sentence checked (and sent to the verifier) is the whole old reading
  d.claims[1].sentence = 'Codex CLI now starts Cloud chats from the terminal and reopens them later.'
  d.claims.push({ field: 'deltaOld', sentence: 'had no such command', snippet: 'Previously, Cloud chats could only be started from the web app.', text: 'T1' })
  const r = run(d)
  assert.equal(r.sentences.find((s) => s.field === 'deltaOld')!.sentence, 'Codex CLI had no such command and reopens them later.')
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

test('every failure is a typed code with a fixed rule; draft words travel only as untrusted detail', () => {
  const d = good()
  d.details[1] = 'The CLI ships with ripgrep 6.0.0.'
  d.claims[7] = { field: 'details', sentence: d.details[1], snippet: 'The CLI now ships with ripgrep', text: 'T1' }
  const r = run(d)
  const f = r.codes.find((c) => c.code === 'token-missing')!
  assert.deepEqual({ field: f.field, n: f.n }, { field: 'details', n: 2 })
  assert.equal(f.untrusted, '6.0.0')
  for (const c of r.codes) assert.ok(c.code in FAILURE_RULES, c.code)
})

test('do not send the reader to the docs for what the text answers', () => {
  const d = good()
  d.details[1] = 'See the release notes for the ripgrep version.'
  d.claims[7] = { field: 'details', sentence: d.details[1], snippet: 'The CLI now ships with ripgrep 16.0.0.', text: 'T1' }
  code(run(d), 'docs-pointer')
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

test('critic: the delta without its strike is a whole sentence; no "now" leading an insert; why adds to the headline; the quote does not repeat it', () => {
  const d = good()
  d.delta = { kind: 'removed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'has the old cloud prompt' }, { t: 'text', s: '.' }] }
  d.claims[1].sentence = 'Codex CLI.'
  code(run(d), 'delta-no-verb')
  const e = good()
  e.delta.segments[1] = { t: 'ins', s: 'now starts a Cloud chat with `codex --cloud`' }
  e.claims[1].sentence = 'Codex CLI now starts a Cloud chat with `codex --cloud`.'
  code(run(e), 'ins-now')
  const f = good()
  f.why = 'Codex CLI 0.174.0 starts Cloud chats with `codex --cloud`. `codex exec` now honors configured approvals for new chats.'
  f.claims[4] = { field: 'why', sentence: 'Codex CLI 0.174.0 starts Cloud chats with `codex --cloud`.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' }
  code(run(f), 'why-restates-headline')
  // A1: a headline the writer wrote on its own is never judged or published: the delta is the headline
  const g = good()
  g.headline = 'Codex CLI Cloud chats could start only from the web app before'
  const r = run(g)
  assert.ok(!r.sentences.some((x) => x.field === 'headline'))
  assert.ok(!r.failures.some((x) => x.includes('Cloud chats could start only')))
})

test('the delta: at most 110 characters, a 5-word strike, a 9-word insert, and only the change marked', () => {
  const d = good()
  d.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'started Cloud chats only from the web app ' }, { t: 'ins', s: 'now starts Cloud chats from the terminal with `codex --cloud` today' }, { t: 'text', s: ' and reopens one later.' }] }
  const r = run(d)
  code(r, 'delta-long')
  code(r, 'del-long')
  code(r, 'ins-long')
  code(r, 'marks-share-words')
})

test('a release train names the versions it covers', () => {
  const d = good()
  const r = run(d, { ...ctx, versions: ['0.175.0', '0.174.0'] })
  code(r, 'train-versions')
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
  const e: any = { schemaVersion: 1, number: 1, date: '2026-12-06', generatedAt: '2026-12-06T00:00:00Z', window: { from: '2026-12-04T00:00:00Z', to: '2026-12-06T00:00:00Z' }, counts: { sourcesRead: 1, itemsSeen: 1, routine: 0, kept: 1, cut: 0, merged: 0 }, stories: [{ ...asStory(good()), delta: { kind: 'changed', segments: segs } }], trims: [], noise: [] }
  assert.deepEqual(validateEdition(e), [])
  // the post-quantum draft of 2026-12-06: a lone space between the strike and the insert
  const pq = normaliseSegments([{ t: 'text', s: "Anthropic and OpenAI's own systems migration " }, { t: 'del', s: 'is several years out' }, { t: 'text', s: ' ' }, { t: 'ins', s: 'ends in the first half of 2027' }, { t: 'text', s: '.' }])
  assert.deepEqual(pq.map((g) => g.t), ['text', 'del', 'ins', 'text'])
  assert.equal(pq[1].s, 'is several years out ')
  const raw = toDraft({ delta: { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI can now' }, { t: 'ins', s: 'start Cloud chats' }, { t: 'text', s: '.' }] } })
  assert.equal(raw.delta.segments.map((g) => g.s).join(''), 'Codex CLI can now start Cloud chats.')
})

test('the first sentence of why stands alone', () => {
  const d = good()
  d.why = 'It can now start a Cloud chat with `codex --cloud`. `codex exec` now honors configured approvals for new chats.'
  d.claims[4].sentence = 'It can now start a Cloud chat with `codex --cloud`.'
  code(run(d), 'why-pronoun')
})

test('whatChanged does not restate the delta', () => {
  const d = good()
  d.whatChanged = 'Codex CLI starts a Cloud chat with `codex --cloud`. `--env` picks the environment for a Cloud chat.'
  d.claims[2] = { field: 'whatChanged', sentence: 'Codex CLI starts a Cloud chat with `codex --cloud`.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' }
  has(run(d), 'whatChanged opens by restating the delta')
})

test('style: em dashes, selling words and unknown topics fail', () => {
  const d = good()
  d.why = 'Reopen a Cloud chat later with `codex resume --cloud`. `codex exec` now honors configured approvals for new chats — a powerful change.'
  d.claims[5].sentence = '`codex exec` now honors configured approvals for new chats — a powerful change.'
  d.topic = 'Fun'
  const r = run(d)
  has(r, 'why has an em dash')
  has(r, 'selling word "powerful"')
  has(r, 'topic "Fun"')
})

test('a quote about something else is dropped', () => {
  const e = good()
  const texts = { ...ctx.texts, T1: T1 + '\nThe earlier checkpoint performed best on this sample, even as reward trended upward.' }
  e.quote = { text: 'The earlier checkpoint performed best on this sample, even as reward trended upward.', label: 'T1' }
  const r = judge(e, asStory(e), { ...ctx, texts })
  assert.equal(r.quote, null)
  assert.match(r.quoteDropped!, /shares no word/)
})

test('helpers: sentences, hard tokens, normalisation', () => {
  assert.deepEqual(sentences('Claude Code 2.1.337 shipped. It adds e.g. hooks. Done.'), ['Claude Code 2.1.337 shipped.', 'It adds e.g. hooks.', 'Done.'])
  assert.deepEqual(hardTokens('Run `codex --cloud` on 0.174.0 with CLAUDE_CODE_X=1 and --env, 25% off.').sort(), ['--env', '0.174.0', '1', '25%', 'CLAUDE_CODE_X', 'codex --cloud'].sort())
  assert.equal(norm('NIST’s  “post-quantum”\n`standards`'), 'nist\'s "post-quantum" standards')
})

test('third design review: a command stacked onto the subject is a writing failure in the delta', () => {
  const d = good()
  d.delta = { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI `codex --cloud` runs ' }, { t: 'ins', s: 'start a Cloud chat' }, { t: 'text', s: '.' }] }
  d.claims[1].sentence = 'Codex CLI `codex --cloud` runs start a Cloud chat.'
  code(run(d), 'delta-stacked-subject')
  assert.ok(!run(good()).failures.some((f) => f.includes('stacked')))
})

test('review 3 #3: kind "removed" is off for the slice: the writer cannot ask for it and the judge rejects it', async () => {
  const { writerSchema } = await import('../src/prompts.ts')
  assert.ok(!(writerSchema(['x']).properties.delta as any).properties.kind.enum.includes('removed'))
  const d = good()
  d.delta = { kind: 'removed', segments: [{ t: 'text', s: 'Codex CLI starts a Cloud chat with `codex --cloud`' }, { t: 'del', s: ' and from the web app' }, { t: 'text', s: '.' }] }
  d.claims[1].sentence = 'Codex CLI starts a Cloud chat with `codex --cloud`.'
  code(run(d), 'delta-removed')
})

test('review 3 #4: a quote that ends where a capped text was cut short is dropped: the next clause may qualify it', () => {
  const body = 'Title: X\nSource: y\n\nCloud chats start from the terminal. They are free for now. Pricing changes in 2027 for'
  const q = { text: 'They are free for now.', label: 'T1' }
  assert.ok(resolveQuote(q, { T1: body }).quote, 'whole text: kept')
  const r = resolveQuote(q, { T1: body }, new Set(['T1']))
  assert.equal(r.quote, null)
  assert.match(r.dropped!, /cut short/)
})
