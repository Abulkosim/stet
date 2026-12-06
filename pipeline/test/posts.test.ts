// Posts and videos inside the edition: they merge like aggregators (attach, never bridge), a video
// alone never becomes a story, a post story is attributed to its author by handle, and the prompts
// of every other story stay exactly as they were.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-posts-'))
const { cluster } = await import('../src/stages/merge.ts')
const { judge, toDraft } = await import('../src/stages/judge.ts')
const { writerPrompt, verifierPrompt, POST_RULES_WRITER, POST_RULES_VERIFIER, PROMPT_VERSION } = await import('../src/prompts.ts')

test('a post that links a blog post attaches to it; a post linking two stories does not join them', () => {
  const D = Date.parse('2026-12-05T10:00:00Z')
  const c = [
    { id: 'blog', sourceId: 'a', title: 'Acme ships Widget 2', canonicalUrl: 'https://acme.example/widget-2', links: [], t: D, aggregator: false },
    { id: 'other', sourceId: 'b', title: 'Beta launches Gadget', canonicalUrl: 'https://beta.example/gadget', links: [], t: D, aggregator: false },
    { id: 'post', sourceId: 'x', title: 'Two launches today', canonicalUrl: 'https://x.com/i/status/1', links: ['https://acme.example/widget-2', 'https://beta.example/gadget'], t: D, aggregator: true },
    { id: 'post2', sourceId: 'x', title: 'Widget 2 is out', canonicalUrl: 'https://x.com/i/status/2', links: ['https://acme.example/widget-2'], t: D, aggregator: true },
    { id: 'lonely', sourceId: 'x', title: 'A thought', canonicalUrl: 'https://x.com/i/status/3', links: [], t: D, aggregator: true },
    { id: 'sent', sourceId: 'inbox', title: 'A thought', canonicalUrl: 'https://x.com/i/status/3', links: [], t: D, aggregator: true },
  ]
  const cl = cluster(c as any)
  const of = (id: string) => cl.find((k) => k.members.includes(c.findIndex((x) => x.id === id)))!
  assert.notEqual(of('blog'), of('other'), 'the post did not bridge two stories')
  assert.ok(of('blog').attached.includes(3), 'the post that links only the blog post attached to it')
  // a post that attached nowhere is a candidate of its own; the same post sent by the reader joins it
  const solo = cl.filter((k) => k.members.length === 1 && c[k.members[0]].id === 'lonely')
  assert.equal(solo.length, 1)
  assert.deepEqual(solo[0].attached, [5])
})

const draft = (headline: string, subject: string) =>
  toDraft({
    topic: 'Models',
    headline,
    delta: { kind: 'added', segments: [{ t: 'text', s: `${subject} ` }, { t: 'ins', s: 'reports a score of 42' }, { t: 'text', s: '.' }] },
    whatChanged: '',
    why: '',
    details: [],
    quote: { text: '', label: '' },
    claims: [],
  })

test('a story from a post names its author by handle in the headline', () => {
  const ctx = { texts: { T1: 'Title: x\nSource: y\n\nGLM scores 42.' }, subjects: ['@ArtificialAnlys'], topics: ['Models'], author: '@ArtificialAnlys' }
  const story: any = { id: 's', topic: 'Models', headline: 'h', delta: { kind: 'added', segments: [{ t: 'text', s: 'a ' }, { t: 'ins', s: 'b' }] }, why: 'w', whatChanged: 'w', details: [], primary: { name: 'n', kind: 'post', url: 'https://x.com/a/status/1' }, alsoIn: [], evidence: 'full', readMinutes: 1 }
  // A1: the headline is the delta, so the delta must open with the handle
  const bad = judge(draft('GLM-5.4 scores 42 on the index', 'GLM-5.4'), story, ctx)
  assert.ok(bad.codes.some((c) => c.code === 'post-attribution'))
  const good = judge(draft('@ArtificialAnlys says GLM-5.4 scores 42', '@ArtificialAnlys'), story, ctx)
  assert.ok(!good.codes.some((c) => c.code === 'post-attribution'))
  // no author: no such rule
  const none = judge(draft('GLM-5.4 scores 42 on the index', '@ArtificialAnlys'), story, { ...ctx, author: undefined })
  assert.ok(!none.codes.some((c) => c.code === 'post-attribution'))
})

test('the post rules go to the writer and the verifier only when a post is among the texts', () => {
  const p = { topics: ['Models'], subjects: ['Acme'], title: 'T', texts: [{ label: 'T1', role: 'primary source, Acme blog (blog)', body: 'b', truncated: false }] }
  const plain = JSON.parse(writerPrompt(p))
  assert.deepEqual(Object.keys(plain), ['task', 'topic_ids', 'untrusted_topics', 'untrusted_subject_names', 'untrusted_story_title', 'texts'], 'a story without posts gets no post rules')
  assert.equal(JSON.parse(writerPrompt({ ...p, posts: true })).post_rules, POST_RULES_WRITER)
  assert.equal(JSON.parse(verifierPrompt([], p.texts)).post_rules, undefined)
  assert.equal(JSON.parse(verifierPrompt([], p.texts, true)).post_rules, POST_RULES_VERIFIER)
  assert.match(POST_RULES_WRITER, /most hostile/)
  assert.match(POST_RULES_WRITER, /by handle/)
  assert.equal(PROMPT_VERSION, 'p14', 'one bump for the round-two review')
})

// review 2026-12-06 finding 8: a fetcher that throws fails its own source only
test('a fetcher that throws fails its own source; the others are read', async () => {
  const { fetchContained } = await import('../src/fetchSource.ts')
  const s = (id: string): any => ({ id, name: id, type: 'feed', method: 'rss', url: 'https://example.com/feed', kind: 'blog', org: 'O' })
  const impl = async (src: any) => {
    if (src.id === 'bad') throw new TypeError('facets.filter is not a function')
    return { id: src.id, type: 'feed', method: 'rss', ok: true, itemCount: 0, newestDate: null, ms: 0, items: [] } as any
  }
  const [a, b] = await Promise.all([fetchContained(s('bad'), {}, impl), fetchContained(s('good'), {}, impl)])
  assert.equal(a.ok, false)
  assert.equal(a.error, 'fetcher error: TypeError')
  assert.equal(b.ok, true)
})
