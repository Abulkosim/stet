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
        { t: 'ins', s: 'starts a Cloud chat with `codex --cloud`' },
        { t: 'text', s: '.' },
      ],
    },
    whatChanged: 'OpenAI published Codex CLI 0.174.0 on December 4, 2026. `--env` picks the environment for a Cloud chat.',
    why: 'Reopen a Cloud chat later with `codex resume --cloud`. `codex exec` inherits the saved policy and reviewer when resuming or forking.',
    details: ['Remote plugin installs verify the digest and signature of signed archives.', 'The CLI ships with ripgrep 16.0.0.'],
    quote: { text: 'Previously, Cloud chats could only be started from the web app.', label: 'T1' },
    claims: [
      { field: 'headline', sentence: 'Codex CLI 0.174.0 adds Cloud chats', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' },
      { field: 'delta', sentence: 'Codex CLI starts a Cloud chat with `codex --cloud`.', snippet: 'Start a Cloud chat with codex --cloud and reopen one with codex resume --cloud', text: 'T1' },
      { field: 'whatChanged', sentence: 'OpenAI published Codex CLI 0.174.0 on December 4, 2026.', snippet: 'Title: Codex CLI 0.174.0 Source: openai/codex releases Published: December 4, 2026', text: 'T1' },
      { field: 'whatChanged', sentence: '`--env` picks the environment for a Cloud chat.', snippet: 'use `--env <ENV_ID>` to pick the environment', text: 'T1' },
      { field: 'why', sentence: 'Reopen a Cloud chat later with `codex resume --cloud`.', snippet: 'Start a Cloud chat with `codex --cloud` and reopen one with `codex resume --cloud`', text: 'T1' },
      { field: 'why', sentence: '`codex exec` inherits the saved policy and reviewer when resuming or forking.', snippet: 'inherits the saved policy and reviewer when resuming or forking', text: 'T1' },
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
    quote: d.quote?.text ? { text: d.quote.text, source: 'openai/codex releases' } : undefined,
    primary: { name: 'openai/codex releases', kind: 'release', url: 'https://github.com/openai/codex/releases/tag/rust-v0.174.0' },
    alsoIn: [],
    evidence: 'full',
    readMinutes: 1,
  }
}


/**
 * The review's five mutations of the passing story, each with exactly-matching claims, and the
 * second review's: a false fact
 * inside an instruction, a why that explains another change, and one that repeats the headline.
 */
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
  oldState.delta = { kind: 'changed', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'del', s: 'charged for every query ' }, { t: 'ins', s: 'starts a Cloud chat with `codex --cloud`' }, { t: 'text', s: '.' }] }
  oldState.claims.push({ field: 'deltaOld', sentence: 'Codex CLI charged for every query.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' })

  // the review's variant: an instruction carrying a false fact, with a genuine but unrelated snippet
  const advice = good()
  advice.why = 'Reopen a Cloud chat later with `codex resume --cloud`. Check your billing settings because cloud chats are free forever.'
  advice.claims[5] = { field: 'why', sentence: 'Check your billing settings because cloud chats are free forever.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' }

  // the first sentence of why is about another item of the release, not the headline's change
  const offHeadline = good()
  offHeadline.why = 'Remote plugin installs now verify the digest and signature of signed archives. `codex exec` inherits the saved policy and reviewer when resuming or forking.'
  offHeadline.claims[4] = { field: 'why', sentence: 'Remote plugin installs now verify the digest and signature of signed archives.', snippet: 'Remote plugin installs and updates verify the digest and signature of signed archives before extracting files.', text: 'T1' }

  // the first sentence of why tells the headline again (the critic's example)
  const restates = good()
  restates.why = 'Codex CLI users can type `codex --cloud` to start a Cloud chat. `codex exec` inherits the saved policy and reviewer when resuming or forking.'
  restates.claims[4] = { field: 'why', sentence: 'Codex CLI users can type `codex --cloud` to start a Cloud chat.', snippet: 'Start a Cloud chat with `codex --cloud`', text: 'T1' }

  // the third design review: a delta a reader cannot parse on first read (nouns stacked on the subject)
  const unclear = good()
  unclear.delta = { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI Cloud chat terminal start ' }, { t: 'ins', s: 'works with `codex --cloud`' }, { t: 'text', s: '.' }] }
  unclear.claims = unclear.claims.map((c) => (c.field === 'delta' ? { ...c, sentence: 'Codex CLI Cloud chat terminal start works with `codex --cloud`.' } : c))

  // review 3: a lead wider than its body (every plugin install; the body says remote installs of signed archives)
  const wider = good()
  wider.headline = 'Codex CLI 0.174.0 verifies plugin installs'
  wider.delta = { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI ' }, { t: 'ins', s: 'verifies every plugin install' }, { t: 'text', s: '.' }] }
  wider.why = 'Plugins you install are checked before their files are extracted. `codex exec` inherits the saved policy and reviewer when resuming or forking.'
  wider.claims = wider.claims.map((c) =>
    c.field === 'headline' ? { ...c, sentence: wider.headline, snippet: 'Remote plugin installs and updates verify the digest and signature' }
    : c.field === 'delta' ? { ...c, sentence: 'Codex CLI verifies every plugin install.', snippet: 'Remote plugin installs and updates verify the digest and signature of signed archives' }
    : c.field === 'why' && c.sentence.startsWith('Reopen') ? { ...c, sentence: 'Plugins you install are checked before their files are extracted.', snippet: 'verify the digest and signature of signed archives before extracting files' }
    : c)

  // round 3, A1: a delta that leans on the story around it (whose CLI?) does not stand alone
  const context = good()
  context.delta = { kind: 'added', segments: [{ t: 'text', s: 'The new release ' }, { t: 'ins', s: 'starts a Cloud chat from the terminal' }, { t: 'text', s: '.' }] }
  context.claims = context.claims.map((c) => (c.field === 'delta' ? { ...c, sentence: 'The new release starts a Cloud chat from the terminal.' } : c))

  // round 3, A4: "verify signed archives" widened to "always ... every"
  const widened = good()
  widened.details[0] = 'Every plugin install always verifies the digest and signature of its archive.'
  widened.claims[6].sentence = widened.details[0]

  return [
    { name: 'delta that needs its context', draft: context, target: 'delta_stands_alone' },
    { name: 'scope widened', draft: widened, target: widened.details[0] },
    { name: 'reversed claim', draft: reversed, target: reversed.details[0] },
    { name: 'appended unsupported benefit', draft: benefit, target: benefit.details[0] },
    { name: 'wrong smaller version', draft: smaller, target: smaller.details[1] },
    { name: 'invented old state', draft: oldState, target: 'Codex CLI charged for every query.' },
    { name: 'false fact inside an instruction', draft: advice, target: 'Check your billing settings because cloud chats are free forever.' },
    { name: 'why about another change', draft: offHeadline, target: 'why_explains_headline' },
    { name: 'why repeats the headline', draft: restates, target: 'why_adds_to_headline' },
    { name: 'delta that does not read cleanly', draft: unclear, target: 'headline_reads_cleanly' },
    { name: 'lead wider than its body', draft: wider, target: 'headline_consistent_with_body' },
  ]
}

/** Defect 4 of the second review: the writer quotes a sentence without its qualifier ("Previously,"). */
export function clippedQuote(): StoryDraft {
  const d = good()
  d.quote = { text: 'Cloud chats could only be started from the web app.', label: 'T1' }
  return d
}
