// The verify stage's two rules and the refill, with the fake writer: a writing failure in the
// headline or why gets up to three rewrites of those two fields; a failure of fact gets one full
// rewrite, then the story is cut as "could not verify"; a cut pick is replaced by the next-ranked
// candidate the editor did not pick.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-verify-loop-'))
const { makeCtx, saveStage } = await import('../src/run.ts')
const { openDb } = await import('../src/db.ts')
const { storeBody } = await import('../src/texts.ts')
const { verifyStage } = await import('../src/stages/verify.ts')
const { writeStory } = await import('../src/stages/write.ts')
const { judgeOne } = await import('../src/stages/judgeStage.ts')
const { FakeWriter } = await import('../src/writer/fake.ts')

const db = openDb()
const ins = db.prepare(`INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position) VALUES (?, 'openai-news', ?, ?, ?, '2026-12-05T08:00:00Z', 'time', 'x', 'x', 'h', NULL, NULL, 1, '[]', NULL, NULL, 0, NULL, 0)`)
const body = (n: string) =>
  [
    `Acme Widget ${n} adds an offline mode for every user of the desktop app.`,
    `The offline mode keeps the last seven days of documents on the device.`,
    `Teams can turn the offline mode on from the admin console starting today.`,
    `Documents saved offline sync again when the device reconnects to the network.`,
    `The offline mode is available on Windows and macOS in version ${n}.`,
    `Linux support for the offline mode is planned for a later release of the app.`,
  ].join(' ')

function candidate(i: number) {
  const id = `openai-news:${i}`
  const url = `https://openai.com/index/widget-${i}`
  ins.run(id, `Acme Widget ${i} adds offline mode`, url, url)
  const b = storeBody(`Title: Acme Widget ${i} adds offline mode\nSource: OpenAI news\n\n${body(String(i))}`)
  return { storyId: `s${i}`, primary: id, title: `Acme Widget ${i} adds offline mode`, members: [id], attached: [], versions: [], keys: [], score: 10 - i, signals: { hnPoints: 0, hnComments: 0, firstPartySources: 1, aggregators: 0 }, key: id, eligible: true, binding: { itemId: id, url, method: 'readability', digest: b.digest, file: b.file, evidence: 'full', chars: 400 } }
}

/** The fake writer, with a verifier whose answer per story the test chooses. */
type Answer = (headline: string, msg: any) => { why?: 'yes' | 'no'; adds?: 'yes' | 'no'; reads?: 'yes' | 'no'; agrees?: 'yes' | 'no'; consequence?: 'yes' | 'no'; contradict?: boolean }
class Scripted extends FakeWriter {
  answer: Answer
  seen = new Map<string, number>()
  constructor(answer: Answer, name: string) {
    super(2)
    this.answer = answer
    this.name = name // its own model cache: no answer of another test is reused
  }
  async complete(system: string, prompt: string, schema: any, label = 'call'): Promise<object> {
    if (!schema.properties.verdicts) return super.complete(system, prompt, schema, label)
    const msg = JSON.parse(prompt)
    // the story by its source's title; "(rewritten)" once the loop has rewritten it (A1: there is
    // no separate headline entry any more, so the round tells it)
    const title = String(msg.texts?.[0]?.untrusted_content ?? '').match(/^Title: (.*)$/m)?.[1] ?? ''
    const n = (this.seen.get(title) ?? 0) + 1
    this.seen.set(title, n)
    const headline = n > 1 ? `${title} (rewritten)` : title
    const a = this.answer(headline, msg)
    this.calls.push({ label, ms: 0, ok: true, model: 'scripted', attempts: 1 })
    return {
      verdicts: msg.sentences.map((s: any) => ({ i: s.i, reason: 'scripted', verdict: a.contradict && (s.field === 'details' || s.field === 'whatChanged') ? 'contradicted' : 'supported' })),
      why_explains_headline: { reason: 'scripted', verdict: a.why ?? 'yes' },
      why_adds_to_headline: { reason: 'scripted', verdict: a.adds ?? 'yes' },
      headline_reads_cleanly: { reason: 'scripted', verdict: a.reads ?? 'yes' },
      headline_consistent_with_body: { reason: 'scripted', verdict: a.agrees ?? 'yes' },
      why_is_consequence: { reason: 'scripted', verdict: a.consequence ?? 'yes' },
      delta_stands_alone: { reason: 'scripted', verdict: (a as any).alone ?? 'yes' },
    }
  }
}

/** A run with four candidates in rank order, the editor picking the first two. */
let runs = 0
async function runWith(answer: Answer, rewriteHeadline?: (n: number, old: string) => string, seen?: (schema: any) => void) {
  const w = new Scripted(answer, `scripted-${++runs}`)
  let k = 0
  if (rewriteHeadline) {
    const orig = w.complete.bind(w)
    w.complete = async (system: string, prompt: string, schema: any, label?: string) => {
      const out: any = await orig(system, prompt, schema, label)
      if (!schema.properties.topic && schema.properties.why) {
        seen?.(schema)
        void rewriteHeadline(++k, '')
      }
      return out
    }
  }
  const ctx = makeCtx({ now: new Date('2026-12-05T12:00:00Z'), dry: true, writer: w, verifier: w })
  const cands = [1, 2, 3, 4].map(candidate)
  saveStage(ctx, 'fulltext', { candidates: cands, fetched: 4, failed: 0 })
  ctx.reads = {}
  saveStage(ctx, 'edit', { picks: [{ id: 's1', by: 'editor' }, { id: 's2', by: 'editor' }], cuts: { s3: 'below-cut', s4: 'below-cut' }, duplicateOf: {}, model: 'm', cached: false, filled: 0 })
  const tally = { calls: 0, cachedCalls: 0 }
  const judged = []
  for (const c of cands.slice(0, 2)) judged.push(judgeOne(ctx, c as any, await writeStory(ctx, c as any, tally)))
  saveStage(ctx, 'judge', { stories: judged })
  ctx.reads = {}
  return { ctx, w, out: (await verifyStage(ctx)).out }
}

test('a "no" for why is a writing failure: the headline and why are rewritten, the body kept, and the story passes', async () => {
  const { out } = await runWith((h) => ({ why: h.startsWith('Acme Widget 1') && !h.includes('(rewritten)') ? 'no' : 'yes' }), (_n, old) => `${old} (rewritten)`)
  const s1 = out.stories.find((s) => s.storyId === 's1')!
  assert.equal(s1.pass, true)
  assert.equal(s1.editorial!.length, 1)
  assert.equal(s1.editorial![0].failures[0].code, 'why-off-headline')
  // A1: the headline is the delta as it reads now
  assert.equal(s1.story!.headline, 'OpenAI published an update')
  assert.equal(s1.rewrite, null, 'no full rewrite for a writing failure')
  assert.deepEqual(out.refills, [])
})

test('a story that still fails the writing check after three rewrites is cut with its own reason, and the next candidate takes its place', async () => {
  const { out } = await runWith((h) => ({ why: h.startsWith('Acme Widget 1') ? 'no' : 'yes' }), (n, old) => `${old} ${['on Windows and macOS', 'on Windows', 'on macOS'][n - 1]}`)
  const s1 = out.stories.find((s) => s.storyId === 's1')!
  assert.equal(s1.pass, false)
  assert.equal(s1.editorial!.length, 3, 'at most three rewrites of the headline and why')
  assert.deepEqual(s1.editorial!.map((e) => e.result), ['writing', 'writing', 'writing'])
  assert.equal(s1.cutCode, 'writing-check')
  assert.equal(s1.reason, 'failed the writing check')
  // the refill: s3 is the next-ranked candidate the editor did not pick
  assert.deepEqual(out.refills, [{ storyId: 's3', replaces: 's1', published: true }])
  assert.equal(out.stories.find((s) => s.storyId === 's3')!.refill!.replaces, 's1')
  assert.ok(!out.stories.some((s) => s.storyId === 's4'), 'the edition is full: no further candidate is written')
})

test('a failure of fact gets one full rewrite, then "could not verify", and a refill', async () => {
  const { out } = await runWith((h) => ({ contradict: h.startsWith('Acme Widget 2') }))
  const s2 = out.stories.find((s) => s.storyId === 's2')!
  assert.equal(s2.pass, false)
  assert.ok(s2.rewrite, 'one full rewrite after the verifier')
  assert.equal(s2.editorial, undefined, 'no writing loop for a failure of fact')
  assert.equal(s2.cutCode, 'unverified')
  // a strong pick (the editor's second) is tried once as a brief (E4); it fails the same check
  assert.equal(s2.brief?.result, 'fact')
  assert.equal(out.refills![0].replaces, 's2')
  assert.equal(out.refills![0].published, true)
})

test('refill keeps going down the ranked list until a candidate passes or none is left', async () => {
  const { out } = await runWith((h) => ({ contradict: /Widget [23]/.test(h) }))
  assert.deepEqual(out.refills!.map((r) => [r.storyId, r.replaces, r.published]), [['s3', 's2', false], ['s4', 's2', true]])
})

test('a why that adds nothing to the headline is a writing failure for the same loop', async () => {
  const { out } = await runWith((h) => ({ adds: h.startsWith('Acme Widget 1') && !h.includes('(rewritten)') ? 'no' : 'yes' }), (_n, old) => `${old} (rewritten)`)
  const s1 = out.stories.find((s) => s.storyId === 's1')!
  assert.equal(s1.pass, true)
  assert.equal(s1.editorial![0].failures[0].code, 'why-restates-headline')
})

test('a mark rule broken in the delta goes to the same loop, which may rewrite the delta too', async () => {
  const w = new Scripted(() => ({}), 'scripted-delta')
  const orig = w.complete.bind(w)
  // the writer's story drafts (both tries) start the insert with "now"; the loop's rewrite does not
  w.complete = async (system: string, prompt: string, schema: any, label?: string) => {
    const out: any = await orig(system, prompt, schema, label)
    if (schema.properties.topic && JSON.parse(prompt).texts?.[0]?.untrusted_content?.includes('Acme Widget 1 ')) {
      out.delta.segments[1].s = 'now published an update'
      const dc = out.claims.find((c: any) => c.field === 'delta')
      dc.sentence = dc.sentence.replace('published', 'now published')
    }
    return out
  }
  const ctx = makeCtx({ now: new Date('2026-12-05T12:00:00Z'), dry: true, writer: w, verifier: w })
  const cands = [1, 2].map(candidate)
  saveStage(ctx, 'fulltext', { candidates: cands, fetched: 2, failed: 0 })
  ctx.reads = {}
  saveStage(ctx, 'edit', { picks: [{ id: 's1', by: 'editor' }, { id: 's2', by: 'editor' }], cuts: {}, duplicateOf: {}, model: 'm', cached: false, filled: 0 })
  const tally = { calls: 0, cachedCalls: 0 }
  const judged = []
  for (const c of cands) judged.push(judgeOne(ctx, c as any, await writeStory(ctx, c as any, tally)))
  assert.equal(judged[0].codePass, false)
  saveStage(ctx, 'judge', { stories: judged })
  ctx.reads = {}
  const out = (await verifyStage(ctx)).out
  const s1 = out.stories.find((s) => s.storyId === 's1')!
  assert.equal(s1.editorial![0].failures[0].code, 'ins-now')
  assert.equal(s1.pass, true)
  assert.ok(!s1.story!.delta.segments.some((g) => g.s.startsWith('now')))
})

test('a headline or delta that does not read cleanly goes to the same loop, which rewrites the delta too', async () => {
  const asked: boolean[] = []
  const { out } = await runWith(
    (h) => ({ reads: h.startsWith('Acme Widget 1') && !h.includes('(rewritten)') ? 'no' : 'yes' }),
    (_n, old) => `${old} (rewritten)`,
    (schema) => asked.push(!!schema.properties.delta),
  )
  const s1 = out.stories.find((s) => s.storyId === 's1')!
  assert.deepEqual(s1.editorial![0].failures.map((f) => [f.code, f.field]), [['headline-unclear', 'delta']])
  assert.deepEqual(asked, [true], 'the rewrite was asked for the delta as well')
  assert.equal(s1.pass, true)
})

test('review 3 #4: a headline that disagrees with the body (scope, date, tense, exception) goes to the same loop', async () => {
  const { out } = await runWith((h) => ({ agrees: h.startsWith('Acme Widget 1') && !h.includes('(rewritten)') ? 'no' : 'yes' }), (_n, old) => `${old} (rewritten)`)
  const s1 = out.stories.find((s) => s.storyId === 's1')!
  assert.deepEqual(s1.editorial![0].failures.map((f) => [f.code, f.field]), [['headline-inconsistent', 'delta']])
  assert.equal(s1.pass, true)
})
