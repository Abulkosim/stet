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
