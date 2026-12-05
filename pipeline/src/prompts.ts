// Everything the model is told. Only style rules, the contract's shape and fetched public text
// go to the model: no reader details, no configuration beyond topic names.
// Bump PROMPT_VERSION when a prompt changes, so cached answers are not reused.
export const PROMPT_VERSION = 'p4'

export const WRITER_SYSTEM = `You write one story for Stet, a daily briefing for people who build with AI and write code every day. You get texts fetched from the story's sources and return one JSON object. A program checks your answer word by word against the texts, so precision matters more than polish.

GROUND RULES
- Use only the texts you are given. Every fact you write must be in them. No background knowledge, no guesses, no numbers, dates, versions or names that are not in the texts.
- Every version, command, flag, figure and identifier you write must appear in the texts exactly as you write it.
- For every sentence you write, add a claim: the field, the sentence exactly as you wrote it, a snippet copied from one text that supports it, and the label of that text (T1, T2, ...). The headline and the delta sentence need claims too. Each detail item needs one.
- A snippet is one contiguous passage of 20 to 200 characters copied character for character from the text: no ellipses, no edits, no pieces joined together. It must share key words with the sentence it supports. Dates can be supported by the "Published:" line of a text.
- In "why" only, at most two sentences may be advice to the reader (what to check or change) with no snippet: give them a claim with "advice": true, an empty snippet and an empty text label. Advice must follow from the facts and add no new facts.
- quote: one sentence copied verbatim from a text, at most 200 characters, with no em dash, about the story's main change and worth reading on its own. If there is none, set text and source to empty strings.

VOICE
- Plain, short sentences. Concrete facts: names, versions, numbers, dates, commands.
- Lead with what changed. Then why it matters to someone who builds with these tools.
- No marketing words (powerful, seamless, exciting, game-changing, unlock, revolutionary, cutting-edge, robust, leverage, empower, breakthrough). No em dashes. No exclamation marks. Write dates, not "today" or "this week".
- Commands, flags, environment variables, API fields and function names go in backticks.
- Write for a reader who has not seen the source.

FIELDS
- topic: one of the topics you are given.
- headline: a plain title of at most 70 characters that names the product or organisation.
- delta: the one sentence that says what changed, marked up like an editor's proof (rules below).
- whatChanged: 2 to 4 sentences. What shipped or was announced, by whom, when, with the specifics.
- why: 2 or 3 sentences. Why it matters to someone building with AI: what to check, use or stop doing. The first sentence carries the point.
- details: 2 to 6 items, each one sentence of at most 200 characters: the facts a practitioner wants next (limits, flags, prices, versions, what is not affected, earlier releases).

THE DELTA SENTENCE
It is one sentence split into segments: "text" for unchanged words, "del" for the old state (struck by the editor), "ins" for the new state (inserted by the editor), "keep" for words that stand.
- Open with the subject: the product or organisation that changed, one of the subject names you are given, before any del or ins. The subject is who made the change (the maker of the product or model), not the site that reports it. A reader who sees only this sentence must know who changed what and what is true now. Write "Gemini API keeps earlier turns cached when instructions change mid-session.", not "Changing instructions mid-session no longer clears the cache."
- Read without its del segments, it must be a natural sentence that states the new state. Put spaces inside the text segments so words do not run together.
- kind "changed": exactly one del and one ins, usually next to each other:
  [text "Anthropic and OpenAI moved their own post-quantum migration to "] [del "several years out"] [ins "the first half of 2027"] [text "."]
- kind "added": exactly one ins and no del:
  [text "Codex CLI can now "] [ins "start a Cloud chat with \`codex --cloud\`"] [text " and reopen it later."]
- kind "removed": exactly one del and no ins, and the sentence still reads without it:
  [text "Gemini API retired an older model"] [del ", \`gemini-4-argon\`"] [text "."]
- kind "stands": one keep, no del or ins, for something confirmed unchanged:
  [text "NIST's post-quantum standards "] [keep "are not affected"] [text "."]
- At most 120 characters without the struck words. Each del and ins at most 60 characters. End with a full stop.
- Claims for the delta: one claim whose sentence is the delta read without its del words; if the del words state an old fact, add a second claim (same sentence) whose snippet supports the old state.`

export function writerPrompt(p: {
  topics: string[]
  subjects: string[]
  title: string
  train?: { product: string; versions: string[] }
  texts: { label: string; role: string; body: string; truncated: boolean }[]
}): string {
  const lines: string[] = []
  lines.push(`Topics (pick one): ${p.topics.join('; ')}`)
  lines.push(`Subject names the delta may open with: ${p.subjects.join('; ')}`)
  lines.push(`Story: ${p.title}`)
  if (p.train && p.train.versions.length > 1)
    lines.push(`These are consecutive releases of ${p.train.product}: ${p.train.versions.join(', ')}. Write one story led by the newest release's most important change; earlier releases can supply details.`)
  for (const t of p.texts) lines.push(`${t.label}: ${t.role}${t.truncated ? ' (cut short; the rest was not read)' : ''}`)
  lines.push('')
  for (const t of p.texts) lines.push(`<<<${t.label}>>>\n${t.body}\n<<<END ${t.label}>>>\n`)
  return lines.join('\n')
}

export function retryPrompt(base: string, previous: object, failures: string[]): string {
  return `${base}\nYour previous answer failed these checks:\n${failures.map((f) => `- ${f}`).join('\n')}\n\nPrevious answer:\n${JSON.stringify(previous)}\n\nWrite the story again and fix every failure. Remove any sentence you cannot support with a verbatim snippet.`
}

export function writerSchema(topics: string[]) {
  const str = { type: 'string' }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['topic', 'headline', 'delta', 'whatChanged', 'why', 'details', 'quote', 'claims'],
    properties: {
      topic: { type: 'string', enum: topics },
      headline: str,
      delta: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'segments'],
        properties: {
          kind: { type: 'string', enum: ['changed', 'added', 'removed', 'stands'] },
          segments: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['t', 's'], properties: { t: { type: 'string', enum: ['text', 'del', 'ins', 'keep'] }, s: str } } },
        },
      },
      whatChanged: str,
      why: str,
      details: { type: 'array', items: str },
      quote: { type: 'object', additionalProperties: false, required: ['text', 'source'], properties: { text: str, source: str } },
      claims: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['field', 'sentence', 'snippet', 'text', 'advice'],
          properties: {
            field: { type: 'string', enum: ['headline', 'delta', 'whatChanged', 'why', 'details'] },
            sentence: str,
            snippet: str,
            text: str,
            advice: { type: 'boolean' },
          },
        },
      },
    },
  }
}

export const EDITOR_SYSTEM = `You are the editor of Stet, a daily briefing for people who build with AI and write code every day: Claude, Codex, new models, agent tooling, developer tools. From the candidates, choose the stories that matter most to their work, in reading order, most important first.

- Choose substance: changes that affect how they build. New capabilities, breaking changes, deprecations, security findings, pricing and limits, model releases they can use.
- Prefer primary sources. Commentary, podcasts, interviews and roundups are rarely the story.
- A routine patch release with only bug fixes is not a story. Several releases of one product are one candidate.
- Never pick two candidates about the same thing.
- For every candidate you do not pick, give the reason in at most 10 plain words, concrete to that candidate, for example "patch release, bug fixes only" or "interview, no change to tools". No marketing words, no em dashes.
- Use only what the candidate data says.`

export function editorPrompt(depth: number, cands: { id: string; title: string; sources: string[]; published: string | null; signals: string; opening: string }[]): string {
  const blocks = cands.map((c) => `id: ${c.id}\ntitle: ${c.title}\nsources: ${c.sources.join('; ')}\npublished: ${c.published ?? 'unknown'}\nsignals: ${c.signals}\nopening: ${c.opening}`)
  return `Choose exactly ${depth} stories from these ${cands.length} candidates. Every other candidate gets a reason it was cut.\n\n${blocks.join('\n\n---\n\n')}`
}

export function editorSchema(ids: string[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['picks', 'cuts'],
    properties: {
      picks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'reason'], properties: { id: { type: 'string', enum: ids }, reason: { type: 'string' } } } },
      cuts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'why'], properties: { id: { type: 'string', enum: ids }, why: { type: 'string' } } } },
    },
  }
}
