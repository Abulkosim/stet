// Stage 9, the judge. Code, not a model. It decides whether a written story may stand.
//
// Checks, each a function so they can be run alone (the hand-made edition runs a subset):
//   snippets   every claim's snippet is in the fetched text (whitespace, quotes, case and
//              backticks normalised), is long enough to mean something, and shares a word with
//              its sentence; the quote is verbatim too
//   coverage   every sentence of the story has a claim (only `why` may carry up to two
//              advice sentences without one)
//   hardTokens every version, long number and code-like token in the story is in the texts
//   delta      valid for its kind, one strike and one caret at most, names its subject before
//              the first struck or inserted phrase, reads as a sentence without the strike
//   lengths    headline, delta, sentence counts, details
//   style      no em dashes, no selling words
//   contract   validateEdition passes on an edition holding just this story
import { validateEdition, deltaText, SCHEMA_VERSION, type Delta, type Story } from '../../../shared/edition.ts'

export interface Claim {
  field: 'headline' | 'delta' | 'whatChanged' | 'why' | 'details' | 'quote'
  sentence: string // the sentence of the story this claim supports, as written in the story
  snippet: string // verbatim from the fetched text; empty only for advice
  text: string // label of the text it comes from, e.g. "T1"
  advice?: boolean // a sentence that tells the reader what to do; only allowed in `why`
}

export interface StoryDraft {
  topic: string
  headline: string
  delta: Delta
  whatChanged: string
  why: string
  details: string[]
  quote?: { text: string; source: string } | null
  claims: Claim[]
}

export interface JudgeContext {
  texts: Record<string, string> // label -> fetched text (with its metadata header)
  subjects: string[] // names the delta may lead with: the cluster's products and organisations
  topics: string[] // allowed topic names
}

export interface JudgeResult {
  pass: boolean
  failures: string[]
  stats: { claims: number; snippetsChecked: number; snippetsFound: number; sentences: number; advice: number }
  matched: { field: string; sentence: string; snippet: string; text: string; found: string | null }[]
}

export const SELLING = /\b(game[- ]?chang\w*|revolution\w*|groundbreaking|powerful|seamless\w*|cutting[- ]edge|exciting|amazing|unprecedented|supercharg\w*|unlock\w*|empower\w*|best[- ]in[- ]class|world[- ]class|next[- ]gen\w*|blazing\w*|effortless\w*|incredibl\w*|stunning|delight\w*|robust|leverag\w*|transformative|breakthrough|must[- ]have|massive\w*)\b/i
export const EM_DASH = /—|\s–\s/

/** Normalise for verbatim comparison: Unicode, quotes, whitespace, case, markdown backticks. */
export function norm(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[`*]/g, '')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Split prose into sentences. Keeps versions (2.1.337), e.g., and decimals together. */
export function sentences(t: string): string[] {
  return t
    .replace(/\b(e\.g|i\.e|etc|vs)\.\s/gi, (m) => m.replace('. ', '.\u0000'))
    .split(/(?<=[.!?])\s+(?=[A-Z`0-9"'(“])/)
    .map((x) => x.replace(/\u0000/g, ' ').trim())
    .filter(Boolean)
}

const STOP = new Set('the a an and or of to in on for with from by is are was were be been it its this that these those as at now new can will not no but if than then so has have had do does into via about over under after before when which who what why how your you their they them our we more most less one two all any each per'.split(' '))
const contentWords = (s: string) => new Set(norm(s).replace(/[^a-z0-9.\-_/ ]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)))

// Tokens a model could invent: versions, numbers of 3+ digits or with units, code spans, flags,
// identifiers with digits or underscores.
export function hardTokens(s: string): string[] {
  const out = new Set<string>()
  for (const m of s.matchAll(/`([^`]+)`/g)) out.add(m[1])
  const bare = s.replace(/`[^`]+`/g, ' ')
  for (const m of bare.matchAll(/(?<![\w.])(v?\d+(?:\.\d+){1,3}(?:-[a-z0-9.]+)?|\d{3,}(?:,\d{3})*|\$\d[\d,.]*|\d+(?:\.\d+)?%|--?[a-z][a-z0-9-]+|[A-Za-z]+[_][A-Za-z0-9_]+)(?![\w])/g)) {
    out.add(m[1])
  }
  return [...out].filter((t) => t.length >= 2)
}

function storySentences(d: StoryDraft): { field: Claim['field']; sentence: string }[] {
  const out: { field: Claim['field']; sentence: string }[] = []
  out.push({ field: 'headline', sentence: d.headline })
  out.push({ field: 'delta', sentence: deltaText(d.delta) })
  for (const s of sentences(d.whatChanged)) out.push({ field: 'whatChanged', sentence: s })
  for (const s of sentences(d.why)) out.push({ field: 'why', sentence: s })
  for (const det of d.details) for (const s of sentences(det)) out.push({ field: 'details', sentence: s })
  return out
}

export function checkSnippets(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const normTexts = Object.fromEntries(Object.entries(ctx.texts).map(([k, v]) => [k, norm(v)]))
  for (const c of d.claims) {
    if (c.advice) {
      r.matched.push({ field: c.field, sentence: c.sentence, snippet: '', text: '', found: null })
      continue
    }
    r.stats.snippetsChecked++
    const sn = norm(c.snippet ?? '')
    if (sn.length < 12) {
      r.failures.push(`snippet too short to support "${clip(c.sentence)}": "${c.snippet ?? ''}"`)
      continue
    }
    if (/\.\.\.|…/.test(c.snippet) && !Object.values(normTexts).some((t) => t.includes(sn))) {
      r.failures.push(`snippet joins pieces with an ellipsis; give one contiguous passage: "${clip(c.snippet)}"`)
      continue
    }
    let found: string | null = normTexts[c.text]?.includes(sn) ? c.text : null
    if (!found) found = Object.keys(normTexts).find((k) => normTexts[k].includes(sn)) ?? null
    r.matched.push({ field: c.field, sentence: c.sentence, snippet: c.snippet, text: c.text, found })
    if (!found) {
      r.failures.push(`snippet not in the fetched text (${c.text}): "${clip(c.snippet, 120)}"`)
      continue
    }
    r.stats.snippetsFound++
    const sw = contentWords(c.sentence)
    const nw = contentWords(c.snippet)
    if (sw.size && ![...sw].some((w) => nw.has(w) || [...nw].some((x) => x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))) {
      r.failures.push(`snippet shares no word with its sentence "${clip(c.sentence)}": "${clip(c.snippet)}"`)
    }
  }
  if (d.quote?.text) {
    r.stats.snippetsChecked++
    const q = norm(d.quote.text)
    if (Object.values(normTexts).some((t) => t.includes(q))) r.stats.snippetsFound++
    else r.failures.push(`quote is not verbatim in the fetched text: "${clip(d.quote.text, 120)}"`)
    // a quote must be about the story: it shares a word with the rest of it
    const about = contentWords(`${d.headline} ${deltaText(d.delta)} ${d.whatChanged} ${d.why} ${d.details.join(" ")}`)
    if (![...contentWords(d.quote.text)].some((w) => about.has(w))) r.failures.push(`quote shares no word with the rest of the story; pick a quote about the story or leave it empty: "${clip(d.quote.text)}"`)
  }
}

export function checkCoverage(d: StoryDraft, r: JudgeResult) {
  const all = storySentences(d)
  r.stats.sentences = all.length
  const advice = d.claims.filter((c) => c.advice)
  r.stats.advice = advice.length
  for (const a of advice) if (a.field !== 'why') r.failures.push(`advice without a source is only allowed in why: "${clip(a.sentence)}" (${a.field})`)
  if (advice.length > 2) r.failures.push(`${advice.length} advice sentences; at most 2`)
  for (const { field, sentence } of all) {
    const s = norm(sentence)
    const cover = d.claims.filter((c) => {
      if (c.field !== field) return false
      const cs = norm(c.sentence ?? '')
      return cs.length >= 8 && (s.includes(cs) || cs.includes(s))
    })
    if (!cover.length) r.failures.push(`no claim supports this ${field} sentence: "${clip(sentence)}"`)
    else if (cover.every((c) => c.advice) && field !== 'why') r.failures.push(`only advice supports this ${field} sentence: "${clip(sentence)}"`)
  }
}

export function checkHardTokens(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const corpus = norm(Object.values(ctx.texts).join('\n'))
  const fields = [d.headline, deltaText(d.delta), ...d.delta.segments.filter((g) => g.t === 'del').map((g) => g.s), d.whatChanged, d.why, ...d.details]
  const missing = new Set<string>()
  for (const f of fields) for (const t of hardTokens(f)) if (!corpus.includes(norm(t))) missing.add(t)
  for (const t of missing) r.failures.push(`"${t}" does not appear in any fetched text`)
}

export function checkDelta(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const segs = d.delta?.segments ?? []
  if (!segs.length) return void r.failures.push('delta has no segments')
  const firstMark = segs.findIndex((g) => g.t === 'del' || g.t === 'ins')
  const lead = d.delta.kind === 'stands' ? segs.slice(0, segs.findIndex((g) => g.t === 'keep') + 1) : segs.slice(0, firstMark < 0 ? segs.length : firstMark)
  const leadText = norm(lead.map((g) => g.s).join(''))
  const subjects = ctx.subjects.filter((s) => s.trim().length >= 2)
  const named = subjects.find((s) => new RegExp(`(^|[^a-z0-9])${escapeRe(norm(s))}($|[^a-z0-9])`).test(leadText))
  if (!named) r.failures.push(`delta must name its subject before the first struck or inserted phrase; lead is "${clip(lead.map((g) => g.s).join(''))}", expected one of: ${subjects.slice(0, 8).join(', ')}`)
  if (segs[0].t !== 'text') r.failures.push('delta must open with plain words that name the subject, not with a mark')
  const line = deltaText(d.delta)
  const opensWithName = subjects.some((s) => line.startsWith(s)) // "uv 0.13.13 ..." starts lower-case
  if (!/^[A-Z0-9`"]/.test(line) && !opensWithName) r.failures.push(`delta must start like a sentence: "${clip(line)}"`)
  if (!/[.!?]$/.test(line)) r.failures.push(`delta must end with a full stop: "${clip(line)}"`)
  if (sentences(line).length > 1) r.failures.push(`delta must be one sentence: "${clip(line)}"`)
  if (line.length > 120) r.failures.push(`delta is ${line.length} chars without the strike; at most 120`)
  const full = segs.map((g) => g.s).join('')
  if (full.length > 160) r.failures.push(`delta is ${full.length} chars with the strike; at most 160`)
  for (const g of segs) if ((g.t === 'del' || g.t === 'ins') && g.s.length > 60) r.failures.push(`${g.t} phrase is ${g.s.length} chars; at most 60`)
  const read = segs.filter((g) => g.t !== 'del') // the sentence as read aloud, strike skipped
  for (let i = 1; i < read.length; i++) {
    const a = read[i - 1].s, b = read[i].s
    if (/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b)) r.failures.push(`delta segments "${clip(a, 30)}" and "${clip(b, 30)}" run together; put a space between them`)
  }
}

export function checkLengths(d: StoryDraft, r: JudgeResult) {
  if (!d.headline || d.headline.length > 80) r.failures.push(`headline is ${d.headline?.length ?? 0} chars; 1 to 80`)
  const wc = sentences(d.whatChanged).length
  if (wc < 2 || wc > 4) r.failures.push(`whatChanged has ${wc} sentences; 2 to 4`)
  const wy = sentences(d.why).length
  if (wy < 2 || wy > 3) r.failures.push(`why has ${wy} sentences; 2 to 3`)
  if (d.details.length < 2 || d.details.length > 6) r.failures.push(`${d.details.length} details; 2 to 6`)
  for (const x of d.details) if (x.length > 220) r.failures.push(`detail is ${x.length} chars; at most 220: "${clip(x)}"`)
  for (const s of [...sentences(d.whatChanged), ...sentences(d.why)]) if (s.length > 260) r.failures.push(`sentence is ${s.length} chars; at most 260: "${clip(s)}"`)
  if (d.quote && d.quote.text.length > 240) r.failures.push(`quote is ${d.quote.text.length} chars; at most 240`)
}

export function checkStyle(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const parts: [string, string][] = [
    ['headline', d.headline],
    ['delta', d.delta.segments.map((g) => g.s).join('')],
    ['whatChanged', d.whatChanged],
    ['why', d.why],
    ...d.details.map((x, i) => [`details[${i}]`, x] as [string, string]),
  ]
  if (d.quote) parts.push(['quote', d.quote.text])
  for (const [k, v] of parts) {
    if (EM_DASH.test(v)) r.failures.push(`${k} has an em dash`)
    const m = k === 'quote' ? null : v.match(SELLING) // a quote is the source's words
    if (m) r.failures.push(`${k} uses the selling word "${m[0]}"`)
  }
  if (!ctx.topics.includes(d.topic)) r.failures.push(`topic "${d.topic}" is not one of: ${ctx.topics.join(', ')}`)
}

export function checkContract(story: Story, r: JudgeResult) {
  const e = {
    schemaVersion: SCHEMA_VERSION,
    number: 1,
    date: '2000-01-01',
    generatedAt: new Date(0).toISOString(),
    window: { from: new Date(0).toISOString(), to: new Date(0).toISOString() },
    counts: { sourcesRead: 0, itemsSeen: 0, routine: 0, kept: 1, cut: 0 },
    stories: [story],
    trims: [],
    noise: [],
  }
  for (const p of validateEdition(e)) r.failures.push(`contract: ${p}`)
}

/** The whole judge. `story` is the draft assembled into the contract's Story shape. */
export function judge(d: StoryDraft, story: Story, ctx: JudgeContext): JudgeResult {
  const r: JudgeResult = { pass: false, failures: [], stats: { claims: d.claims?.length ?? 0, snippetsChecked: 0, snippetsFound: 0, sentences: 0, advice: 0 }, matched: [] }
  if (!Array.isArray(d.claims)) d.claims = []
  checkSnippets(d, ctx, r)
  checkCoverage(d, r)
  checkHardTokens(d, ctx, r)
  checkDelta(d, ctx, r)
  checkLengths(d, r)
  checkStyle(d, ctx, r)
  checkContract(story, r)
  r.failures = [...new Set(r.failures)]
  r.pass = r.failures.length === 0
  return r
}

const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 3) + '...' : s)
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
