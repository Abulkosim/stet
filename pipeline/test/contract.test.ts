import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { validateEdition, deltaText, type Edition } from '../../shared/edition.ts'
import { validateManifest, MANIFEST_SCHEMA } from '../../shared/manifest.ts'

const story = (id: string, topic = 'Models') => ({
  id,
  topic,
  headline: 'Codex CLI 0.174.0 starts Cloud chats',
  delta: { kind: 'added', segments: [{ t: 'text', s: 'Codex CLI can now ' }, { t: 'ins', s: 'start a Cloud chat' }, { t: 'text', s: '.' }] },
  why: 'Why.',
  whatChanged: 'What.',
  details: [],
  primary: { name: 'openai/codex releases', kind: 'release', url: 'https://github.com/openai/codex/releases/tag/rust-v0.174.0' },
  alsoIn: [],
  evidence: 'full',
  readMinutes: 1,
})
const edition = (): any => ({
  schemaVersion: 1,
  number: 1,
  date: '2026-12-06',
  generatedAt: '2026-12-05T23:00:00.000Z',
  window: { from: '2026-12-03T23:00:00.000Z', to: '2026-12-05T23:00:00.000Z' },
  counts: { sourcesRead: 50, itemsSeen: 200, routine: 30, kept: 1, cut: 31, merged: 168 },
  stories: [story('a')],
  trims: [{ id: 't1', title: 'T', source: 'S', kind: 'blog', url: 'https://x.com/t', why: 'not today' }],
  noise: [{ label: 'x alphas', count: 30 }],
})

test('a well-formed edition is valid', () => {
  assert.deepEqual(validateEdition(edition()), [])
})

test('counts must agree with the lists', () => {
  const e = edition()
  e.counts.kept = 2
  e.counts.cut = 5
  const p = validateEdition(e)
  assert.ok(p.includes('counts.kept: must equal stories.length'))
  assert.ok(p.includes('counts.cut: must equal trims.length + routine'))
})

test('delta kinds are enforced', () => {
  const e = edition()
  e.stories[0].delta = { kind: 'changed', segments: [{ t: 'text', s: 'x' }, { t: 'ins', s: 'y' }] }
  assert.ok(validateEdition(e).some((p) => p.includes('changed needs del and ins')))
  e.stories[0].delta = { kind: 'added', segments: [{ t: 'ins', s: 'a' }, { t: 'ins', s: 'b' }] }
  assert.ok(validateEdition(e).some((p) => p.includes('one inserted phrase per story')))
})

test('ids are unique across stories and trims, topics at most five', () => {
  const e = edition()
  e.trims[0].id = 'a'
  assert.ok(validateEdition(e).some((p) => p.startsWith('trims[0].id: duplicate')))
  const f = edition()
  f.stories = ['A', 'B', 'C', 'D', 'E', 'F'].map((t, i) => story(`s${i}`, t))
  f.counts.kept = 6
  f.counts.merged = 163
  assert.ok(validateEdition(f).includes('stories: more than five topics'))
})

test('deltaText reads the sentence without the strike', () => {
  assert.equal(deltaText({ kind: 'changed', segments: [{ t: 'text', s: 'Labs moved it from ' }, { t: 'del', s: 'years out' }, { t: 'text', s: ' ' }, { t: 'ins', s: '2027' }, { t: 'text', s: '.' }] }), 'Labs moved it from 2027.')
})

test('every item seen is kept, cut or merged', () => {
  const e = edition()
  e.counts.merged = 100
  assert.ok(validateEdition(e).some((p) => p.startsWith('counts.itemsSeen')))
})

test('the published edition, when there is one, is valid and is what the manifest names', (t) => {
  const dir = join(import.meta.dirname, '..', '..', 'data', 'editions')
  const f = join(dir, 'manifest.json')
  if (!existsSync(f)) return t.skip('no data/editions/manifest.json yet')
  const m = JSON.parse(readFileSync(f, 'utf8'))
  if (m.schema !== MANIFEST_SCHEMA) return t.skip('manifest not migrated yet (the next run migrates it)')
  assert.deepEqual(validateManifest(m), [])
  const b = readFileSync(join(dir, m.edition.file))
  assert.equal(createHash('sha256').update(b).digest('hex'), m.edition.sha256)
  const e: Edition = JSON.parse(b.toString('utf8'))
  assert.deepEqual(validateEdition(e), [])
  assert.equal(e.number, m.number)
})
