import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noiseRule, classifyNoise, noiseLabel } from '../src/stages/noise.ts'
import { parseGithubApi } from '../src/fetchers/github.ts'
import type { Source, Item } from '../src/types.ts'

const src = (o: Partial<Source> = {}): Source => ({ id: 'gh-x', name: 'x releases', type: 'github-releases', method: 'github-api', url: 'https://api.github.com/repos/o/x/releases', kind: 'release', org: 'O', repo: 'o/x', product: 'x', ...o })

test('drafts and prerelease flags are noise', () => {
  assert.equal(noiseRule({ draft: true, title: '', tag: 'v1.0.0' }, src()), 'draft')
  assert.equal(noiseRule({ prerelease: true, title: '', tag: 'v1.0.0' }, src()), 'prerelease-flag')
})

test('alpha, beta, rc, nightly, preview, canary tags are noise without the flag', () => {
  for (const tag of ['rust-v0.175.0-alpha.3', 'v2.0.0-beta.1', 'v1.2.0-rc1', 'v1.2.0-rc.2', 'v0.20.0-nightly.20261204', 'v0.21.0-preview.1', '1.0.0-canary.5', '0.9.0.dev3'])
    assert.equal(noiseRule({ title: tag, tag }, src()), 'prerelease-tag', tag)
  for (const tag of ['v1.2.0', 'rust-v0.174.0', '0.13.13', 'v2.1.337']) assert.equal(noiseRule({ title: tag, tag }, src()), null, tag)
})

test('per-package releases of a monorepo are noise; the main package is kept', () => {
  const s = src({ mainPackage: 'ai' })
  assert.equal(noiseRule({ title: '', tag: '@ai-sdk/zai@1.0.3', pkg: '@ai-sdk/zai' }, s), 'non-main-package')
  assert.equal(noiseRule({ title: '', tag: 'ai@7.1.1', pkg: 'ai' }, s), null)
})

test('build-number tags are counted, not listed', () => {
  assert.equal(noiseRule({ title: 'b7301', tag: 'b7301' }, src({ rollup: true })), 'rolled-up-build')
})

test('the GitHub parser applies the rule; drafts are kept as minimal metadata for the count (finding 16)', () => {
  const json = JSON.stringify([
    { id: 1, tag_name: 'v1.0.0', name: 'v1.0.0', html_url: 'https://github.com/o/x/releases/tag/v1.0.0', published_at: '2026-12-04T00:00:00Z', body: 'Fixes', prerelease: false, draft: false },
    { id: 2, tag_name: 'v1.1.0-alpha.1', name: '', html_url: 'https://github.com/o/x/releases/tag/v1.1.0-alpha.1', published_at: '2026-12-05T00:00:00Z', body: '', prerelease: true, draft: false },
    { id: 3, tag_name: 'v1.2.0', name: 'Secret', html_url: 'https://github.com/o/x/releases/tag/untagged-3', created_at: '2026-12-05T12:00:00Z', published_at: null, body: 'unpublished notes', prerelease: false, draft: true },
  ])
  const items = parseGithubApi(json, src())
  assert.deepEqual(items.map((i) => [i.version, i.noise]), [['1.2.0', 'draft'], ['1.1.0-alpha.1', 'prerelease-flag'], ['1.0.0', null]])
  const draft = items.find((i) => i.noise === 'draft')!
  assert.equal(draft.contentText, undefined, 'a draft\'s unpublished notes are discarded')
  assert.equal(draft.title, 'v1.2.0', 'only the tag, not the draft\'s name')
  assert.deepEqual(draft.links, [])
})

test('changelog versions with prerelease tags are noise too', () => {
  const it = { id: 'c:v7.2.0-beta.1', version: '7.2.0-beta.1', noise: null } as unknown as Item
  assert.equal(classifyNoise(it, src({ type: 'repo-changelog', method: 'md-changelog' })), 'prerelease-tag')
})

test('noise labels come from config or the rule', () => {
  assert.equal(noiseLabel(src({ noiseLabel: 'openai/codex alpha builds' }), ['prerelease-flag']), 'openai/codex alpha builds')
  assert.equal(noiseLabel(src(), ['prerelease-flag', 'prerelease-flag']), 'o/x prereleases')
})
