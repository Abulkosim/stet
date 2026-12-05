import { test } from 'node:test'
import assert from 'node:assert/strict'
import { judge, sentences, hardTokens, norm, type StoryDraft, type JudgeContext } from '../src/stages/judge.ts'
import type { Story } from '../../shared/edition.ts'

const T1 = `Title: Codex CLI 0.174.0
Source: openai/codex releases
Published: December 4, 2026

New Features
Start a Cloud chat with \`codex --cloud\` and reopen one with \`codex resume --cloud\`; use \`--env <ENV_ID>\` to pick the environment.
\`codex exec\` now honors configured approvals for new chats and inherits the saved policy and reviewer when resuming or forking.
Remote plugin installs and updates verify the digest and signature of signed archives before extracting files.
The CLI now ships with ripgrep 16.0.0.`

const ctx: JudgeContext = { texts: { T1 }, subjects: ['OpenAI', 'Codex CLI', 'Codex'], topics: ['Agents & coding tools', 'Models'] }

function good(): StoryDraft {
  return {
    topic: 'Agents & coding tools',
    headline: 'Codex CLI 0.174.0 starts Cloud chats from the terminal',
    delta: {
      kind: 'added',
      segments: [
        { t: 'text', s: 'Codex CLI can now ' },
        { t: 'ins', s: 'start a Cloud chat with `codex --cloud`' },
        { t: 'text', s: ' and reopen one later.' },
      ],
    },
    whatChanged: 'OpenAI released Codex CLI 0.174.0 on December 4. `codex --cloud` starts a Cloud chat and `codex resume --cloud` reopens one.',
    why: '`codex exec` now honors configured approvals for new chats. Check your approval settings if you script it.',
    details: ['Remote plugin installs verify the digest and signature of signed archives.', 'The CLI ships with ripgrep 16.0.0.'],
    quote: { text: 'Remote plugin installs and updates verify the digest and signature of signed archives before extracting files.', source: 'Codex 0.174.0 release notes' },
    claims: [
      { field: 'headline', sentence: 'Codex CLI 0.174.0 starts Cloud chats from the terminal', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' },
      { field: 'delta', sentence: 'Codex CLI can now start a Cloud chat with `codex --cloud` and reopen one later.', snippet: 'Start a Cloud chat with codex --cloud and reopen one with codex resume --cloud', text: 'T1' },
      { field: 'whatChanged', sentence: 'OpenAI released Codex CLI 0.174.0 on December 4.', snippet: 'Published: December 4, 2026', text: 'T1' },
      { field: 'whatChanged', sentence: '`codex --cloud` starts a Cloud chat and `codex resume --cloud` reopens one.', snippet: 'reopen one with `codex resume --cloud`', text: 'T1' },
      { field: 'why', sentence: '`codex exec` now honors configured approvals for new chats.', snippet: 'codex exec now honors configured approvals for new chats', text: 'T1' },
      { field: 'why', sentence: 'Check your approval settings if you script it.', snippet: '', text: '', advice: true },
      { field: 'details', sentence: 'Remote plugin installs verify the digest and signature of signed archives.', snippet: 'verify the digest and signature of signed archives', text: 'T1' },
      { field: 'details', sentence: 'The CLI ships with ripgrep 16.0.0.', snippet: 'The CLI now ships with ripgrep 16.0.0.', text: 'T1' },
    ],
  }
}

function asStory(d: StoryDraft): Story {
  return {
    id: 'codex-cli-0-174-0',
    topic: d.topic,
    headline: d.headline,
    delta: d.delta,
    why: d.why,
    whatChanged: d.whatChanged,
    details: d.details,
    quote: d.quote ?? undefined,
    primary: { name: 'openai/codex releases', kind: 'release', url: 'https://github.com/openai/codex/releases/tag/rust-v0.174.0' },
    alsoIn: [],
    evidence: 'full',
    readMinutes: 1,
  }
}

const run = (d: StoryDraft) => judge(d, asStory(d), ctx)

test('a story whose every sentence is supported passes', () => {
  const r = run(good())
  assert.deepEqual(r.failures, [])
  assert.equal(r.pass, true)
  assert.equal(r.stats.snippetsFound, r.stats.snippetsChecked)
})

test('a story with an unsupported sentence fails', () => {
  const d = good()
  d.details.push('Codex CLI now runs twice as fast on Windows.')
  d.claims.push({ field: 'details', sentence: 'Codex CLI now runs twice as fast on Windows.', snippet: 'runs twice as fast on Windows', text: 'T1' })
  const r = run(d)
  assert.equal(r.pass, false)
  assert.ok(r.failures.some((f) => f.startsWith('snippet not in the fetched text')), r.failures.join('\n'))
})

test('a sentence with no claim at all fails', () => {
  const d = good()
  d.whatChanged += ' It also adds a dark theme.'
  const r = run(d)
  assert.equal(r.pass, false)
  assert.ok(r.failures.some((f) => f.includes('no claim supports this whatChanged sentence')), r.failures.join('\n'))
})

test('an invented version number fails even with a real snippet', () => {
  const d = good()
  d.details[1] = 'The CLI ships with ripgrep 17.0.0.'
  d.claims[7].sentence = d.details[1]
  const r = run(d)
  assert.ok(r.failures.some((f) => f.includes('"17.0.0" does not appear')), r.failures.join('\n'))
})

test('a snippet that shares no word with its sentence fails', () => {
  const d = good()
  d.claims[7].snippet = 'Start a Cloud chat with'
  const r = run(d)
  assert.ok(r.failures.some((f) => f.startsWith('snippet shares no word')), r.failures.join('\n'))
})

test('delta must name the subject before the first mark (amendment 1)', () => {
  const d = good()
  d.delta = { kind: 'added', segments: [{ t: 'text', s: 'You can now ' }, { t: 'ins', s: 'start a Cloud chat' }, { t: 'text', s: ' from the terminal.' }] }
  d.claims[1].sentence = 'You can now start a Cloud chat from the terminal.'
  const r = run(d)
  assert.ok(r.failures.some((f) => f.startsWith('delta must name its subject')), r.failures.join('\n'))
})

test('delta kind rules come from the contract', () => {
  const d = good()
  d.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'ins', s: 'starts Cloud chats' }, { t: 'text', s: '.' }] }
  d.claims[1].sentence = 'Codex CLI starts Cloud chats.'
  const r = run(d)
  assert.ok(r.failures.some((f) => f.includes('changed needs del and ins')), r.failures.join('\n'))
})

test('em dashes, selling words and unknown topics fail', () => {
  const d = good()
  d.why = '`codex exec` now honors configured approvals for new chats — a powerful change. Check your approval settings if you script it.'
  d.claims[4].sentence = '`codex exec` now honors configured approvals for new chats — a powerful change.'
  d.topic = 'Fun'
  const r = run(d)
  assert.ok(r.failures.some((f) => f === 'why has an em dash'), r.failures.join('\n'))
  assert.ok(r.failures.some((f) => f.includes('selling word "powerful"')), r.failures.join('\n'))
  assert.ok(r.failures.some((f) => f.startsWith('topic "Fun"')), r.failures.join('\n'))
})

test('advice is only allowed in why', () => {
  const d = good()
  d.claims[7] = { ...d.claims[7], snippet: '', text: '', advice: true }
  const r = run(d)
  assert.ok(r.failures.some((f) => f.startsWith('advice without a source is only allowed in why')), r.failures.join('\n'))
})

test('a quote must be verbatim', () => {
  const d = good()
  d.quote = { text: 'Remote plugin installs are now safe.', source: 'x' }
  const r = run(d)
  assert.ok(r.failures.some((f) => f.startsWith('quote is not verbatim')), r.failures.join('\n'))
})

test('helpers: sentences, hard tokens, normalisation', () => {
  assert.deepEqual(sentences('Claude Code 2.1.337 shipped. It adds e.g. hooks. Done.'), ['Claude Code 2.1.337 shipped.', 'It adds e.g. hooks.', 'Done.'])
  assert.deepEqual(hardTokens('Run `codex --cloud` on 0.174.0 with CLAUDE_CODE_X=1 and --env, 25% off.').sort(), ['--env', '0.174.0', '25%', 'CLAUDE_CODE_X', 'codex --cloud'].sort())
  assert.equal(norm('NIST’s  “post-quantum”\n`standards`'), 'nist\'s "post-quantum" standards')
})

test('a verbatim quote that is not about the story fails', () => {
  const d = good()
  const texts = { T1: T1 + '\nThe earlier checkpoint performed best on this sample, even as reward trended upward.' }
  d.quote = { text: 'The earlier checkpoint performed best on this sample, even as reward trended upward.', source: 'x' }
  const r = judge(d, asStory(d), { ...ctx, texts })
  assert.ok(r.failures.some((f) => f.startsWith('quote shares no word')), r.failures.join('\n'))
})
