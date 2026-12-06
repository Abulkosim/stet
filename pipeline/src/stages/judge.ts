// Stage 9, the judge. Code, not a model. It decides whether a written story may go on to the
// entailment verifier (verify.ts), and it fails closed: what code cannot establish, it rejects or
// flags for the verifier.
//
// Checks, each a function so they can be run alone (the hand-made edition runs a subset):
//   coverage   every published sentence (headline, the delta, the complete old reading of a
//              "changed" delta, whatChanged, why, details) maps to exactly one claim with exactly
//              that sentence; no claim covers part of a sentence or a sentence not in the story
//   snippets   every sentence has a snippet, in the text its label names (not merely in some
//              text), long enough to mean something and sharing a word with its sentence. There
//              is no snippet-free "advice": an instruction to the reader is a sentence like any
//              other, and its factual clause needs its snippet
//   hardTokens every version, number, flag and code span of a sentence is in its cited text,
//              on token boundaries (6.0.0 is not in 16.0.0)
//   polarity   a sentence whose negation words differ from its snippet's is flagged; only the
//              verifier can clear it
//   novelty    content words found in no fetched text: a few are flagged, many fail
//   quote      the writer names a text and a passage; code finds it in that text's body, widens
//              it to whole source sentences and publishes the source's own characters. If it
//              cannot, the quote is dropped, never the story
//   delta      valid for its kind, one strike and one caret at most, opens with the cluster's
//              organisation or product, an insertion starts at a phrase boundary with its verb;
//              short: 110 characters with both marks, a struck phrase of at most 5 words and an
//              inserted one of at most 9, no word marked on both sides
//   writing    the first sentence of why stands alone; whatChanged does not restate the delta and
//              names the versions of a release train; nobody is sent to "check the docs"
//   lengths    headline, sentence counts, details
//   style      no em dashes, no selling words
//   contract   validateEdition passes on an edition holding just this story
// Every failure has a fixed code (FAILURE_RULES); a retry gets the codes, never the messages.
import { validateEdition, deltaText, SCHEMA_VERSION, type Delta, type DeltaSegment, type Story } from '../../../shared/edition.ts'

export type Field = 'headline' | 'delta' | 'deltaOld' | 'whatChanged' | 'why' | 'details'
export const FIELDS: Field[] = ['headline', 'delta', 'deltaOld', 'whatChanged', 'why', 'details']

export interface Claim {
  field: Field
  sentence: string // the sentence of the story this claim supports, exactly as written in the story
  snippet: string // verbatim from the fetched text; empty only for an advice sentence in `why`
  text: string // label of the text the snippet comes from, e.g. "T1"
}

export type SentenceFlag = 'negation-differs' | 'novel-words' | 'sources-disagree'

export interface StoryDraft {
  topic: string
  headline: string
  delta: Delta
  whatChanged: string
  why: string
  details: string[]
  quote?: { text: string; label: string } | null // the writer's pick: a passage and the text it is in
  claims: Claim[]
}

export interface JudgeContext {
  texts: Record<string, string> // label -> fetched text (with its metadata header)
  subjects: string[] // names the delta may open with: the cluster's organisations and products
  topics: string[] // allowed topic names
  versions?: string[] // a release train's versions, newest first
  cutShort?: string[] // labels of texts capped before their end
  author?: string // when the primary source is a post on X: its author's handle, which the headline must name
  speakers?: Record<string, string> // label -> who says that text's words (E2); T1's is the story's own voice
  brief?: boolean // the short form a strong story gets after its rewrites failed (E4)
}

/** A quote as published: whole source sentences in the source's own characters. */
export interface ResolvedQuote {
  text: string
  label: string // the text it was found in
  context: string // the passage around it, for the verifier
}

/** A failure as a retry sees it: a fixed code, the field and the sentence's number in it. */
export interface TypedFailure {
  code: FailureCode
  field?: Field | 'quote' | 'topic'
  n?: number // 1-based sentence number within the field
  untrusted?: string // a token or words taken from the draft, labelled untrusted on retry
}

/** One published sentence and what the judge found for it. The verifier gets exactly this list. */
export interface SentenceCheck {
  i: number
  field: Field
  n: number // 1-based number within its field
  sentence: string
  snippet: string
  text: string // the cited label
  flags: SentenceFlag[] // what code could not settle (fixed codes); the verifier must answer "supported"
}

export interface JudgeResult {
  pass: boolean // no failure and no uncleared flag
  codePass: boolean // no failure; flags left for the verifier
  failures: string[]
  codes: TypedFailure[]
  flags: { i: number; sentence: string; flag: string }[]
  sentences: SentenceCheck[]
  quote: ResolvedQuote | null
  quoteDropped?: string // why the writer's quote is not published
  stats: { claims: number; sentences: number; snippetsFound: number; flagged: number }
}

/** What each failure code asks of the writer. Fixed text: this is what a retry is told. */
export const FAILURE_RULES = {
  'no-claim': 'This sentence has no claim whose sentence is exactly its words. Give it one.',
  'stray-claim': 'A claim names a sentence that is not in the story word for word. Remove it or copy the sentence exactly.',
  'duplicate-claim': 'This sentence has more than one claim. Give exactly one.',
  'no-snippet': 'This sentence has no snippet. Every sentence, an instruction to the reader included, needs one that supports it; drop the sentence if no text does.',
  'snippet-short': 'The snippet is too short to support the sentence (at least 20 characters).',
  'snippet-long': 'The snippet is longer than 300 characters.',
  'bad-label': 'The snippet names a text label that does not exist.',
  'snippet-wrong-text': 'The snippet is in another text than the one its label names. Fix the label.',
  'snippet-ellipsis': 'The snippet joins pieces with an ellipsis. Give one contiguous passage.',
  'snippet-missing': 'The snippet is not in the named text character for character.',
  'snippet-unrelated': 'The snippet shares no word with its sentence.',
  'token-missing': 'A version, number, flag or code span of this sentence is not in its cited text exactly. Use the text\'s own token or drop it.',
  'novel-words': 'This sentence uses words that appear in no text. Say only what the texts say.',
  'delta-empty': 'The delta has no segments.',
  'delta-opens-with-mark': 'The delta must open with plain words naming the subject, not with a mark.',
  'delta-subject': 'The delta must open with one of the subject names, as given.',
  'delta-not-sentence': 'The delta must start like a sentence, end with a full stop and be one sentence.',
  'delta-long': 'The delta with both marks is longer than 110 characters. Shorten it: subject, then a short struck phrase, then a short inserted phrase.',
  'del-long': 'The struck phrase is longer than 5 words. Strike only the old state itself.',
  'ins-long': 'The inserted phrase is longer than 9 words. Insert only the new state itself.',
  'ins-verb': 'The inserted phrase must start with its verb ("supports ...").',
  'ins-now': 'Do not start the inserted phrase with "now": the mark already says it is new. Start with the verb ("starts a Cloud chat ...").',
  'headline-inconsistent': 'The headline and the delta must agree with the body: the same actor and scope (a subset stays a subset), the body\'s dates and tense ("from January 5, 2027", not "requires" for a rule that starts later), and any exception the body states beside the claim, in the delta or the first sentence of why.',
  'delta-removed': 'There is no "removed" delta: a struck phrase alone would show a removal no sentence states. Write it as kind "added" with an inserted verb that says it ("Acme CLI {+drops the old prompt+}."), and give that sentence its claim.',
  'delta-no-verb': 'Read without its struck words, the delta must still be a whole sentence: the subject, then a verb. A removal is written as an insertion that says it ("Acme CLI {+drops the old prompt+}.", kind "added").',
  'headline-unclear': 'Read aloud without marks, the headline and the delta must each be one grammatical sentence a developer understands on first read: the product alone as the subject (any command or flag after the verb), named once, and the changed thing named with the noun a reader would search for ("post-quantum cryptography migration", not "systems migration").',
  'delta-stacked-subject': 'The subject is the product alone. Put the command, flag or file after the verb: "Claude Code {+exits 1 from `claude -p` when ...+}", not "Claude Code `claude -p` runs {+exit 1 ...+}".',
  'why-restates-headline': 'The first sentence of why repeats the headline. Add what the headline does not say: a consequence, a scope, a deadline or the next command.',
  'quote-repeats': 'The quote repeats what the headline and the delta already say. Quote a sentence that adds something, or none.',
  'ins-boundary': 'The inserted phrase sits inside a phrase. Move the mark to where the verb starts.',
  'marks-share-words': 'The struck and the inserted phrase share words. Keep shared words outside both marks; mark only what changed.',
  'marks-apart': 'A "changed" delta has its struck and inserted phrases next to each other, struck first.',
  'why-pronoun': 'The first sentence of why must name what it is about, with no "this", "these" or "it" pointing back.',
  'whatchanged-restates': 'whatChanged opens by restating the delta. Start with the first fact the reader has not been told.',
  'train-versions': 'This story covers several releases: whatChanged must say which versions it covers, newest and oldest.',
  'docs-pointer': 'Do not send the reader to the docs or notes. State what the text says.',
  'headline-long': 'The headline is longer than 80 characters.',
  'post-attribution': 'The primary source is a post on X: the headline must name its author by handle, as given in untrusted_subject_names, and say what the author says or shows.',
  'attribution-repeated': 'Name the primary text\'s speaker in the marked line and at most once more; a sentence that cites the primary text needs no name. Only a sentence citing another speaker\'s text names that speaker. Rewrite the sentences that open with the same "X says" or "According to X".',
  'story-meta': 'Write about the change, never about the story or the page: no "The story covers", "This story", "The entry". Say the thing itself.',
  'dangling-referent': 'A field\'s first sentence must stand without the marked line: never "earlier than that", "this change" or a pronoun whose thing is not in the same field. Name the thing.',
  'whatchanged-count': 'whatChanged must have 2 to 4 sentences.',
  'why-count': 'why must have 2 or 3 sentences.',
  'details-count': 'details must have 2 to 4 items (none in a brief).',
  'claim-attribution': 'This sentence cites a text whose speaker is not the story\'s primary source. Name that speaker in the sentence ("Raschka measured ...", "Vercel says ..."), or cite the primary source.',
  'superlative-unsupported': 'A superlative or an optimum ("best", "fastest", "optimal") needs the cited text to say it in those words, and the sentence must name who says it. Otherwise give the measured numbers.',
  'why_is_consequence': 'why must state a consequence for the reader, in the order the story needs: a behaviour change (trigger, what the reader observes, who is affected, then the fix), availability (where, preview or GA, what it lets the reader do, the limit), research (the evidence and its author, the result that changes the reading, the caveat), distribution or pricing (what changes in access or cost, for whom, limits and dates). Setup steps go in details.',
  'detail-long': 'A detail is longer than 220 characters.',
  'sentence-long': 'A sentence is longer than 260 characters.',
  'em-dash': 'No em dashes.',
  'selling': 'No selling words.',
  'exclamation': 'No exclamation marks.',
  'topic': 'The topic must be one of the topics given.',
  'contract': 'The story breaks the edition contract.',
  'source-terms': 'The checking model found this claim not stated in the source (its reason is the untrusted detail). Say the same claim in the source\'s own terms: no qualifier the source does not attach to it, no subject wider than the source\'s. Change nothing else.',
  'not-stated': 'The checking model found this sentence not stated in its cited text. Support it with a snippet that states it, or drop it.',
  'contradicted': 'The checking model found this sentence contradicted by its cited text. Fix it to say what the text says, or drop it.',
  'delta-not-standalone': 'The delta, read without its struck words, is the headline and must stand alone: a reader who has seen nothing else can tell who did what to what. Keep the actors (both organisations when the texts name two), the object, whose it is, and the date or number the story turns on, as the texts state them, with "preview" and the surface when the texts say so. If that does not fit with a strike, write kind "added" with one insertion and no strike.',
  'why-off-headline': 'The first sentence of why does not tell the reader what the headline\'s change means for them. Say what it lets the reader do, forces them to do, or by when; do not restate the headline or explain another change.',
} as const
export type FailureCode = keyof typeof FAILURE_RULES

/** Failures of fact: fail closed. Every other code is editorial (writing rules). */
export const FACTUAL_CODES = new Set<string>(['no-claim', 'stray-claim', 'duplicate-claim', 'no-snippet', 'snippet-short', 'snippet-long', 'bad-label', 'snippet-wrong-text', 'snippet-ellipsis', 'snippet-missing', 'snippet-unrelated', 'token-missing', 'novel-words', 'not-stated', 'contradicted', 'contract', 'claim-attribution', 'superlative-unsupported'])
/** Do these failures all sit in the fields the editorial loop rewrites: the headline, the delta (its marks and length) and why? */
export const LOOP_FIELDS = new Set(['headline', 'delta', 'deltaOld', 'why'])
export const inHeadlineOrWhy = (codes: TypedFailure[]) => codes.length > 0 && codes.every((c) => !!c.field && LOOP_FIELDS.has(c.field))
export const touchesDelta = (codes: TypedFailure[]) => codes.some((c) => c.field === 'delta' || c.field === 'deltaOld' || c.field === 'headline')

/** A1: the plain headline is the delta as it reads now, without its final full stop; never written separately. */
export function headlineOf(delta: Delta | null | undefined): string {
  if (!delta || !Array.isArray(delta.segments)) return ''
  return deltaText(delta).trim().replace(/\.$/, '').trim()
}

function fail(r: JudgeResult, code: FailureCode, msg: string, at?: { field?: TypedFailure['field']; n?: number; untrusted?: string }) {
  r.failures.push(msg)
  r.codes.push({ code, ...(at?.field ? { field: at.field } : {}), ...(at?.n ? { n: at.n } : {}), ...(at?.untrusted ? { untrusted: at.untrusted.slice(0, 120) } : {}) })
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

// ---------- the draft's sentences ----------

/** The old reading of a "changed" delta: the sentence with the struck words in and the inserted words out. */
export function deltaOldText(d: Delta): string {
  return d.segments
    .filter((g) => g.t !== 'ins')
    .map((g) => g.s)
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim()
}

/** Every published sentence of a draft, in order: the list claims must match one to one. */
export function storySentences(d: StoryDraft): { field: Field; sentence: string; n: number }[] {
  const out: { field: Field; sentence: string; n: number }[] = []
  const add = (field: Field, sentence: string) => out.push({ field, sentence, n: out.filter((x) => x.field === field).length + 1 })
  // the headline is the delta read without its struck words (A1): one sentence, one claim
  add('delta', deltaText(d.delta))
  if (d.delta.kind === 'changed' && d.delta.segments.some((g) => g.t === 'del')) add('deltaOld', deltaOldText(d.delta))
  for (const s of sentences(d.whatChanged)) add('whatChanged', s)
  for (const s of sentences(d.why)) add('why', s)
  for (const det of d.details) for (const s of sentences(det)) add('details', s)
  return out
}

// ---------- the quote ----------

/** Lowercase, quote-folded, whitespace-collapsed text with a map from each output char to its source index. */
function normWithMap(raw: string): { text: string; map: number[] } {
  let text = ''
  const map: number[] = []
  let i = 0
  for (const ch of raw) {
    let c = ch.normalize('NFKC').replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"').replace(/[`*]/g, '').replace(/ /g, ' ').toLowerCase()
    if (/^\s+$/.test(c)) c = ' '
    for (const x of c) {
      if (x === ' ' && (text === '' || text.endsWith(' '))) continue
      text += x
      map.push(i)
    }
    i += ch.length
  }
  return { text, map }
}

/** Sentence spans [start, end) of a raw text: line breaks and sentence ends split it. */
export function sentenceSpans(raw: string): [number, number][] {
  const out: [number, number][] = []
  let lineStart = 0
  for (const line of raw.split('\n')) {
    const re = /(?<=[.!?]["'”’)\]]*)\s+(?=[A-Z`0-9"'(“‘])/g
    let from = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(line))) {
      const before = line.slice(0, m.index)
      if (/\b(e\.g|i\.e|etc|vs|Mr|Dr|No)\.$/i.test(before)) continue
      out.push([lineStart + from, lineStart + m.index])
      from = m.index + m[0].length
    }
    if (line.slice(from).trim()) out.push([lineStart + from, lineStart + line.length])
    lineStart += line.length + 1
  }
  return out
}

/**
 * Find the writer's quote in the body of the text it names (never in the metadata header code
 * adds), widen it to whole source sentences and return the source's own characters. Null, with
 * the reason, when that cannot be done: the quote is then dropped, never the story.
 */
export function resolveQuote(q: { text: string; label: string } | null | undefined, texts: Record<string, string>, cutShort: Set<string> = new Set()): { quote: ResolvedQuote | null; dropped?: string } {
  const want = normWithMap(String(q?.text ?? '').trim()).text.trim()
  if (!want) return { quote: null }
  const labels = [q!.label, ...Object.keys(texts).filter((l) => l !== q!.label)].filter((l) => l in texts)
  for (const label of labels) {
    const full = texts[label]
    const cut = full.indexOf('\n\n')
    const offset = cut >= 0 ? cut + 2 : 0
    const body = full.slice(offset)
    const n = normWithMap(body)
    const at = n.text.indexOf(want)
    if (at < 0) continue
    const rawStart = n.map[at]
    const rawEnd = n.map[at + want.length - 1] + 1
    const spans = sentenceSpans(body)
    const first = spans.find(([a, b]) => rawStart >= a && rawStart < b)
    const last = spans.find(([a, b]) => rawEnd - 1 >= a && rawEnd - 1 < b)
    if (!first || !last) return { quote: null, dropped: 'not inside whole sentences' }
    let text = body.slice(first[0], last[1])
    if (text.includes('\n')) return { quote: null, dropped: 'spans more than one line of the source' }
    text = text.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim()
    if (text.length > 240) return { quote: null, dropped: `the whole sentence is ${text.length} characters; at most 240` }
    if (EM_DASH.test(text)) return { quote: null, dropped: 'the source sentence has an em dash' }
    // a capped text: what follows the quote may be gone, and with it a qualifier ("but only ...")
    if (cutShort.has(label) && body.length - last[1] < 200) return { quote: null, dropped: 'ends where the text was cut short, so what follows it is unknown' }
    const a = Math.max(0, first[0] - 300)
    const b = Math.min(body.length, last[1] + 300)
    const context = `${a > 0 ? '…' : ''}${body.slice(a, b).replace(/\s+/g, ' ').trim()}${b < body.length ? '…' : ''}`
    return { quote: { text, label, context } }
  }
  return { quote: null, dropped: 'not found in the body of any text' }
}

/** The quote a story may publish, or null with the reason it is dropped. */
const REPORTED = /\b(?:[A-Z][\w.'-]+(?:\s+[A-Z][\w.'-]+)*)\s+(?:wrote|writes|said|says|told|noted|argued|put it|explained)\b|\baccording to\s+[A-Z@]|\bas\s+(?:the\s+)?[^,]{0,80}\b(?:wrote|said|noted|put it)\b/

export function storyQuote(d: StoryDraft, texts: Record<string, string>, cutShort: Set<string> = new Set()): { quote: ResolvedQuote | null; dropped?: string } {
  const r = resolveQuote(d.quote, texts, cutShort)
  if (!r.quote) return r
  // A2: a passage in which the author reports someone else's words is not that person's quote
  if (REPORTED.test(r.quote.text)) return { quote: null, dropped: "reports someone else's words" }
  const about = contentWords(`${d.headline} ${deltaText(d.delta)} ${d.whatChanged} ${d.why} ${d.details.join(' ')}`)
  const qw = [...contentWords(r.quote.text)]
  if (!qw.some((w) => about.has(w))) return { quote: null, dropped: 'shares no word with the rest of the story' }
  // a third telling of the same fact: the headline and the delta already say it
  const told = new Set([...contentWords(`${d.headline} ${deltaText(d.delta)}`)].map(stem))
  if (qw.length && qw.filter((w) => told.has(stem(w))).length / qw.length >= 0.75) return { quote: null, dropped: 'repeats what the headline and the delta say' }
  // a quote adds something why does not already say (E5)
  const why = new Set([...contentWords(d.why)].map(stem))
  if (qw.length && qw.filter((w) => why.has(stem(w))).length / qw.length >= 0.6) return { quote: null, dropped: 'repeats what why says' }
  // nor a sentence of it that is a detail or what changed again (sentences an extractor glued
  // together, "sign-in.Subscribe", are split too)
  const told2 = [d.whatChanged, ...d.details].flatMap((f) => String(f ?? '').split(/(?<=[.!?])\s+/)).map((x) => new Set([...contentWords(x)].map(stem))).filter((x) => x.size >= 4)
  for (const part of r.quote.text.split(/(?<=[.!?])\s+|(?<=[a-z][.!?])(?=[A-Z])/)) {
    const pw = [...contentWords(part)].map(stem)
    if (pw.length >= 4 && told2.some((t) => pw.filter((w) => t.has(w)).length / pw.length >= 0.6)) return { quote: null, dropped: 'repeats a sentence the story already has' }
  }
  return r
}

/** Coverage, snippets, hard tokens, polarity and novelty: one pass over the sentences. */
export function checkSentences(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const normTexts: Record<string, string> = Object.fromEntries(Object.entries(ctx.texts).map(([k, v]) => [k, norm(v)]))
  const prefixes = corpusPrefixes(Object.values(ctx.texts))
  const all = storySentences(d)
  r.stats.sentences = all.length
  // the old reading is one sentence code builds from the marks: its claim is found by field
  const key = (f: string, s: string) => (f === 'deltaOld' ? 'deltaOld\u0000' : `${f}\u0000${norm(s)}`)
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
    if (n === 0) fail(r, 'stray-claim', `claim for a ${field} sentence that is not in the story, word for word: "${clip(cs[0].sentence ?? '')}"`, { field: FIELDS.includes(field as Field) ? (field as Field) : undefined })
    else if (cs.length > n) fail(r, 'duplicate-claim', `${cs.length} claims for one ${field} sentence; give exactly one: "${clip(sent || cs[0].sentence || '')}"`, { field: field as Field })
  }
  all.forEach((s, i) => {
    const claim = pool.get(key(s.field, s.sentence))?.shift()
    const chk: SentenceCheck = { i, field: s.field, n: s.n, sentence: s.sentence, snippet: claim?.snippet ?? '', text: claim?.text ?? '', flags: [] }
    r.sentences.push(chk)
    const at = { field: s.field, n: s.n }
    if (!claim) return void fail(r, 'no-claim', `no claim for this ${s.field} sentence (the claim's sentence must be exactly the sentence): "${clip(s.sentence)}"`, at)
    const snippet = (claim.snippet ?? '').trim()
    if (!snippet) return void fail(r, 'no-snippet', `${s.field} sentence has no snippet: "${clip(s.sentence)}"`, at)
    const sn = norm(snippet)
    if (sn.length < 12) return void fail(r, 'snippet-short', `snippet too short to support "${clip(s.sentence)}": "${snippet}"`, at)
    if (snippet.length > 320) return void fail(r, 'snippet-long', `snippet is ${snippet.length} chars; at most 300: "${clip(snippet)}"`, at)
    const label = claim.text
    if (!(label in normTexts)) return void fail(r, 'bad-label', `snippet cites "${label}", which is not one of the texts (${Object.keys(normTexts).join(', ')})`, at)
    if (!normTexts[label].includes(sn)) {
      const elsewhere = Object.keys(normTexts).find((k) => normTexts[k].includes(sn))
      if (elsewhere) return void fail(r, 'snippet-wrong-text', `snippet is in ${elsewhere}, not in ${label} as cited: "${clip(snippet, 100)}"`, at)
      if (/\.\.\.|…/.test(snippet)) return void fail(r, 'snippet-ellipsis', `snippet joins pieces with an ellipsis; give one contiguous passage: "${clip(snippet)}"`, at)
      return void fail(r, 'snippet-missing', `snippet not in the fetched text (${label}): "${clip(snippet, 120)}"`, at)
    }
    r.stats.snippetsFound++
    const sw = contentWords(s.sentence)
    const nw = contentWords(snippet)
    if (sw.size && ![...sw].some((w) => nw.has(w) || [...nw].some((x) => x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))) {
      fail(r, 'snippet-unrelated', `snippet shares no word with its sentence "${clip(s.sentence)}": "${clip(snippet)}"`, at)
    }
    // every hard token of the sentence is in the text it cites, as a whole token
    for (const t of hardTokens(s.sentence)) if (!hasToken(normTexts[label], t)) fail(r, 'token-missing', `"${t}" is not in ${label} as a whole token (${s.field}: "${clip(s.sentence, 60)}")`, { ...at, untrusted: t })
    const ns = negations(s.sentence).join(',')
    const nn = negations(snippet).join(',')
    // flags are fixed codes: what goes to the verifier carries no words of the draft
    if (ns !== nn) chk.flags.push('negation-differs')
    const novel = novelWords(s.sentence, prefixes)
    // F2: a few connecting words ("according", "points", "sits") are prose, for the verifier to
    // judge; code fails only a sentence that is mostly words no text has
    const own = novelWords(s.sentence, new Set())
    if (novel.length >= 3 && novel.length / Math.max(1, own.length) >= 0.5) fail(r, 'novel-words', `words in no fetched text: ${novel.join(', ')} ("${clip(s.sentence)}")`, { ...at, untrusted: novel.join(', ') })
    else if (novel.length) chk.flags.push('novel-words')
  })
  checkSpeakers(d, ctx, r)
  for (const c of r.sentences) for (const f of c.flags) r.flags.push({ i: c.i, sentence: c.sentence, flag: f })
  r.stats.flagged = r.sentences.filter((c) => c.flags.length).length
  // the quote: found, widened and rendered by code; dropped (never failed) when it cannot be
  const q = storyQuote(d, ctx.texts, new Set(ctx.cutShort ?? []))
  r.quote = q.quote
  if (q.dropped) r.quoteDropped = q.dropped
}

// ---------- the delta ----------
const FUNCTION_WORDS = new Set('the a an of to for with in on at by from and or but its their his her this that these those into onto than as via about per new more less some any our your'.split(' '))
const firstWord = (s: string) => (s.trim().match(/^[\w'`-]+/)?.[0] ?? '').toLowerCase().replace(/`/g, '')
const lastWord = (s: string) => (s.trim().match(/[\w'`-]+$/)?.[0] ?? '').toLowerCase().replace(/`/g, '')

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean)

const AUX = new Set('is are was were be been has have had can could will would must may might should does do did now no not never lets gets'.split(' '))
/** A crude test that words after a subject start a predicate: a verb form within the first few words. */
export function looksLikeVerbPhrase(rest: string): boolean {
  const ws = rest.toLowerCase().replace(/[^a-z0-9'.\s-]/g, ' ').split(/\s+/).filter(Boolean)
  if (ws.length < 2 && !(ws.length === 1 && /[a-z]+(s|ed)\.?$/.test(ws[0]))) return false
  return ws.slice(0, 4).some((w) => AUX.has(w.replace(/\.$/, '')) || /^[a-z]{3,}(s|ed)\.?$/.test(w))
}

export function checkDelta(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const segs = d.delta?.segments ?? []
  const at = { field: 'delta' as Field }
  if (!segs.length) return void fail(r, 'delta-empty', 'delta has no segments', at)
  if (segs[0].t !== 'text') fail(r, 'delta-opens-with-mark', 'delta must open with plain words that name the subject, not with a mark', at)
  const line = deltaText(d.delta)
  const subjects = ctx.subjects.filter((s) => s.trim().length >= 2)
  // the organisation or product a reader recognises comes first
  const opens = subjects.some((s) => new RegExp(`^${escapeRe(norm(s))}($|[^a-z0-9])`).test(norm(line)))
  if (!opens) fail(r, 'delta-subject', `delta must open with the organisation or product, as a reader knows it: one of ${subjects.slice(0, 8).join(', ')}; it opens "${clip(line, 50)}"`, at)
  if (!/^[A-Z0-9`"]/.test(line) && !subjects.some((s) => line.startsWith(s))) fail(r, 'delta-not-sentence', `delta must start like a sentence: "${clip(line)}"`, at)
  if (!/[.!?]$/.test(line)) fail(r, 'delta-not-sentence', `delta must end with a full stop: "${clip(line)}"`, at)
  if (sentences(line).length > 1) fail(r, 'delta-not-sentence', `delta must be one sentence: "${clip(line)}"`, at)
  // what the reader sees: the whole sentence with the struck and the inserted words
  const full = segs.map((g) => g.s).join('').replace(/\s+/g, ' ').trim()
  if (full.length > 110) fail(r, 'delta-long', `delta is ${full.length} chars with both marks; at most 110`, at)
  const del = segs.filter((g) => g.t === 'del')
  const ins = segs.filter((g) => g.t === 'ins')
  for (const g of del) if (words(g.s).length > 5) fail(r, 'del-long', `struck phrase is ${words(g.s).length} words; at most 5: "${clip(g.s.trim(), 60)}"`, at)
  for (const g of ins) if (words(g.s).length > 9) fail(r, 'ins-long', `inserted phrase is ${words(g.s).length} words; at most 9: "${clip(g.s.trim(), 60)}"`, at)
  // shared words stay outside both marks: only the change is marked
  if (del.length && ins.length) {
    const a = contentWords(del.map((g) => g.s).join(' '))
    const b = contentWords(ins.map((g) => g.s).join(' '))
    const both = [...a].filter((w) => b.has(w))
    if (both.length) fail(r, 'marks-share-words', `the struck and inserted phrases both say "${both.join('", "')}"; keep shared words outside the marks`, { ...at, untrusted: both.join(', ') })
  }
  if (d.delta.kind === 'removed') fail(r, 'delta-removed', 'kind "removed" is not used: write the removal as an inserted verb ("drops ...", kind "added")', at)
  if (d.delta.kind === 'changed') {
    const k = segs.findIndex((g) => g.t === 'del')
    if (k < 0 || segs[k + 1]?.t !== 'ins') fail(r, 'marks-apart', 'a "changed" delta has its struck phrase directly before its inserted phrase', at)
  }
  // the struck words are always gone: what is left is a whole sentence, the subject and then a verb
  const opener = subjects.filter((x) => norm(line).startsWith(norm(x))).sort((a, b) => b.length - a.length)[0] ?? ''
  let rest = line.slice(opener.length).trim().replace(/`[^`]*`/g, 'X')
  // A1: both actors when both made it ("Anthropic and OpenAI ..."), and whose it is ("... OpenAI's own migration")
  for (const x of subjects) {
    const m = rest.match(new RegExp(`^and\\s+${escapeRe(x)}(?=$|[^A-Za-z0-9])`, 'i'))
    if (m) {
      rest = rest.slice(m[0].length).trim()
      break
    }
  }
  if (/^('s|’s)\s/.test(rest) || /^\S+('s|’s)\s/.test(rest)) rest = rest.replace(/^\S*('s|’s)\s+((?:[\w-]+\s+){0,3}?)(?=\S+\s+(?:is|are|was|were|has|have|will|can|[a-z]{3,}(?:s|ed))\b)/i, '')
  if (/^`/.test(line.slice(opener.length).trim())) fail(r, 'delta-stacked-subject', `a command or flag is stacked onto the subject before the verb: "${clip(line)}"`, at)
  if (!looksLikeVerbPhrase(rest)) fail(r, 'delta-no-verb', `read without its struck words, the delta has no verb after the subject: "${clip(line)}"`, at)
  // an insertion is a whole phrase that starts with its verb, at a phrase boundary (amendment 8)
  segs.forEach((g, k) => {
    if (g.t !== 'ins') return
    const fw = firstWord(g.s)
    if (fw === 'now') fail(r, 'ins-now', `the inserted phrase starts with "now"; the mark already says it is new: "${clip(g.s.trim(), 50)}"`, at)
    if (FUNCTION_WORDS.has(fw)) fail(r, 'ins-verb', `the inserted phrase must start with its verb ("supports ..."), not "${fw}": "${clip(g.s.trim(), 50)}"`, at)
    let p = k - 1
    while (p >= 0 && segs[p].t === 'del') p--
    const before = p >= 0 ? segs[p].s : ''
    const lw = lastWord(before)
    if (lw && FUNCTION_WORDS.has(lw)) fail(r, 'ins-boundary', `the inserted phrase sits inside a phrase (after "${lw}"); move the mark to where the verb starts`, at)
  })
}

/** Readers see the struck words and the inserted words side by side: they never run together. */
export function normaliseSegments(segs: DeltaSegment[]): DeltaSegment[] {
  const out = segs.filter((g) => g && typeof g.s === 'string' && g.s.length > 0).map((g) => ({ t: g.t, s: g.s.replace(/\s+/g, ' ') }))
  // a text segment of only a space between two segments is that space, not a segment: it goes
  // to the segment before it, so a struck phrase stays directly before its inserted phrase
  for (let k = out.length - 2; k >= 1; k--) {
    if (out[k].t === 'text' && !out[k].s.trim()) {
      if (!/\s$/.test(out[k - 1].s)) out[k - 1].s += ' '
      out.splice(k, 1)
    }
  }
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
const DOCS_POINTER = /\b(check|see|read|consult|refer to|review)\b[^.]*\b(docs|documentation|changelog|release notes|guide|pages?)\b/i

export function checkWriting(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const why0 = sentences(d.why)[0] ?? ''
  if (/^(this|these|that|those|it|its|they|their|them|such|both|here|the (change|update|release|move|fix|new))\b/i.test(why0) || /\b(these|those)\b/i.test(why0)) {
    fail(r, 'why-pronoun', `the first sentence of why must stand alone: name the thing, no "this", "these" or "it" without its noun: "${clip(why0)}"`, { field: 'why', n: 1 })
  }
  // the first sentence of why adds to the headline (the verifier judges this too)
  {
    const a = contentWords(why0), b = new Set([...contentWords(d.headline)].map(stem))
    const covered = [...a].filter((x) => b.has(stem(x))).length
    if (a.size && covered / a.size >= 0.8) fail(r, 'why-restates-headline', `the first sentence of why repeats the headline: "${clip(why0)}"`, { field: 'why', n: 1 })
  }
  const w0 = sentences(d.whatChanged)[0] ?? ''
  const a = contentWords(w0), b = contentWords(`${d.headline} ${deltaText(d.delta)}`)
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const jac = inter / (a.size + b.size - inter || 1)
  if (jac >= 0.5) fail(r, 'whatchanged-restates', `whatChanged opens by restating the delta; start with the first fact the reader has not been told: "${clip(w0)}"`, { field: 'whatChanged', n: 1 })
  // a release train: whatChanged says which versions the story covers
  const v = (ctx.versions ?? []).filter(Boolean)
  if (v.length > 1) {
    const wc = norm(d.whatChanged)
    const missing = [v[0], v[v.length - 1]].filter((x) => !hasToken(wc, x))
    if (missing.length) fail(r, 'train-versions', `whatChanged must name the versions covered (${v[v.length - 1]} to ${v[0]}); missing ${missing.join(', ')}`, { field: 'whatChanged' })
  }
  // the reader gets the answer, not a pointer to where it is
  for (const [field, text] of [['why', d.why], ['details', d.details.join(' ')]] as [Field, string][]) {
    sentences(text).forEach((s, k) => {
      if (DOCS_POINTER.test(s)) fail(r, 'docs-pointer', `${field} sends the reader to the docs; state what the text says: "${clip(s)}"`, { field, n: k + 1 })
    })
  }
}

export function checkLengths(d: StoryDraft, r: JudgeResult, brief = false) {
  if (!d.headline) fail(r, 'headline-long', 'the delta gives no headline', { field: 'delta' })
  const wc = sentences(d.whatChanged).length
  const wy = sentences(d.why).length
  // a brief (E4): the headline, the delta, one or two sentences of what changed, one sentence of why, nothing else
  if (brief) {
    if (wc < 1 || wc > 2) fail(r, 'whatchanged-count', `whatChanged has ${wc} sentences; 1 to 2 in a brief`, { field: 'whatChanged' })
    if (wy !== 1) fail(r, 'why-count', `why has ${wy} sentences; 1 in a brief`, { field: 'why' })
    if (d.details.length) fail(r, 'details-count', `${d.details.length} details; none in a brief`, { field: 'details' })
  } else {
    if (wc < 2 || wc > 4) fail(r, 'whatchanged-count', `whatChanged has ${wc} sentences; 2 to 4`, { field: 'whatChanged' })
    if (wy < 2 || wy > 3) fail(r, 'why-count', `why has ${wy} sentences; 2 to 3`, { field: 'why' })
    if (d.details.length < 2 || d.details.length > 4) fail(r, 'details-count', `${d.details.length} details; 2 to 4`, { field: 'details' })
  }
  d.details.forEach((x, k) => {
    if (x.length > 220) fail(r, 'detail-long', `detail is ${x.length} chars; at most 220: "${clip(x)}"`, { field: 'details', n: k + 1 })
  })
  for (const [field, t] of [['whatChanged', d.whatChanged], ['why', d.why]] as [Field, string][]) sentences(t).forEach((s, k) => {
    if (s.length > 260) fail(r, 'sentence-long', `sentence is ${s.length} chars; at most 260: "${clip(s)}"`, { field, n: k + 1 })
  })
}

export function checkStyle(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const parts: [Field, string, number?][] = [
    ['headline', d.headline],
    ['delta', d.delta.segments.map((g) => g.s).join('')],
    ['whatChanged', d.whatChanged],
    ['why', d.why],
    ...d.details.map((x, i) => ['details', x, i + 1] as [Field, string, number]),
  ]
  for (const [k, v, n] of parts) {
    const name = n ? `${k}[${n - 1}]` : k
    if (EM_DASH.test(v)) fail(r, 'em-dash', `${name} has an em dash`, { field: k, n })
    const m = v.match(SELLING)
    if (m) fail(r, 'selling', `${name} uses the selling word "${m[0]}"`, { field: k, n, untrusted: m[0] })
    if (/!/.test(v.replace(/`[^`]*`/g, ''))) fail(r, 'exclamation', `${name} has an exclamation mark`, { field: k, n })
  }
  if (!ctx.topics.includes(d.topic)) fail(r, 'topic', `topic "${d.topic}" is not one of: ${ctx.topics.join(', ')}`, { field: 'topic' })
}

export function checkContract(story: Story, r: JudgeResult) {
  const e = {
    schemaVersion: SCHEMA_VERSION,
    number: 1,
    date: '2000-01-01',
    generatedAt: new Date(0).toISOString(),
    window: { from: new Date(0).toISOString(), to: new Date(0).toISOString() },
    counts: { sourcesRead: 0, itemsSeen: 1, routine: 0, kept: 1, cut: 0, merged: 0 },
    stories: [story],
    trims: [],
    noise: [],
  }
  for (const p of validateEdition(e)) fail(r, 'contract', `contract: ${p}`)
}

/**
 * The whole judge. `story` is the draft assembled into the contract's Story shape. `cleared` holds
 * the indexes of sentences the verifier answered "supported": their flags no longer block.
 */
export function judge(d0: StoryDraft, story: Story, ctx: JudgeContext, cleared: Set<number> = new Set()): JudgeResult {
  // A1: the headline is the delta as it reads now; a separately written one is never judged or published
  const d: StoryDraft = { ...d0, ...(d0.delta && Array.isArray(d0.delta.segments) ? { headline: headlineOf(d0.delta) } : {}), claims: Array.isArray(d0.claims) ? d0.claims.filter((c) => c?.field !== 'headline') : [] }
  const r: JudgeResult = { pass: false, codePass: false, failures: [], codes: [], flags: [], sentences: [], quote: null, stats: { claims: Array.isArray(d.claims) ? d.claims.length : 0, sentences: 0, snippetsFound: 0, flagged: 0 } }
  checkSentences(d, ctx, r)
  checkDelta(d, ctx, r)
  checkWriting(d, ctx, r)
  checkLengths(d, r, !!ctx.brief)
  checkStyle(d, ctx, r)
  checkContract(story, r)
  if (ctx.author && !d.headline.toLowerCase().includes(ctx.author.toLowerCase())) fail(r, 'post-attribution', `headline must name the post's author, ${ctx.author}`, { field: 'headline' })
  checkAttributionRepeats(d, r)
  checkReferents(d, r)
  r.failures = [...new Set(r.failures)]
  const seenCodes = new Set<string>()
  r.codes = r.codes.filter((c) => {
    const k = JSON.stringify(c)
    if (seenCodes.has(k)) return false
    seenCodes.add(k)
    return true
  })
  r.codePass = r.failures.length === 0
  r.pass = r.codePass && r.flags.every((f) => cleared.has(f.i))
  return r
}

/** The writer's JSON to a draft: trimmed fields, segments that carry their own spaces, no empty quote. */
export function toDraft(o: any): StoryDraft {
  const segs = Array.isArray(o?.delta?.segments) ? o.delta.segments : []
  const delta = { kind: o?.delta?.kind, segments: normaliseSegments(segs) }
  return {
    topic: String(o?.topic ?? ''),
    headline: headlineOf(delta),
    delta,
    whatChanged: String(o?.whatChanged ?? '').trim(),
    why: String(o?.why ?? '').trim(),
    details: (Array.isArray(o?.details) ? o.details : []).map((x: unknown) => String(x ?? '').trim()).filter(Boolean),
    quote: typeof o?.quote?.text === 'string' && o.quote.text.trim() ? { text: o.quote.text.trim(), label: String(o.quote.label ?? o.quote.source ?? '').trim() } : null,
    // a claim for a separately written headline (older answers) has no sentence to stand for
    claims: (Array.isArray(o?.claims) ? o.claims : []).filter((c: any) => c?.field !== 'headline').map((c: any) => ({ field: c?.field, sentence: String(c?.sentence ?? ''), snippet: String(c?.snippet ?? ''), text: String(c?.text ?? '') })),
  }
}

export const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 3) + '...' : s)
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Words that claim more scope than a source's "can", "may" or "in our tests" (A4). */
const UNIVERSAL = /\b(whenever|always|every|any|never|guarantees?|guaranteed|all)\b/i

/** Words that make a claim of rank: the text must say it in those terms, and the sentence names who says it. */
const SUPERLATIVE = /\b(best|fastest|cheapest|largest|biggest|smallest|strongest|highest|lowest|optimal|optimum|state[- ]of[- ]the[- ]art)\b/i

/** The names a sentence may use for a speaker: the whole name, a handle with or without @, each long word of it. */
export function speakerNames(speaker: string): string[] {
  const out = new Set<string>()
  const t = speaker.trim()
  if (!t) return []
  out.add(t.toLowerCase())
  for (const m of t.matchAll(/@([A-Za-z0-9_]{2,15})/g)) {
    out.add(`@${m[1].toLowerCase()}`)
    out.add(m[1].toLowerCase())
  }
  // "Sebastian Raschka (@rasbt)", "Roman Olynyk and Zachary Chen", "Hugging Face": each name-like word of 4+ letters
  for (const w of t.replace(/\([^)]*\)/g, ' ').split(/[\s,&]+|\band\b/)) if (/^[\p{L}][\p{L}'’.-]{3,}$/u.test(w) && !/^(the|blog|news|team|inc|labs?)$/i.test(w)) out.add(w.toLowerCase())
  return [...out]
}
const names = (sentence: string, speaker: string) => {
  const low = sentence.toLowerCase()
  return speakerNames(speaker).some((n) => new RegExp(`(^|[^\\p{L}\\p{N}_@])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}_])`, 'u').test(low))
}

/** Identifiers of a model-like form ("Qwen3.6-35B-A3B", "GPT-4.5"): letters and digits joined by a hyphen. */
const IDENT = /\b[A-Za-z][A-Za-z0-9.]*\d[A-Za-z0-9.]*(?:-[A-Za-z0-9.]+)+\b|\b[A-Za-z]+-\d[A-Za-z0-9.]*(?:-[A-Za-z0-9.]+)*\b/g
const skeleton = (t: string) => t.toLowerCase().replace(/\d+/g, '#')

/**
 * E2 and E6, per sentence and the text it cites: a claim from a text whose speaker is not the
 * primary's names that speaker (the sentence itself, or the sentence before it in the same field
 * citing the same text); a superlative is in the cited text and attributed; an identifier one text
 * gives and another gives differently is flagged for the verifier ("sources-disagree").
 */
export function checkSpeakers(d: StoryDraft, ctx: JudgeContext, r: JudgeResult) {
  const sp = ctx.speakers ?? {}
  const own = sp.T1 ?? ''
  const normTexts: Record<string, string> = Object.fromEntries(Object.entries(ctx.texts).map(([k, v]) => [k, v.toLowerCase()]))
  let prev: SentenceCheck | null = null
  for (const s of r.sentences) {
    const label = s.text
    const at = { field: s.field, n: s.n }
    const speaker = sp[label]
    const named = !!speaker && (names(s.sentence, speaker) || (!!prev && prev.field === s.field && prev.text === label && names(prev.sentence, speaker)))
    const same = !!speaker && !!own && (speaker.toLowerCase().includes(own.toLowerCase()) || own.toLowerCase().includes(speaker.toLowerCase()))
    if (label in normTexts && speaker && own && !same && s.field !== 'deltaOld' && !named) {
      fail(r, 'claim-attribution', `${s.field} sentence cites ${label} (another speaker) without naming it: "${clip(s.sentence)}"`, { ...at, untrusted: speaker.slice(0, 80) })
    }
    const sup = s.sentence.match(SUPERLATIVE)
    if (sup && label in normTexts) {
      const word = sup[1].toLowerCase().replace(/[- ]/g, '[- ]')
      const inText = new RegExp(`\\b${word}\\b`, 'i').test(s.snippet) || new RegExp(`\\b${word}\\b`, 'i').test(normTexts[label])
      if (!inText || !(speaker && names(s.sentence, speaker))) fail(r, 'superlative-unsupported', `"${sup[1]}" needs the cited text's words and its speaker named: "${clip(s.sentence)}"`, { ...at, untrusted: sup[1] })
    }
    // A4: a universal word the snippet does not have widens the source's scope: the verifier looks
    const uni = s.sentence.match(UNIVERSAL)
    if (uni && label in normTexts && !new RegExp(`\\b${uni[1]}\\b`, 'i').test(s.snippet) && !s.flags.includes('scope-widened')) s.flags.push('scope-widened')
    // an identifier the cited text gives, that another text gives with other digits and never as written
    if (label in normTexts && !ctx.versions?.length) {
      for (const id of s.sentence.match(IDENT) ?? []) {
        const sk = skeleton(id)
        const disagree = Object.entries(normTexts).some(([k, txt]) => k !== label && !txt.includes(id.toLowerCase()) && (txt.match(IDENT) ?? []).some((o) => skeleton(o) === sk && o.toLowerCase() !== id.toLowerCase()))
        if (disagree && !s.flags.includes('sources-disagree')) s.flags.push('sources-disagree')
      }
    }
    prev = s
  }
}

/** F3: an attribution that opens a sentence ("According to @x,", "Artificial Analysis says"). */
const OPENING_ATTRIBUTION = /^(?:according to\s+([^,]{2,60}),|((?:@[\w]{1,15}|[A-Z][\w.&'-]*(?:\s+[A-Z][\w.&'-]*){0,3}?))\s+(?:says|said|reports|reported|notes|writes|wrote|lists|claims|estimates)\b)/i
export function checkAttributionRepeats(d: StoryDraft, r: JudgeResult) {
  const counts = new Map<string, { n: number; field: Field }>()
  const fields: [Field, string[]][] = [['whatChanged', sentences(d.whatChanged ?? '')], ['why', sentences(d.why ?? '')], ['details', (d.details ?? []).flatMap((x) => sentences(x))]]
  for (const [field, ss] of fields) for (const s of ss) {
    const m = s.trim().match(OPENING_ATTRIBUTION)
    if (!m) continue
    const who = (m[1] ?? m[2] ?? '').toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]/g, '')
    if (!who) continue
    const c = counts.get(who) ?? { n: 0, field }
    c.n++
    counts.set(who, c)
  }
  for (const [who, c] of counts) if (c.n > 2) fail(r, 'attribution-repeated', `${c.n} sentences open with the same attribution (${who}); name the speaker in the marked line and at most once more`, { field: c.field, untrusted: who })
}

/** F5: a field's first sentence leans on a thing named only elsewhere ("earlier than that"). */
const DANGLING = /\bthan (?:that|this|those|these)\b|\b(?:this|that) (?:same )?(?:change|update|move|deadline|plan)(?![-\w])(?!\s+(?:found|in|of|that|which|from|by|at|on|for)\b)|^(?:it|this|that|these|those|they|such)\b|^the (?:\w+ )?(?:feature|change|update|release|fix|reconnect|move|migration|weakness(?:es)?|findings?|issue|problem|flag|setting)(?![-\w])(?!\s+(?:found|in|of|that|which|from|by|at|on|for)\b)|\b(?:the|these) (?:\w+ )?(?:weaknesses|findings)(?![-\w])(?!\s+(?:found|in|of|that|which|from|by|at|on|for)\b)|\bcalls? (?:the|this) (?:feature|change|update)(?![-\w])(?!\s+(?:found|in|of|that|which|from|by|at|on|for)\b)/i
/** a noun phrase that names its own subject ("the weaknesses found by ...", "the migration of ...") does not lean */
/** C2: a noun phrase that points back at the marked line, in any sentence of what changed or the details. */
const POINTS_BACK = /^the (?:\w+ )?(?:feature|change|update|move|migration|weakness(?:es)?|findings?)(?![-\w])(?!\s+(?:found|in|of|that|which|from|by|at|on|for)\b)|\bcalls? (?:the|this) (?:feature|change|update)(?![-\w])(?!\s+(?:found|in|of|that|which|from|by|at|on|for)\b)/i
/** C3: a sentence about the story or the page rather than the change. */
const STORY_META = /^(?:the|this) (?:story|entry|article|piece|summary|changelog entry|post)(?![-\w])|\b(?:this|the) story (?:covers|is about|describes)\b|\bposted the (?:entry|changelog entry)\b/i
/** A comparison whose other side only the marked line gives: "will finish the migration earlier." */
const BARE_COMPARISON = /\b(?:earlier|later|sooner|faster|slower|cheaper|longer|shorter)\s*[.;]$/i
export function checkReferents(d: StoryDraft, r: JudgeResult) {
  const fields: [Field, string[]][] = [['whatChanged', sentences(d.whatChanged ?? '')], ['why', sentences(d.why ?? '')], ['details', (d.details ?? []).flatMap((x) => sentences(x))]]
  for (const [field, ss] of fields) {
    // the field's first sentence stands alone; a detail item's first sentence too
    const starts = field === 'details' ? (() => { let k = 0; return (d.details ?? []).map((x) => { const at = k + 1; k += sentences(x).length; return at }) })() : [1]
    ss.forEach((x, k) => {
      const n = k + 1
      const t = x.trim()
      const meta = t.match(STORY_META)
      if (meta) return fail(r, 'story-meta', `${field} sentence ${n} talks about the story, not the change ("${meta[0]}"): "${clip(t)}"`, { field, n, untrusted: meta[0] })
      const m = starts.includes(n) ? t.match(DANGLING) : field !== 'why' ? t.match(POINTS_BACK) : null
      if (m) return fail(r, 'dangling-referent', `${starts.includes(n) ? `the first sentence of ${field}${field === 'details' ? ' item' : ''}` : `${field} sentence ${n}`} leans on something not in it ("${m[0]}"): "${clip(t)}"`, { field, n, untrusted: m[0] })
      // a comparison whose other side only the marked line gives, anywhere in the field
      const c = t.match(BARE_COMPARISON) ?? t.match(/\bthan (?:that|this|those|these)\b/i)
      if (c) fail(r, 'dangling-referent', `${field} says "${clip(t)}" and leaves what it is compared with to the marked line`, { field, n, untrusted: c[0] })
    })
  }
}
