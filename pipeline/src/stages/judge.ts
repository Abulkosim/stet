// Stage 9, the judge. Code, not a model. It decides whether a written story may go on to the
// entailment verifier (verify.ts), and it fails closed: what code cannot establish, it rejects or
// flags for the verifier.
//
// Checks, each a function so they can be run alone (the hand-made edition runs a subset):
//   coverage   every published sentence (headline, the delta, the struck old state, whatChanged,
//              why, details) maps to exactly one claim with exactly that sentence; no claim
//              covers part of a sentence or a sentence that is not in the story
//   snippets   every claim's snippet is in the text its label names (not merely in some text),
//              is long enough to mean something and shares a word with its sentence
//   advice     a `why` sentence without a snippet is allowed only when code can see it is an
//              instruction to the reader ("Check ...", "If you ..., plan ...") with no number,
//              version, price or date, naming nothing absent from the texts; never the first
//   hardTokens every version, number, flag and code span of a sentence is in its cited text,
//              on token boundaries (6.0.0 is not in 16.0.0)
//   polarity   a sentence whose negation words differ from its snippet's is flagged; only the
//              verifier can clear it
//   novelty    content words found in no fetched text: a few are flagged, many fail
//   delta      valid for its kind, one strike and one caret at most, opens with the cluster's
//              organisation or product, an insertion starts at a phrase boundary with its verb
//   writing    the first sentence of why stands alone; whatChanged does not restate the delta
//   lengths    headline, delta, sentence counts, details
//   style      no em dashes, no selling words
//   contract   validateEdition passes on an edition holding just this story
import { validateEdition, deltaText, SCHEMA_VERSION, type Delta, type DeltaSegment, type Story } from '../../../shared/edition.ts'

export type Field = 'headline' | 'delta' | 'deltaOld' | 'whatChanged' | 'why' | 'details'
export const FIELDS: Field[] = ['headline', 'delta', 'deltaOld', 'whatChanged', 'why', 'details']

export interface Claim {
  field: Field
  sentence: string // the sentence of the story this claim supports, exactly as written in the story
  snippet: string // verbatim from the fetched text; empty only for an advice sentence in `why`
  text: string // label of the text the snippet comes from, e.g. "T1"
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
  subjects: string[] // names the delta may open with: the cluster's organisations and products
  topics: string[] // allowed topic names
}

/** One published sentence and what the judge found for it. The verifier gets exactly this list. */
export interface SentenceCheck {
  i: number
  field: Field
  sentence: string
  snippet: string
  text: string // the cited label
  advice: boolean // an instruction to the reader with no snippet
  flags: string[] // what code could not settle; the verifier must answer "supported"
}

export interface JudgeResult {
  pass: boolean // no failure and no uncleared flag
  codePass: boolean // no failure; flags left for the verifier
  failures: string[]
  flags: { i: number; sentence: string; flag: string }[]
  sentences: SentenceCheck[]
  stats: { claims: number; sentences: number; snippetsFound: number; advice: number; flagged: number }
}

export const SELLING = /\b(game[- ]?chang\w*|revolution\w*|groundbreaking|powerful|seamless\w*|cutting[- ]edge|exciting|amazing|unprecedented|supercharg\w*|unlock\w*|empower\w*|best[- ]in[- ]class|world[- ]class|next[- ]gen\w*|blazing\w*|effortless\w*|incredibl\w*|stunning|delight\w*|robust|leverag\w*|transformative|breakthrough|must[- ]have|massive\w*)\b/i
export const EM_DASH = /—|\s–\s/

/** Normalise for verbatim comparison: Unicode, quotes, whitespace, case, markdown backticks. */
export function norm(s: string): string {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[`*]/g, '')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Split prose into sentences. Keeps versions (2.1.337), e.g., and decimals together. */
export function sentences(t: string): string[] {
  return String(t ?? '')
    .replace(/\b(e\.g|i\.e|etc|vs)\.\s/gi, (m) => m.replace('. ', '.\u0000'))
    .split(/(?<=[.!?])\s+(?=[A-Z`0-9"'(“])/)
    .map((x) => x.replace(/\u0000/g, ' ').trim())
    .filter(Boolean)
}

const STOP = new Set('the a an and or of to in on for with from by is are was were be been it its this that these those as at now new can will not no but if than then so has have had do does into via about over under after before when which who what why how your you their they them our we more most less one two all any each per also just only'.split(' '))
const contentWords = (s: string) => new Set(norm(s).replace(/[^a-z0-9.\-_/ ]/g, ' ').split(/\s+/).map((w) => w.replace(/^[.\-]+|[.\-]+$/g, '')).filter((w) => w.length >= 4 && !STOP.has(w)))

// ---------- hard tokens ----------

/** Tokens a model could invent: code spans, versions and every number, prices, percentages, flags, identifiers. */
export function hardTokens(s: string): string[] {
  const out = new Set<string>()
  for (const m of String(s ?? '').matchAll(/`([^`]+)`/g)) out.add(m[1].trim())
  const bare = String(s ?? '').replace(/`[^`]+`/g, ' ')
  for (const m of bare.matchAll(/(?<![\w.$-])(\$?[A-Za-z0-9_][A-Za-z0-9_.,%@+/-]*)/g)) {
    const t = m[1].replace(/[.,/]+$/, '')
    if (/\d/.test(t) || /[A-Za-z0-9]_[A-Za-z0-9]/.test(t)) out.add(t)
  }
  for (const m of bare.matchAll(/(?<![\w-])(--?[a-z][a-z0-9-]+)(?![\w])/g)) out.add(m[1])
  return [...out].filter((t) => t.length >= 1)
}

const W = /[a-z0-9_]/
/** Is `token` in `text` as a whole token? Both normalised. 6.0.0 is not in 16.0.0 or 6.0.0.1 or 6.0.0-rc. */
export function hasToken(textNorm: string, tokenRaw: string): boolean {
  let t = norm(tokenRaw)
  if (!t) return true
  const versionLike = /^v\d/.test(t)
  if (versionLike) t = t.slice(1)
  for (let at = textNorm.indexOf(t); at >= 0; at = textNorm.indexOf(t, at + 1)) {
    const p1 = textNorm[at - 1] ?? ''
    const p2 = textNorm[at - 2] ?? ''
    const n1 = textNorm[at + t.length] ?? ''
    const n2 = textNorm[at + t.length + 1] ?? ''
    let leftOk = !W.test(p1) || (/^\d/.test(t) && p1 === 'v' && !W.test(p2))
    if ((p1 === '.' || p1 === '-' || p1 === ',') && W.test(p2) && !/^[-]/.test(t)) leftOk = false
    if (/^-/.test(t) && p1 === '-') leftOk = false
    let rightOk = !W.test(n1)
    if ((n1 === '.' || n1 === '-' || n1 === ',' || n1 === '+') && W.test(n2)) rightOk = false
    if (leftOk && rightOk) return true
  }
  return false
}

// ---------- polarity ----------
const NEG_GROUPS: [string, RegExp][] = [
  ['not', /\b(not|never|no|none|nothing|nobody|neither|nor|without|cannot|no longer)\b|n't\b/],
  ['remove', /\b(remov\w*|drop(s|ped|ping)?|deprecat\w*|disabl\w*|stop(s|ped|ping)?|retir\w*|delet\w*|sunset\w*|unsupported|discontinu\w*|revok\w*|block(s|ed|ing)?)\b/],
]
export function negations(s: string): string[] {
  const t = norm(s)
  return NEG_GROUPS.filter(([, re]) => re.test(t)).map(([g]) => g)
}

// ---------- novelty ----------
// Words a writer may add without a source: connectives and the vocabulary of saying what changed.
const EDITORIAL = new Set(
  'release released releases update updated updates version versions change changed changes adds added adding ships shipped shipping users user developers developer builders teams team means matters matter check plan watch review test before after earlier previous previously later both other others which while where there their would could should must need needs using uses used work works working code project projects setting settings existing current currently instead still first today available availability support supports supported includes include included lets allows allow makes make made gives give takes take runs running same different separate separately whether across within without because since until through between among them those these every each another further already earlier'.split(' '),
)
// a word's stem for "is this word in the texts": inflection stripped, first four letters
const stem = (w: string) => w.replace(/(ings?|ed|es|s)$/, '').slice(0, 4)
export function corpusPrefixes(texts: string[]): Set<string> {
  const set = new Set<string>()
  for (const t of texts) for (const w of norm(t).split(/[^a-z0-9_]+/)) if (w.length >= 3) set.add(stem(w))
  return set
}
export function novelWords(sentence: string, prefixes: Set<string>): string[] {
  // code spans are checked as hard tokens; here only prose words count
  return [...new Set([...contentWords(String(sentence ?? '').replace(/`[^`]*`/g, ' '))].flatMap((w) => w.split(/[\/.\-_]/)))]
    .filter((w) => w.length >= 4 && /^[a-z]+$/.test(w) && !STOP.has(w) && !EDITORIAL.has(w) && w !== 'cannot' && !prefixes.has(stem(w)))
}

// ---------- advice ----------
export const ADVICE_RE = /^(if you\b[^,]{3,140},\s*)?(check|plan|watch|review|test|update|pin|audit|confirm|migrate)\b/i
const DATEISH = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i

/** Why a snippet-less `why` sentence is not acceptable advice, or null when it is. */
export function adviceProblem(sentence: string, indexInWhy: number, corpusNorm: string): string | null {
  if (indexInWhy === 0) return 'the first sentence of why must carry a sourced point, not advice'
  if (!ADVICE_RE.test(sentence.trim())) return 'a sentence without a snippet must be an instruction to the reader ("Check ...", "Plan ...", "Watch ...", "If you ..., check ...")'
  if (/\d|\$|%/.test(sentence)) return 'advice may not contain a number, version or price'
  if (DATEISH.test(sentence.replace(ADVICE_RE, ''))) return 'advice may not contain a date'
  const names: string[] = []
  for (const m of sentence.matchAll(/`([^`]+)`/g)) names.push(m[1])
  const words = sentence.replace(/`[^`]+`/g, ' ').split(/\s+/)
  words.forEach((w, k) => {
    const c = w.replace(/^[("']+|[)"'.,;:!?]+$/g, '')
    if (k > 0 && /^[A-Z][\w.+-]*$/.test(c) && !/^(If|I)$/.test(c)) names.push(c)
  })
  for (const n of names) if (!hasToken(corpusNorm, n)) return `advice names "${n}", which is in no fetched text`
  return null
}

// ---------- the draft's sentences ----------

/** Every published sentence of a draft, in order: the list claims must match one to one. */
export function storySentences(d: StoryDraft): { field: Field; sentence: string }[] {
  const out: { field: Field; sentence: string }[] = []
  out.push({ field: 'headline', sentence: d.headline })
  out.push({ field: 'delta', sentence: deltaText(d.delta) })
  if (d.delta.kind === 'changed' || d.delta.kind === 'removed') {
    for (const g of d.delta.segments) if (g.t === 'del') out.push({ field: 'deltaOld', sentence: g.s.trim() })
  }
  for (const s of sentences(d.whatChanged)) out.push({ field: 'whatChanged', sentence: s })
  for (const s of sentences(d.why)) out.push({ field: 'why', sentence: s })
  for (const det of d.details) for (const s of sentences(det)) out.push({ field: 'details', sentence: s })
  return out
}

/** Coverage, snippets, advice, hard tokens, polarity and novelty: one pass over the sentences. */
export function checkSentences(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const normTexts: Record<string, string> = Object.fromEntries(Object.entries(ctx.texts).map(([k, v]) => [k, norm(v)]))
  const corpusNorm = Object.values(normTexts).join('\n')
  const prefixes = corpusPrefixes(Object.values(ctx.texts))
  const all = storySentences(d)
  r.stats.sentences = all.length
  const key = (f: string, s: string) => `${f}\u0000${norm(s)}`
  // claims grouped by exact (field, sentence); each published sentence takes exactly one
  const pool = new Map<string, Claim[]>()
  for (const c of d.claims) {
    if (!c || typeof c !== 'object') continue
    const k = key(c.field, c.sentence ?? '')
    pool.set(k, [...(pool.get(k) ?? []), c])
  }
  const need = new Map<string, number>()
  for (const s of all) need.set(key(s.field, s.sentence), (need.get(key(s.field, s.sentence)) ?? 0) + 1)
  for (const [k, cs] of pool) {
    const n = need.get(k) ?? 0
    const [field, sent] = k.split('\u0000')
    if (n === 0) r.failures.push(`claim for a ${field} sentence that is not in the story, word for word: "${clip(cs[0].sentence ?? '')}"`)
    else if (cs.length > n) r.failures.push(`${cs.length} claims for one ${field} sentence; give exactly one: "${clip(sent)}"`)
  }
  let whyIndex = -1
  let adviceCount = 0
  all.forEach((s, i) => {
    if (s.field === 'why') whyIndex++
    const claim = pool.get(key(s.field, s.sentence))?.shift()
    const chk: SentenceCheck = { i, field: s.field, sentence: s.sentence, snippet: claim?.snippet ?? '', text: claim?.text ?? '', advice: false, flags: [] }
    r.sentences.push(chk)
    if (!claim) {
      r.failures.push(`no claim for this ${s.field} sentence (the claim's sentence must be exactly the sentence): "${clip(s.sentence)}"`)
      return
    }
    const snippet = (claim.snippet ?? '').trim()
    if (!snippet) {
      if (s.field !== 'why') return void r.failures.push(`${s.field} sentence has no snippet: "${clip(s.sentence)}"`)
      const why = adviceProblem(s.sentence, whyIndex, corpusNorm)
      if (why) return void r.failures.push(`${why}: "${clip(s.sentence)}"`)
      adviceCount++
      chk.advice = true
      chk.text = ''
      return
    }
    const sn = norm(snippet)
    if (sn.length < 12) return void r.failures.push(`snippet too short to support "${clip(s.sentence)}": "${snippet}"`)
    if (snippet.length > 320) return void r.failures.push(`snippet is ${snippet.length} chars; at most 300: "${clip(snippet)}"`)
    const label = claim.text
    if (!(label in normTexts)) return void r.failures.push(`snippet cites "${label}", which is not one of the texts (${Object.keys(normTexts).join(', ')})`)
    if (!normTexts[label].includes(sn)) {
      const elsewhere = Object.keys(normTexts).find((k) => normTexts[k].includes(sn))
      if (elsewhere) return void r.failures.push(`snippet is in ${elsewhere}, not in ${label} as cited: "${clip(snippet, 100)}"`)
      if (/\.\.\.|…/.test(snippet)) return void r.failures.push(`snippet joins pieces with an ellipsis; give one contiguous passage: "${clip(snippet)}"`)
      return void r.failures.push(`snippet not in the fetched text (${label}): "${clip(snippet, 120)}"`)
    }
    r.stats.snippetsFound++
    const sw = contentWords(s.sentence)
    const nw = contentWords(snippet)
    if (sw.size && ![...sw].some((w) => nw.has(w) || [...nw].some((x) => x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))) {
      r.failures.push(`snippet shares no word with its sentence "${clip(s.sentence)}": "${clip(snippet)}"`)
    }
    // every hard token of the sentence is in the text it cites, as a whole token
    for (const t of hardTokens(s.sentence)) if (!hasToken(normTexts[label], t)) r.failures.push(`"${t}" is not in ${label} as a whole token (${s.field}: "${clip(s.sentence, 60)}")`)
    const ns = negations(s.sentence).join(',')
    const nn = negations(snippet).join(',')
    if (ns !== nn) chk.flags.push(`negation differs: sentence [${ns || 'none'}], snippet [${nn || 'none'}]`)
    const novel = novelWords(s.sentence, prefixes)
    if (novel.length >= 3) r.failures.push(`words in no fetched text: ${novel.join(', ')} ("${clip(s.sentence)}")`)
    else if (novel.length) chk.flags.push(`words in no fetched text: ${novel.join(', ')}`)
  })
  r.stats.advice = adviceCount
  if (adviceCount > 1) r.failures.push(`${adviceCount} advice sentences; at most one`)
  for (const c of r.sentences) for (const f of c.flags) r.flags.push({ i: c.i, sentence: c.sentence, flag: f })
  r.stats.flagged = r.sentences.filter((c) => c.flags.length).length
  // the quote is the source's own words
  if (d.quote?.text) {
    const q = norm(d.quote.text)
    if (!Object.values(normTexts).some((t) => t.includes(q))) r.failures.push(`quote is not verbatim in the fetched text: "${clip(d.quote.text, 120)}"`)
    const about = contentWords(`${d.headline} ${deltaText(d.delta)} ${d.whatChanged} ${d.why} ${d.details.join(' ')}`)
    if (![...contentWords(d.quote.text)].some((w) => about.has(w))) r.failures.push(`quote shares no word with the rest of the story; pick a quote about the story or leave it empty: "${clip(d.quote.text)}"`)
  }
}

// ---------- the delta ----------
const FUNCTION_WORDS = new Set('the a an of to for with in on at by from and or but its their his her this that these those into onto than as via about per new more less some any our your'.split(' '))
const firstWord = (s: string) => (s.trim().match(/^[\w'`-]+/)?.[0] ?? '').toLowerCase().replace(/`/g, '')
const lastWord = (s: string) => (s.trim().match(/[\w'`-]+$/)?.[0] ?? '').toLowerCase().replace(/`/g, '')

export function checkDelta(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const segs = d.delta?.segments ?? []
  if (!segs.length) return void r.failures.push('delta has no segments')
  if (segs[0].t !== 'text') r.failures.push('delta must open with plain words that name the subject, not with a mark')
  const line = deltaText(d.delta)
  const subjects = ctx.subjects.filter((s) => s.trim().length >= 2)
  // the organisation or product a reader recognises comes first
  const opens = subjects.some((s) => new RegExp(`^${escapeRe(norm(s))}($|[^a-z0-9])`).test(norm(line)))
  if (!opens) r.failures.push(`delta must open with the organisation or product, as a reader knows it: one of ${subjects.slice(0, 8).join(', ')}; it opens "${clip(line, 50)}"`)
  if (!/^[A-Z0-9`"]/.test(line) && !subjects.some((s) => line.startsWith(s))) r.failures.push(`delta must start like a sentence: "${clip(line)}"`)
  if (!/[.!?]$/.test(line)) r.failures.push(`delta must end with a full stop: "${clip(line)}"`)
  if (sentences(line).length > 1) r.failures.push(`delta must be one sentence: "${clip(line)}"`)
  if (line.length > 120) r.failures.push(`delta is ${line.length} chars without the strike; at most 120`)
  const full = segs.map((g) => g.s).join('')
  if (full.length > 160) r.failures.push(`delta is ${full.length} chars with the strike; at most 160`)
  for (const g of segs) if ((g.t === 'del' || g.t === 'ins') && g.s.trim().length > 60) r.failures.push(`${g.t} phrase is ${g.s.trim().length} chars; at most 60`)
  // an insertion is a whole phrase that starts with its verb, at a phrase boundary (amendment 8)
  segs.forEach((g, k) => {
    if (g.t !== 'ins') return
    const fw = firstWord(g.s)
    if (FUNCTION_WORDS.has(fw)) r.failures.push(`the inserted phrase must start with its verb ("now supports ..."), not "${fw}": "${clip(g.s.trim(), 50)}"`)
    let p = k - 1
    while (p >= 0 && segs[p].t === 'del') p--
    const before = p >= 0 ? segs[p].s : ''
    const lw = lastWord(before)
    if (lw && FUNCTION_WORDS.has(lw)) r.failures.push(`the inserted phrase sits inside a phrase (after "${lw}"); move the mark to where the verb starts`)
  })
}

/** Readers see the struck words and the inserted words side by side: they never run together. */
export function normaliseSegments(segs: DeltaSegment[]): DeltaSegment[] {
  const out = segs.filter((g) => g && typeof g.s === 'string' && g.s.length > 0).map((g) => ({ t: g.t, s: g.s.replace(/\s+/g, ' ') }))
  const wordEnd = /[\p{L}\p{N}`)'"’%]$/u
  const wordStart = /^[\p{L}\p{N}`('"‘$]/u
  for (let k = 1; k < out.length; k++) {
    const a = out[k - 1], b = out[k]
    if (/\s$/.test(a.s) || /^\s/.test(b.s)) continue
    if (!(wordEnd.test(a.s) && wordStart.test(b.s))) continue
    if (a.t === 'text' || a.t === 'del') a.s += ' '
    else if (b.t === 'text') b.s = ' ' + b.s
    else a.s += ' '
  }
  // no doubled spaces where two segments meet
  for (let k = 1; k < out.length; k++) if (/\s$/.test(out[k - 1].s) && /^\s/.test(out[k].s)) out[k].s = out[k].s.replace(/^\s+/, '')
  return out
}

// ---------- writing ----------
export function checkWriting(d: StoryDraft, r: JudgeResult) {
  const why0 = sentences(d.why)[0] ?? ''
  if (/^(this|these|that|those|it|its|they|their|them|such|both|here|the (change|update|release|move|fix|new))\b/i.test(why0) || /\b(these|those)\b/i.test(why0)) {
    r.failures.push(`the first sentence of why must stand alone: name the thing, no "this", "these" or "it" without its noun: "${clip(why0)}"`)
  }
  const w0 = sentences(d.whatChanged)[0] ?? ''
  const a = contentWords(w0), b = contentWords(deltaText(d.delta))
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const jac = inter / (a.size + b.size - inter || 1)
  if (jac >= 0.5) r.failures.push(`whatChanged opens by restating the delta; start with the first fact the reader has not been told: "${clip(w0)}"`)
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
    if (k !== 'quote' && /!/.test(v.replace(/`[^`]*`/g, ''))) r.failures.push(`${k} has an exclamation mark`)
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

/**
 * The whole judge. `story` is the draft assembled into the contract's Story shape. `cleared` holds
 * the indexes of sentences the verifier answered "supported": their flags no longer block.
 */
export function judge(d: StoryDraft, story: Story, ctx: JudgeContext, cleared: Set<number> = new Set()): JudgeResult {
  const r: JudgeResult = { pass: false, codePass: false, failures: [], flags: [], sentences: [], stats: { claims: Array.isArray(d.claims) ? d.claims.length : 0, sentences: 0, snippetsFound: 0, advice: 0, flagged: 0 } }
  if (!Array.isArray(d.claims)) d.claims = []
  checkSentences(d, ctx, r)
  checkDelta(d, ctx, r)
  checkWriting(d, r)
  checkLengths(d, r)
  checkStyle(d, ctx, r)
  checkContract(story, r)
  r.failures = [...new Set(r.failures)]
  r.codePass = r.failures.length === 0
  r.pass = r.codePass && r.flags.every((f) => cleared.has(f.i))
  return r
}

/** The writer's JSON to a draft: trimmed fields, segments that carry their own spaces, no empty quote. */
export function toDraft(o: any): StoryDraft {
  const segs = Array.isArray(o?.delta?.segments) ? o.delta.segments : []
  return {
    topic: String(o?.topic ?? ''),
    headline: String(o?.headline ?? '').trim(),
    delta: { kind: o?.delta?.kind, segments: normaliseSegments(segs) },
    whatChanged: String(o?.whatChanged ?? '').trim(),
    why: String(o?.why ?? '').trim(),
    details: (Array.isArray(o?.details) ? o.details : []).map((x: unknown) => String(x ?? '').trim()).filter(Boolean),
    quote: o?.quote?.text?.trim() ? { text: o.quote.text.trim(), source: o.quote.source?.trim() || 'source' } : null,
    claims: (Array.isArray(o?.claims) ? o.claims : []).map((c: any) => ({ field: c?.field, sentence: String(c?.sentence ?? ''), snippet: String(c?.snippet ?? ''), text: String(c?.text ?? '') })),
  }
}

export const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 3) + '...' : s)
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
