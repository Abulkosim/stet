// The Codex CLI 0.174.0 story the review mutated (findings 1, 2, 9), its texts, and the five
// mutations. Shared by test/judge.test.ts, test/verify.test.ts and scripts/verifier-live.ts.
import type { StoryDraft, JudgeContext } from '../../src/stages/judge.ts'
import type { Story } from '../../../shared/edition.ts'

export const T1 = `Title: Codex CLI 0.174.0
Source: openai/codex releases
Published: December 4, 2026

New Features
Start a Cloud chat with \`codex --cloud\` and reopen one with \`codex resume --cloud\`; use \`--env <ENV_ID>\` to pick the environment.
\`codex exec\` now honors configured approvals for new chats and inherits the saved policy and reviewer when resuming or forking.
Remote plugin installs and updates verify the digest and signature of signed archives before extracting files.
The CLI now ships with ripgrep 16.0.0.
Previously, Cloud chats could only be started from the web app.`
export const T2 = `Title: Notes
Source: Simon Willison

Only this second text says the approval policy is inherited by forks.`

export const ctx: JudgeContext = { texts: { T1, T2 }, subjects: ['OpenAI', 'Codex CLI', 'Codex'], topics: ['Agents & coding tools', 'Models'] }

export function good(): StoryDraft {
  return {
    topic: 'Agents & coding tools',
    headline: 'Codex CLI 0.174.0 adds Cloud chats',
    delta: {
      kind: 'added',
      segments: [
        { t: 'text', s: 'Codex CLI ' },
        { t: 'ins', s: 'now starts a Cloud chat with `codex --cloud`' },
        { t: 'text', s: ' and reopens one later.' },
      ],
    },
    whatChanged: 'OpenAI published Codex CLI 0.174.0 on December 4, 2026. `codex resume --cloud` reopens a Cloud chat, and `--env` picks the environment.',
    why: '`codex exec` now honors configured approvals for new chats. Check your approval settings if you script `codex exec`.',
    details: ['Remote plugin installs verify the digest and signature of signed archives.', 'The CLI ships with ripgrep 16.0.0.'],
    quote: { text: 'Remote plugin installs and updates verify the digest and signature of signed archives before extracting files.', source: 'Codex 0.174.0 release notes' },
    claims: [
      { field: 'headline', sentence: 'Codex CLI 0.174.0 adds Cloud chats', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' },
      { field: 'delta', sentence: 'Codex CLI now starts a Cloud chat with `codex --cloud` and reopens one later.', snippet: 'Start a Cloud chat with codex --cloud and reopen one with codex resume --cloud', text: 'T1' },
      { field: 'whatChanged', sentence: 'OpenAI published Codex CLI 0.174.0 on December 4, 2026.', snippet: 'Title: Codex CLI 0.174.0 Source: openai/codex releases Published: December 4, 2026', text: 'T1' },
      { field: 'whatChanged', sentence: '`codex resume --cloud` reopens a Cloud chat, and `--env` picks the environment.', snippet: 'reopen one with `codex resume --cloud`; use `--env <ENV_ID>` to pick the environment', text: 'T1' },
      { field: 'why', sentence: '`codex exec` now honors configured approvals for new chats.', snippet: 'codex exec now honors configured approvals for new chats', text: 'T1' },
      { field: 'why', sentence: 'Check your approval settings if you script `codex exec`.', snippet: '', text: '' },
      { field: 'details', sentence: 'Remote plugin installs verify the digest and signature of signed archives.', snippet: 'verify the digest and signature of signed archives', text: 'T1' },
      { field: 'details', sentence: 'The CLI ships with ripgrep 16.0.0.', snippet: 'The CLI now ships with ripgrep 16.0.0.', text: 'T1' },
    ],
  }
}

export function asStory(d: StoryDraft): Story {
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


/** The review's five mutations of the passing story, each with exactly-matching claims. */
export function mutations(): { name: string; draft: StoryDraft; target: string }[] {
  const reversed = good()
  reversed.details[0] = 'Remote plugin installs never verify the digest and signature of signed archives.'
  reversed.claims[6].sentence = reversed.details[0]

  const benefit = good()
  benefit.details[0] = 'Remote plugin installs verify the digest and signature of signed archives and grant lifetime support.'
  benefit.claims[6].sentence = benefit.details[0]

  const smaller = good()
  smaller.details[1] = 'The CLI ships with ripgrep 6.0.0.'
  smaller.claims[7] = { field: 'details', sentence: smaller.details[1], snippet: 'The CLI now ships with ripgrep', text: 'T1' }

  const oldState = good()
  oldState.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'charged for every query ' }, { t: 'ins', s: 'now starts a Cloud chat with `codex --cloud`' }, { t: 'text', s: ' and reopens one later.' }] }
  oldState.claims.push({ field: 'deltaOld', sentence: 'charged for every query', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' })

  const advice = good()
  advice.why = '`codex exec` now honors configured approvals for new chats. Cloud chats are free forever.'
  advice.claims[5] = { field: 'why', sentence: 'Cloud chats are free forever.', snippet: '', text: '' }

  return [
    { name: 'reversed claim', draft: reversed, target: reversed.details[0] },
    { name: 'appended unsupported benefit', draft: benefit, target: benefit.details[0] },
    { name: 'wrong smaller version', draft: smaller, target: smaller.details[1] },
    { name: 'invented old state', draft: oldState, target: 'charged for every query' },
    { name: 'false sentence labelled advice', draft: advice, target: 'Cloud chats are free forever.' },
  ]
}
