// The editorial rules E1 to E10 of round two (docs/reviews/2026-12-06-codex-pipeline-5.md, Job 2),
// enforced in code: through the real judge, the real verify stage with a scripted verifier, the
// real text builder and the published order.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-editorial-'))
const { makeCtx, saveStage } = await import('../src/run.ts')
const { openDb } = await import('../src/db.ts')
const { storeBody } = await import('../src/texts.ts')
const { verifyStage, substanceTier } = await import('../src/stages/verify.ts')
const { writeStory, storyInputs } = await import('../src/stages/write.ts')
const { judgeOne } = await import('../src/stages/judgeStage.ts')
const { judge } = await import('../src/stages/judge.ts')
const { FakeWriter } = await import('../src/writer/fake.ts')
const { speakerOf, creditOf, buildTexts } = await import('../src/story.ts')
const { CUT_REASONS } = await import('../src/prompts.ts')

const db = openDb()
const ins = db.prepare(`INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position, meta) VALUES (?, ?, ?, ?, ?, '2026-12-05T08:00:00Z', 'time', 'x', 'x', 'h', NULL, NULL, 1, '[]', NULL, NULL, 0, NULL, 0, ?)`)
const insText = db.prepare(`INSERT OR REPLACE INTO texts (item_id, url, ok, method, chars, file, digest, evidence, content_hash, links, fetched_at, page_byline, page_site) VALUES (?, ?, 1, 'readability', ?, ?, ?, 'full', 'h', '[]', '2026-12-05T09:00:00Z', ?, ?)`)

type C = { title: string; body: string; url?: string; source?: string; byline?: string; site?: string; firstParty?: number }
let n = 0
function candidate(c: C) {
  const i = ++n
  const id = `${c.source ?? 'openai-news'}:${i}`
  const url = c.url ?? `https://openai.com/index/e-${i}`
  ins.run(id, c.source ?? 'openai-news', c.title, url, url, null)
  const text = `Title: ${c.title}\nSource: OpenAI news\n\n${c.body}`
  const b = storeBody(text)
  insText.run(id, url, text.length, b.file, b.digest, c.byline ?? null, c.site ?? null)
  return { storyId: `s${i}`, primary: id, title: c.title, members: [id], attached: [], versions: [], keys: [], score: 10 - i, signals: { hnPoints: 0, hnComments: 0, firstPartySources: c.firstParty ?? 1, aggregators: 0 }, key: id, eligible: true, binding: { itemId: id, url, method: 'readability', digest: b.digest, file: b.file, evidence: 'full', chars: text.length } }
}
const body = (subject: string, extra: string[] = []) =>
  [
    ...extra,
    `${subject} keeps the last seven days of documents on the device for every user.`,
    `Teams can turn the feature on from the admin console starting on December 5.`,
    `Documents saved offline sync again when the device reconnects to the network.`,
    `The feature is available on Windows and macOS in the current version of the app.`,
    `Linux support for the feature is planned for a later release of the desktop app.`,
    `Each device holds at most two gigabytes of documents while it is offline.`,
  ].join(' ')

/** The fake writer, and a verifier whose answer per story the test chooses. */
type Answer = (msg: any) => Partial<Record<'why' | 'adds' | 'reads' | 'agrees' | 'consequence' | 'alone', 'yes' | 'no'>>
class Scripted extends FakeWriter {
  answer: Answer
  constructor(answer: Answer, name: string) {
    super(2)
    this.answer = answer
    this.name = name
  }
  async complete(system: string, prompt: string, schema: any, label = 'call'): Promise<object> {
    if (!schema.properties.verdicts) return super.complete(system, prompt, schema, label)
    const msg = JSON.parse(prompt)
    const a = this.answer(msg)
    this.calls.push({ label, ms: 0, ok: true, model: 'scripted', attempts: 1 })
    const yn = (v?: 'yes' | 'no') => ({ reason: 'scripted', verdict: v ?? 'yes' })
    return { verdicts: msg.sentences.map((s: any) => ({ i: s.i, reason: 'scripted', verdict: 'supported' })), why_explains_headline: yn(a.why), why_adds_to_headline: yn(a.adds), headline_reads_cleanly: yn(a.reads), headline_consistent_with_body: yn(a.agrees), why_is_consequence: yn(a.consequence), delta_stands_alone: yn(a.alone) }
  }
}
let runs = 0
async function run(cands: any[], picks: string[], answer: Answer = () => ({})) {
  const w = new Scripted(answer, `editorial-${++runs}`)
  const ctx = makeCtx({ now: new Date('2026-12-05T12:00:00Z'), dry: true, writer: w, verifier: w })
  saveStage(ctx, 'fulltext', { candidates: cands, fetched: cands.length, failed: 0 })
  ctx.reads = {}
  const cuts = Object.fromEntries(cands.filter((c) => !picks.includes(c.storyId)).map((c) => [c.storyId, 'below-cut']))
  saveStage(ctx, 'edit', { picks: picks.map((id) => ({ id, by: 'editor' })), cuts, duplicateOf: {}, model: 'm', cached: false, filled: 0 })
  const tally = { calls: 0, cachedCalls: 0 }
  const judged = []
  for (const id of picks) {
    const c = cands.find((x) => x.storyId === id)
    judged.push(judgeOne(ctx, c, await writeStory(ctx, c, tally)))
  }
  saveStage(ctx, 'judge', { stories: judged })
  ctx.reads = {}
  return { ctx, out: (await verifyStage(ctx)).out }
}

// ---------- E1 ----------
test('E1: two verified stories that cite one text are one story: the lower folds into the higher as "also in", and its slot is refilled', async () => {
  // the review's case: the author's benchmark, and a tool release whose story carries the same numbers
  const raschka = candidate({ title: 'Acme Widget runs offline at 55 tokens per second', body: body('Acme Widget'), url: 'https://example.org/raschka-widget' })
  // the release's story was bound to the same page (its numbers come from there)
  const release = candidate({ title: 'Acme Widget runtime 1.1 adds offline support', body: body('Acme Widget'), url: 'https://example.org/raschka-widget' })
  const spare = candidate({ title: 'Beta Notes adds a planner for long tasks', body: body('Beta Notes') })
  const { out } = await run([raschka, release, spare], [raschka.storyId, release.storyId])
  const r = out.stories.find((s) => s.storyId === release.storyId)!
  assert.equal(r.pass, false)
  assert.equal(r.cutCode, 'duplicate')
  assert.equal(r.duplicateOf, raschka.storyId)
  assert.deepEqual(out.folds, [{ storyId: release.storyId, into: raschka.storyId, why: 'cites a text the story above cites' }])
  assert.ok(out.order!.includes(spare.storyId), 'the slot is refilled')
  assert.equal(out.order!.length, 2)
})

// ---------- E2 / E7 ----------
test('E2/E7: the speaker of a text comes from stored fields; a guest byline on a configured host is not the host\'s word; credits use the byline, else the organisation, else the site name', () => {
  const src: any = { id: 'hf-blog', name: 'Hugging Face blog', org: 'Hugging Face', method: 'rss', kind: 'blog' }
  const row: any = { id: 'hf:1', url: 'https://huggingface.co/blog/MultiverseComputingCAI/ash', meta: null }
  const guest = speakerOf(row, src, { page_byline: 'Multiverse Computing', page_site: 'Hugging Face' })
  assert.equal(guest.speaker, 'Multiverse Computing')
  assert.equal(guest.ownWord, false, 'a guest post is not Hugging Face\'s own word')
  assert.equal(guest.org, 'Hugging Face')
  assert.equal(creditOf(guest), 'Multiverse Computing')
  const own = speakerOf({ ...row, url: 'https://huggingface.co/blog/x' }, src, { page_byline: null, page_site: null })
  assert.deepEqual([own.speaker, own.ownWord, creditOf(own)], ['Hugging Face', true, 'Hugging Face'])
  // a changelog with two named authors: the quote is theirs, not the feed's label
  const vercel: any = { id: 'vercel-changelog', name: 'Vercel changelog', org: 'Vercel', method: 'rss', kind: 'changelog' }
  const v = speakerOf({ id: 'v:1', url: 'https://vercel.com/changelog/x', meta: null } as any, vercel, { page_byline: 'Roman Olynyk and Zachary Chen', page_site: 'Vercel' })
  assert.equal(creditOf(v), 'Roman Olynyk and Zachary Chen')
  // a sent article: byline, else the site name, never the bare host when the page names its site
  const inbox: any = { id: 'inbox', name: 'Sent by you', org: 'you', method: 'inbox', kind: 'blog' }
  const sent = speakerOf({ id: 'inbox:1', url: 'https://www.example.org/a', meta: JSON.stringify({ kind: 'blog', sentByYou: true }) } as any, inbox, { page_byline: null, page_site: 'Example Weekly' })
  assert.deepEqual([sent.speaker, sent.host, creditOf(sent)], ['Example Weekly', 'example.org', 'Example Weekly'])
  // a page byline the extractor glued to the page's date and reading time (Substack): the name
  // alone, never "swyx .aiDec 4·25 min readShare" printed beside a quote (live edition, round two)
  const ls: any = { id: 'latent-space', name: 'Latent Space', org: 'Latent Space', method: 'rss', kind: 'blog', role: 'aggregator' }
  const glued = (b: string) => speakerOf({ id: 'ls:1', url: 'https://www.latent.space/p/x', meta: null } as any, ls, { page_byline: b, page_site: 'Latent.Space' })
  assert.equal(glued('swyx .aiDec 4·25 min readShare').byline, 'swyx')
  assert.equal(glued('Basil ChathaDec 4·75 minShare').byline, 'Basil Chatha')
  assert.equal(glued('Latent.SpaceDec 5·90 minShare').byline, 'Latent.Space')
  assert.ok(!/min|Share|·/.test(creditOf(glued('swyx .aiDec 4·25 min readShare'))))
  // a post: its author
  const post = speakerOf({ id: 'x:1', url: 'https://x.com/rasbt/status/1', meta: JSON.stringify({ kind: 'post', by: '@rasbt', name: 'Sebastian Raschka', evidence: 'full' }) } as any, { id: 'x-ainews', name: 'AI News', org: 'x', method: 'x-links', kind: 'post' } as any, null)
  assert.equal(post.speaker, 'Sebastian Raschka (@rasbt)')
})

test('E2: a sentence citing a text with another speaker must name it ("claim-attribution"); E2 superlatives; E6 identifiers the texts disagree on are flagged', () => {
  const texts = {
    T1: 'Title: llama.cpp b7300\nSource: ggml-org/llama.cpp releases\n\nThis release adds the Qwen4 chat template and parser for Qwen3.8-35B-A3B. Background shell tasks get an API.',
    T2: 'Title: Good morning Qwen4\nSource: Sebastian Raschka\n\nOn one DGX Spark with 4-bit weights, Qwen4 generated 55 tokens per second against 11.5 for the dense Qwen3.8-27B. The 12 GiB comparison used Qwen3.6-35B-A3B.',
    T3: 'Title: Qwen4 on M5\nSource: Hugging Face\n\nWith three draft tokens on one M5 configuration we saw a gain over two draft tokens.',
  }
  const speakers = { T1: 'ggml-org', T2: 'Sebastian Raschka', T3: 'Hugging Face' }
  const ctx: any = { texts, subjects: ['llama.cpp'], topics: ['t1'], speakers }
  const draft = (s: string, label: string): any => ({ topic: 't1', headline: 'llama.cpp adds the Qwen4 chat template', delta: { kind: 'added', segments: [{ t: 'text', s: 'llama.cpp ' }, { t: 'ins', s: 'adds the Qwen4 chat template' }, { t: 'text', s: '.' }] }, whatChanged: s, why: 'x. y.', details: [], claims: [{ field: 'whatChanged', sentence: s, snippet: texts[label as 'T1'].split('\n\n')[1].slice(0, 120), text: label }] })
  const story: any = { id: 's', topic: 't1', headline: 'h', delta: { kind: 'added', segments: [{ t: 'ins', s: 'x.' }] }, why: 'w', whatChanged: 'w', details: [], primary: { name: 'n', kind: 'release', url: 'https://x' }, alsoIn: [], evidence: 'full', readMinutes: 1 }
  const bare = judge(draft('On one DGX Spark with 4-bit weights, Qwen4 generated 55 tokens per second against 11.5 for the dense Qwen3.8-27B.', 'T2'), story, ctx)
  assert.ok(bare.codes.some((c) => c.code === 'claim-attribution'), JSON.stringify(bare.codes))
  const named = judge(draft('Sebastian Raschka measured 55 tokens per second for Qwen4 on one DGX Spark with 4-bit weights, against 11.5 for the dense Qwen3.8-27B.', 'T2'), story, ctx)
  assert.ok(!named.codes.some((c) => c.code === 'claim-attribution'), JSON.stringify(named.codes))
  // "works best" the text never says, even attributed
  const best = judge(draft('Hugging Face says Qwen4 works best with three draft tokens on M5.', 'T3'), story, ctx)
  assert.ok(best.codes.some((c) => c.code === 'superlative-unsupported'))
  // the release names Qwen3.8-35B-A3B; Raschka's write-up names Qwen3.6-35B-A3B: flagged for the verifier
  const id = judge(draft('llama.cpp adds a parser for Qwen3.8-35B-A3B.', 'T1'), story, ctx)
  assert.ok(id.sentences.find((s) => s.field === 'whatChanged')!.flags.includes('sources-disagree'))
})

test('E2: the writer and the verifier see each text\'s speaker; a guest post carries no "publisher"', () => {
  const c = candidate({ title: 'Ash: a compact robot model', body: body('Ash'), url: 'https://huggingface.co/blog/MultiverseComputingCAI/ash', source: 'huggingface-blog', byline: 'Multiverse Computing' })
  const ctx = makeCtx({ now: new Date('2026-12-05T12:00:00Z'), dry: true, writer: new FakeWriter(2) })
  const src = ctx.sourceById.get('huggingface-blog')
  if (!src) return // the config has no Hugging Face blog: covered by the speakerOf test above
  const t = buildTexts(c as any, ctx)[0]
  assert.equal(t.speaker, 'Multiverse Computing')
  assert.equal(t.publisher, undefined)
  const entry = JSON.parse(storyInputs(c as any, ctx).base).texts[0]
  assert.equal(entry.untrusted_speaker, 'Multiverse Computing')
  assert.equal(entry.published_on_site_of, src.org)
  assert.equal(entry.publisher, undefined)
})

test('E5: a quote that repeats a detail (or what changed) adds nothing and is dropped', async () => {
  const { storyQuote } = await import('../src/stages/judge.ts')
  // the live Vercel story: the quote was detail one again, glued to the sentence before it
  const body = 'Any AI Gateway credential works: a standard API key, an OIDC token, or a Vercel sign-in.Subscribe on the Token Pass page in your team’s AI Gateway dashboard, then select amazon/ergo-1.0 in your connected agent’s model picker.'
  const d: any = { headline: 'Vercel Token Pass adds Amazon Ergo 1.0 for agentic coding', delta: { kind: 'added', segments: [{ t: 'text', s: 'Vercel Token Pass ' }, { t: 'ins', s: 'adds Amazon Ergo 1.0 as a featured model' }, { t: 'text', s: '.' }] }, whatChanged: 'Ergo 1.0 is Amazon’s open-weight model for agentic coding.', why: 'For $30 per team per month, a team gets $150 in monthly credit.', details: ["Subscribe on the Token Pass page in the team's AI Gateway dashboard, then select `amazon/ergo-1.0` in the connected agent's model picker."], quote: { text: body, label: 'T1' } }
  const r = storyQuote(d, { T1: `Title: x\nSource: Vercel\n\n${body}` })
  assert.equal(r.quote, null)
  assert.match(r.dropped ?? '', /repeats/)
})

// ---------- E3 ----------
test('E3: the published order is decided on what survived, by substance; a refill never inherits the failed pick\'s place', async () => {
  assert.equal(substanceTier('Acme API tokens expire after eight hours from January 5. Scripts must refresh them.', 'changelog'), 0)
  assert.equal(substanceTier('Acme Widget adds offline mode.', 'blog'), 2)
  assert.equal(substanceTier('A study measures pacing limits.', 'blog'), 3)
  assert.equal(substanceTier('GLM scores 42', 'post'), 3)
  // A5: by consequence, never by kind: a maintainer's post that tokens expire tomorrow reads
  // first; a model listing that mentions its price is a listing (Codex's two cases)
  assert.equal(substanceTier('Heads up: production API tokens expire tomorrow. Rotate them before 09:00 UTC.', 'post'), 0)
  assert.equal(substanceTier('Vercel Token Pass adds Amazon Ergo 1.0 as a featured model. Ergo costs $1.20 per 1M input tokens.', 'blog'), 3)
  assert.equal(substanceTier('Gemini API caches evicted prefixes on SSD for up to 12 hours with no extra storage fee.', 'changelog'), 1)
  // the editor put the capability first; the deadline that forces work reads first
  const cap = candidate({ title: 'Acme Widget adds offline mode', body: body('Acme Widget') })
  const must = candidate({ title: 'Acme API tokens expire after eight hours', body: body('Acme API', ['Acme API tokens expire after eight hours from January 5, 2027, and scripts must refresh them.']) })
  const { out } = await run([cap, must], [cap.storyId, must.storyId])
  assert.deepEqual(out.order, [must.storyId, cap.storyId])
})

// ---------- E4 ----------
test('E4: a strong pick whose rewrites fail is tried once as a brief, through the same checks; a pick that is not strong is not', async () => {
  // the cryptography statement's shape: a dated commitment whose full form fails the writing check
  const crypto = candidate({ title: 'Anthropic and OpenAI move their post-quantum migration to 2027', body: body('Anthropic', ['Anthropic and OpenAI will finish their post-quantum migration in the first half of 2027.']), firstParty: 2 })
  const weak = candidate({ title: 'Beta Notes adds a planner', body: body('Beta Notes') })
  const others = [1, 2, 3].map((k) => candidate({ title: `Gamma ${k} adds a planner`, body: body(`Gamma ${k}`) }))
  // the verifier finds the full form's why off its headline every time; a one-sentence why passes
  const answer: Answer = (msg) => {
    const whys = msg.sentences.filter((s: any) => s.field === 'why').length
    const h = String(msg.texts?.[0]?.untrusted_content ?? '').match(/^Title: (.*)$/m)?.[1] ?? ''
    return { why: whys > 1 && (h.startsWith('Anthropic') || h.startsWith('Beta')) ? 'no' : 'yes' }
  }
  const { out } = await run([crypto, ...others, weak], [crypto.storyId, ...others.map((o) => o.storyId), weak.storyId], answer)
  const v = out.stories.find((s) => s.storyId === crypto.storyId)!
  assert.equal(v.brief?.result, 'pass')
  assert.equal(v.pass, true)
  assert.deepEqual(v.story!.details, [])
  const w = out.stories.find((s) => s.storyId === weak.storyId)!
  assert.equal(w.brief, undefined, 'the fifth pick with one first-party source is not strong')
  assert.equal(w.pass, false)
  assert.equal(w.cutCode, 'writing-check')
})

// ---------- E5 ----------
test('E5: a why that is setup steps is a writing failure ("why_is_consequence") for the headline-and-why loop', async () => {
  const c = candidate({ title: 'Delta Browser adds an agent mode', body: body('Delta Browser') })
  let k = 0
  const { out } = await run([c], [c.storyId], () => ({ consequence: k++ === 0 ? 'no' : 'yes' }))
  const v = out.stories[0]
  assert.equal(v.editorial?.[0].failures[0].code, 'why_is_consequence')
  assert.equal(v.pass, true)
})

// ---------- E8 ----------
test('E8: cut reasons claim only what is known; "could not check" is three different reasons', () => {
  assert.equal(CUT_REASONS['research-paper'], 'research paper')
  assert.equal(CUT_REASONS['provider-figure'], "a provider's own figure, no comparable baseline")
  assert.equal(CUT_REASONS['source-unavailable'], 'source text unavailable')
  assert.equal(CUT_REASONS.unverified, 'a sentence the source did not support')
  assert.equal(CUT_REASONS['too-small'], 'verified, but outranked by the stories above')
  assert.ok(!Object.values(CUT_REASONS).some((r) => /nothing to run yet|could not check/.test(r)))
  // A6: production failures are Stet's, said the same way, never a claim about the source
  for (const k of ['writer-failed', 'draft-invalid', 'check-failed', 'writing-check'] as const) assert.equal(CUT_REASONS[k], 'Stet could not finish its summary; tried again next run')
})

// ---------- E10 ----------
test('E10: one second look: a cut candidate that clearly outranks the lowest story on substance is written and takes its place', async () => {
  const research = candidate({ title: 'A study measures offline sync in Acme Widget', body: body('Acme Widget', ['A study measures how offline sync in Acme Widget behaves on slow networks.']) })
  const cap = candidate({ title: 'Acme Notes adds a planner', body: body('Acme Notes') })
  const deadline = candidate({ title: 'Acme API tokens expire after eight hours', body: body('Acme API', ['Acme API tokens expire after eight hours from January 5, 2027, and scripts must refresh them.']) })
  const { out } = await run([research, cap, deadline], [research.storyId, cap.storyId])
  assert.equal(out.secondLook?.lowest, research.storyId)
  assert.equal(out.secondLook?.tried, deadline.storyId)
  assert.equal(out.secondLook?.published, true)
  const r = out.stories.find((s) => s.storyId === research.storyId)!
  assert.equal(r.cutCode, 'too-small')
  assert.deepEqual(out.order, [deadline.storyId, cap.storyId])
})
