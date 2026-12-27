import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cluster, multiSource, type MergeItem } from '../src/stages/merge.ts'
import { compare } from '../scripts/slow-twin.ts'

const D = Date.parse('2026-12-05T10:00:00Z')
let n = 0
const item = (o: Partial<MergeItem> & { sourceId: string; title: string }): MergeItem => ({
  id: `i${n++}`,
  canonicalUrl: `https://${o.sourceId}.example/${n}`,
  links: [],
  t: D,
  aggregator: false,
  ...o,
})
const groups = (corpus: MergeItem[]) =>
  multiSource(corpus, cluster(corpus))
    .map((c) => c.members.map((i) => corpus[i].title).sort())
    .sort()

test('same canonical URL merges', () => {
  const c = [item({ sourceId: 'a', title: 'One', canonicalUrl: 'https://x.com/p' }), item({ sourceId: 'b', title: 'Two', canonicalUrl: 'https://x.com/p' })]
  assert.deepEqual(groups(c), [['One', 'Two']])
})

test('one item linking to the other merges', () => {
  const c = [item({ sourceId: 'a', title: 'Post', canonicalUrl: 'https://a.com/post' }), item({ sourceId: 'b', title: 'Notes', links: ['https://www.a.com/post/?utm_source=x'] })]
  assert.deepEqual(groups(c), [['Notes', 'Post']])
})

test('product plus version merges; version alone does not', () => {
  const c = [
    item({ sourceId: 'docs', title: 'claude-code 2.1.337', product: 'claude-code', version: '2.1.337' }),
    item({ sourceId: 'gh', title: 'v2.1.337', product: 'claude-code', version: '2.1.337' }),
    item({ sourceId: 'gh2', title: 'v2.1.337 of something else', product: 'other', version: '2.1.337' }),
  ]
  assert.deepEqual(groups(c), [['claude-code 2.1.337', 'v2.1.337']])
})

test('a rare shared outbound link merges, a common one does not', () => {
  const rare = 'https://docs.example.com/mid-conversation-instructions'
  const common = 'https://docs.example.com/models'
  const c = [
    item({ sourceId: 'blog', title: 'Introducing mid-conversation instructions', links: [rare, common] }),
    item({ sourceId: 'changelog', title: 'System input steps', links: [rare, common] }),
    item({ sourceId: 'c', title: 'Pricing for batch jobs', links: [common] }),
    item({ sourceId: 'd', title: 'A podcast about evals', links: [common] }),
  ]
  assert.deepEqual(groups(c), [['Introducing mid-conversation instructions', 'System input steps']])
})

test('a shared product name alone does not merge different Russian headlines', () => {
  const a = item({ sourceId: 'a', title: 'Codex меняет цены' })
  const b = item({ sourceId: 'b', title: 'Codex добавляет поддержку видео' })
  const c = item({ sourceId: 'c', title: 'Обзор новых моделей' })
  const d = item({ sourceId: 'd', title: 'Обзор новых моделей' })
  assert.deepEqual(groups([a, b, c, d]), [[c.title, d.title]])
})

test('near-identical titles merge within two days, not after', () => {
  const c = [
    item({ sourceId: 'openai', title: 'Joint statement on transition to post-quantum cryptography' }),
    item({ sourceId: 'anthropic', title: 'Joint statement on transition to post-quantum cryptography' }),
    item({ sourceId: 'later', title: 'Joint statement on transition to post-quantum cryptography', t: D + 3 * 86400e3 }),
  ]
  const g = groups(c)
  assert.equal(g.length, 1)
  assert.equal(g[0].length, 2)
})

// False-merge cases measured in spikes/feeds/REPORT.md.
test('false merge: a shared icon sprite does not join two posts', () => {
  const sprite = 'https://blog.google/static/blogv2/images/icons.svg?version=pr20261202-2024'
  const c = [item({ sourceId: 'deepmind', title: 'CellGemma: Predicting cell responses', links: [sprite] }), item({ sourceId: 'google', title: 'Introducing mid-conversation instructions in the Gemini API', links: [sprite] })]
  assert.deepEqual(groups(c), [])
})

test('false merge: an aggregator linking to two stories does not join them', () => {
  const c = [
    item({ sourceId: 'cloudflare', title: 'Post-quantum cryptography is still safe', canonicalUrl: 'https://cf.com/pq' }),
    item({ sourceId: 'interconnects', title: "Podcast #21: Amazon's Ergo Open Model", canonicalUrl: 'https://ic.com/ergo' }),
    item({ sourceId: 'ainews', title: '[AINews] NSA, Frontier Labs, and Hyperscalers', aggregator: true, links: ['https://cf.com/pq', 'https://ic.com/ergo'] }),
  ]
  const cl = cluster(c)
  assert.deepEqual(groups(c), [])
  const withAgg = cl.filter((x) => x.attached.length)
  assert.equal(withAgg.length, 2, 'the aggregator corroborates both stories')
})

test('false merge: a roundup post in a primary feed is treated like an aggregator', () => {
  // the caller marks roundups (ROUNDUP regex) as aggregators; a roundup linking two posts must not chain them
  const c = [
    item({ sourceId: 'google', title: 'The latest AI news we announced in November 2026', aggregator: true, links: ['https://a.com/1', 'https://b.com/2'] }),
    item({ sourceId: 'a', title: 'Story one', canonicalUrl: 'https://a.com/1' }),
    item({ sourceId: 'b', title: 'Story two', canonicalUrl: 'https://b.com/2' }),
  ]
  assert.deepEqual(groups(c), [])
})

test('false merge: the same model name in titles is a weak key only', () => {
  const c = [
    item({ sourceId: 'latent', title: 'How Gemini 4 Put Google DeepMind Back at the Frontier' }),
    item({ sourceId: 'gemini', title: 'Gemini 4 Argon deprecation: gemini-4-argon is deprecated.' }),
    item({ sourceId: 'vercel', title: 'GLM 5.4 now available on AI Gateway' }),
    item({ sourceId: 'mistral', title: 'GLM-5.4 is now available on Mistral Cloud, on day zero.' }),
  ]
  assert.deepEqual(groups(c), [])
})

test('false merge: the same title twice in one source never merges', () => {
  const c = [item({ sourceId: 'codex', title: 'Codex app' }), item({ sourceId: 'codex', title: 'Codex app' })]
  assert.equal(cluster(c).length, 2)
})

test('slow twin: the spike clusters are reproduced on its cached data', () => {
  const { corpus, expected } = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'spike-corpus.json'), 'utf8'))
  const r = compare(corpus, expected)
  assert.equal(expected.length, 19)
  assert.deepEqual(r.missing, [])
  assert.deepEqual(r.extra, [])
})

// ---------- finding 13: merge keys ----------
test('finding 13: two products whose releases are both titled v1.2.3 do not merge', () => {
  const c = [
    item({ sourceId: 'gh-a', title: 'v1.2.3', product: 'a', version: '1.2.3' }),
    item({ sourceId: 'gh-b', title: 'v1.2.3', product: 'b', version: '1.2.3' }),
  ]
  assert.deepEqual(groups(c), [])
})

test('finding 13: near-identical titles of two known different products do not merge', () => {
  const c = [
    item({ sourceId: 'gh-a', title: 'Release notes for the new streaming API', product: 'a' }),
    item({ sourceId: 'gh-b', title: 'Release notes for the new streaming API', product: 'b' }),
  ]
  assert.deepEqual(groups(c), [])
})

test('finding 13: entry fragments are kept; links to #one and #two are different links, #one reaches entry one', () => {
  const c = [
    item({ sourceId: 's1', title: 'First post about alpha', canonicalUrl: 'https://p1.example/a', links: ['https://changes.example/changes#one'] }),
    item({ sourceId: 's2', title: 'Second post on beta', canonicalUrl: 'https://p2.example/b', links: ['https://changes.example/changes#two'] }),
    item({ sourceId: 'cl', title: 'Entry one', canonicalUrl: 'https://changes.example/changes#one' }),
    item({ sourceId: 'cl', title: 'Entry two', canonicalUrl: 'https://changes.example/changes#three' }),
  ]
  assert.deepEqual(groups(c), [['Entry one', 'First post about alpha']])
})

test('finding 13: a link to the whole changelog page reaches no single entry', () => {
  const c = [
    item({ sourceId: 's1', title: 'Post linking the whole page', canonicalUrl: 'https://p1.example/a', links: ['https://changes.example/changes'] }),
    item({ sourceId: 'cl', title: 'Entry one', canonicalUrl: 'https://changes.example/changes#one' }),
  ]
  assert.deepEqual(groups(c), [])
})

// ---------- finding 14: attach-only items ----------
test('finding 14: an undated attach-only entry linking two current stories does not join them', () => {
  const c = [
    item({ sourceId: 's1', title: 'Story X about caching', canonicalUrl: 'https://x.example/x' }),
    item({ sourceId: 's2', title: 'Story Y about pricing', canonicalUrl: 'https://y.example/y' }),
    item({ sourceId: 'cl', title: 'tool 0.9.0', canonicalUrl: 'https://cl.example/CHANGELOG#090', links: ['https://x.example/x', 'https://y.example/y'], product: 'tool', version: '0.9.0', t: null, attachOnly: true }),
  ]
  const cl = cluster(c)
  assert.ok(!cl.some((k) => k.members.includes(0) && k.members.includes(1)))
  assert.ok(!cl.some((k) => k.members.includes(2)), 'it seeds nothing and joins nothing it has no product and version with')
})

test('finding 14: an undated entry joins the cluster with its product and version', () => {
  const c = [
    item({ sourceId: 'gh', title: 'v2.1.337', product: 'claude-code', version: '2.1.337' }),
    item({ sourceId: 'docs', title: 'Claude Code 2.1.337', product: 'claude-code', version: '2.1.337', canonicalUrl: 'https://docs.example/changelog#2-1-337' }),
    item({ sourceId: 'repo', title: 'claude-code 2.1.337', product: 'claude-code', version: '2.1.337', t: null, attachOnly: true, canonicalUrl: 'https://github.com/x/CHANGELOG.md#21337' }),
  ]
  const cl = cluster(c)
  assert.equal(cl.length, 1)
  assert.deepEqual(cl[0].members.sort(), [0, 1, 2])
})

test('row 14: an undated attach-only roundup that attaches nowhere is not a candidate of its own', () => {
  const c = [
    item({ sourceId: 's1', title: 'Story X about caching', canonicalUrl: 'https://x.example/x' }),
    item({ sourceId: 'agg', title: 'Weekly roundup', canonicalUrl: 'https://agg.example/w', t: null, attachOnly: true, aggregator: true }),
  ]
  const cl = cluster(c)
  assert.ok(!cl.some((k) => k.members.includes(1)))
})

test('review 3 #5: two aggregator feeds carrying the same post (one URL with a trailing slash) are one item, not two cuts', async () => {
  const { canonicalUrl } = await import('../src/util.ts')
  const a = canonicalUrl('https://latent.space/p/ainews-bots-drive-cognition/')
  assert.equal(a, canonicalUrl('https://latent.space/p/ainews-bots-drive-cognition'))
  const c = [
    item({ sourceId: 'latent-space', title: '[AINews] Bots drive Cognition to $78B', canonicalUrl: a, aggregator: true }),
    item({ sourceId: 'ainews-latent-space', title: 'Bots drive Cognition to $78B', canonicalUrl: a, aggregator: true }),
  ]
  const cl = cluster(c)
  assert.equal(cl.length, 1)
  assert.equal(cl[0].members.length + cl[0].attached.length, 2)
})

test('review 3 #5: canonical URLs: trailing slash, default port, uppercase host, index.html and doubled slashes', async () => {
  const { canonicalUrl } = await import('../src/util.ts')
  const want = 'https://x.example/a/b'
  for (const u of ['https://x.example/a/b/', 'https://x.example:443/a/b', 'http://x.example:80/a/b', 'https://X.EXAMPLE/a/b', 'https://x.example/a/b/index.html', 'https://x.example//a///b', 'https://www.x.example/a/b']) assert.equal(canonicalUrl(u), want, u)
})
