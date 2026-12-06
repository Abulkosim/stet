// Known case for the judge: run the hand-made edition (design/edition) through it.
// Usage: node scripts/judge-handmade.ts <dir of texts saved by design/edition/fetch.ts>
// The hand-made provenance records a claim per fact, not per sentence, so the sentence checks
// (coverage, advice, novelty, polarity) cannot run. This runs what can: each fact's snippet is in
// the text it names, its hard tokens are in that text as whole tokens, and the delta, lengths,
// style and contract checks. Facts with no snippet (dates from page metadata, reasoning) are
// listed, not failed.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkDelta, checkLengths, checkStyle, checkContract, hardTokens, hasToken, norm, type StoryDraft, type JudgeResult, type Claim } from '../src/stages/judge.ts'
import { subjectsFor } from '../src/subjects.ts'
import { loadSources, loadTopics, ROOT } from '../src/config.ts'
import { canonicalUrl } from '../src/util.ts'
import type { Delta, Story } from '../../shared/edition.ts'

const textsDir = process.argv[2]
if (!textsDir || !existsSync(textsDir)) {
  console.error('usage: node scripts/judge-handmade.ts <texts dir>')
  process.exit(2)
}
const HERE = join(ROOT, 'design', 'edition')
const { stories } = JSON.parse(readFileSync(join(HERE, 'stories.json'), 'utf8'))
const prov = JSON.parse(readFileSync(join(HERE, 'provenance.json'), 'utf8'))
const sources = loadSources()
const topics = loadTopics().map((t) => t.name)

function sourceFor(url: string) {
  const c = canonicalUrl(url)
  return sources.find((s) => [s.htmlUrl, s.url, s.repo ? `https://github.com/${s.repo}` : undefined].some((u) => u && c.startsWith(canonicalUrl(u).replace(/\/(rss\.xml|feed|atom|rss|index\.xml|feed\.xml)$/, '').replace(/\.md$/, ''))))
}

// Old shape {kind, before, after, line} to contract segments.
function toDelta(d: any): Delta {
  const segs: Delta['segments'] = []
  let rest: string = d.line
  const marks = [d.before && { t: 'del' as const, s: d.before as string }, d.after && { t: 'ins' as const, s: d.after as string }].filter(Boolean).sort((a: any, b: any) => d.line.indexOf(a.s) - d.line.indexOf(b.s)) as { t: 'del' | 'ins'; s: string }[]
  for (const m of marks) {
    const i = rest.indexOf(m.s)
    if (i > 0) segs.push({ t: 'text', s: rest.slice(0, i) })
    segs.push(m)
    rest = rest.slice(i + m.s.length)
  }
  if (rest) segs.push({ t: 'text', s: rest })
  return { kind: d.kind, segments: segs }
}

let failedStories = 0
for (const s of stories) {
  const p = prov.stories[s.id]
  const texts: Record<string, string> = {}
  for (const src of p.sources) {
    const f = join(textsDir, src.text + '.txt')
    texts[src.text] = existsSync(f) ? readFileSync(f, 'utf8') : ''
  }
  const claims: Claim[] = []
  const noSnippet: string[] = []
  for (const [field, facts] of Object.entries<any[]>(p.facts)) {
    for (const f of facts) {
      if (!f.snippet) {
        noSnippet.push(`${field}: ${f.claim}`)
        continue
      }
      const fieldName = field === 'whyItMatters' ? 'why' : field === 'alsoIn' ? 'details' : field
      claims.push({ field: fieldName as Claim['field'], sentence: f.claim, snippet: f.snippet, text: f.text })
    }
  }
  const d: StoryDraft = { topic: topics.includes(s.topic) ? s.topic : topics[0], headline: s.headline, delta: toDelta(s.delta), whatChanged: s.whatChanged, why: s.whyItMatters, details: s.details, quote: s.quote ? { text: s.quote.text, label: s.quote.source } : null, claims }
  const members = [s.primary, ...s.alsoIn].map((x: any) => ({ source: sourceFor(x.url) })).filter((m: any) => m.source)
  const subjects = subjectsFor(members as any)
  const ctx = { texts, subjects, topics }
  const r: JudgeResult = { pass: false, codePass: false, failures: [], codes: [], flags: [], sentences: [], quote: null, stats: { claims: claims.length, sentences: 0, snippetsFound: 0, flagged: 0 } }
  let checked = 0
  for (const c of claims) {
    checked++
    const t = norm(texts[c.text] ?? '')
    if (!t.includes(norm(c.snippet))) {
      r.failures.push(`snippet not in ${c.text}: "${c.snippet.slice(0, 100)}"`)
      continue
    }
    r.stats.snippetsFound++
    for (const tok of hardTokens(c.sentence)) if (!hasToken(t, tok)) r.failures.push(`"${tok}" is not in ${c.text} as a whole token`)
  }
  checkDelta(d, ctx, r)
  checkLengths(d, r)
  checkStyle(d, ctx, r)
  const story: Story = { id: s.id, topic: d.topic, headline: d.headline, delta: d.delta, why: d.why, whatChanged: d.whatChanged, details: d.details, quote: s.quote ?? undefined, primary: s.primary, alsoIn: s.alsoIn, evidence: s.evidence, readMinutes: 1 }
  checkContract(story, r)
  const fails = r.failures.filter((f) => !f.startsWith('snippet shares no word')) // claims here are paraphrases, not sentences
  if (fails.length) failedStories++
  console.log(`\n${fails.length ? 'FAIL' : 'pass'} ${s.id}  snippets ${r.stats.snippetsFound}/${checked} found; subjects: ${subjects.join(', ')}`)
  console.log(`  delta: ${d.delta.segments.map((g) => (g.t === 'del' ? `[-${g.s}-]` : g.t === 'ins' ? `{+${g.s}+}` : g.s)).join('')}`)
  for (const f of fails) console.log(`  - ${f}`)
  for (const n of noSnippet) console.log(`  (no snippet, not checked) ${n}`)
}
console.log(`\n${stories.length - failedStories}/${stories.length} hand-made stories pass the judge's checks (sentence checks not run)`)
