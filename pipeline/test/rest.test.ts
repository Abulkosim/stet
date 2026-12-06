// The deeper layer (Edition.rest), built by code from the window: threads, videos, changelogs, repos.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-rest-'))
const { buildRest } = await import('../src/rest.ts')
const { validateEdition } = await import('../../shared/edition.ts')

let n = 0
const row = (o: any) => ({
  id: `i${n++}`,
  title: 'A title',
  url: `https://example.com/${n}`,
  canonical_url: `https://example.com/${n}`,
  published: '2026-12-05T10:00:00.000Z',
  date_precision: 'time',
  first_seen: '2026-12-05T10:00:00.000Z',
  last_seen: '2026-12-05T10:00:00.000Z',
  content_hash: null,
  summary_text: null,
  content_text: null,
  inline_is_primary: 0,
  links: '[]',
  product: null,
  version: null,
  prerelease: 0,
  noise: null,
  position: 0,
  meta: null,
  ...o,
})
const S = (o: any) => ({ name: o.id, type: 'feed', method: 'rss', url: 'https://example.com/feed', kind: 'blog', org: 'Org', ...o })
const sources = new Map<string, any>([
  ['x', S({ id: 'x', type: 'x-links', method: 'x-links', kind: 'post', org: 'X' })],
  ['inbox', S({ id: 'inbox', type: 'inbox', method: 'inbox' })],
  ['yt', S({ id: 'yt', type: 'youtube', method: 'youtube', kind: 'video', name: 'Chan on YouTube' })],
  ['gh-cc', S({ id: 'gh-cc', type: 'github-releases', method: 'github-api', kind: 'release', org: 'Anthropic', productName: 'Claude Code', product: 'claude-code', repo: 'anthropics/claude-code' })],
  ['md-cc', S({ id: 'md-cc', type: 'repo-changelog', method: 'md-changelog', kind: 'changelog', org: 'Anthropic', productName: 'Claude Code', product: 'claude-code' })],
  ['blog', S({ id: 'blog', name: 'A blog' })],
  ['notes', S({ id: 'notes', type: 'page', method: 'md-dated', kind: 'changelog', org: 'Anthropic', name: 'Claude Platform release notes' })],
])
const post = (o: any = {}) => row({ source_id: 'x', title: 'Opening words of a post', url: `https://x.com/dev/status/${100000 + n}`, canonical_url: `https://x.com/i/status/${100000 + n}`, inline_is_primary: 1, meta: JSON.stringify({ kind: 'post', by: '@dev', name: 'Dev Person', evidence: 'full' }), ...o })

test('threads: posts in the window, those in a story first, then newest; one row per post; "sent by you" kept', () => {
  const a = post({ published: '2026-12-05T09:00:00.000Z' })
  const b = post({ published: '2026-12-05T12:00:00.000Z' })
  const c = post({ published: '2026-12-05T08:00:00.000Z', meta: JSON.stringify({ kind: 'thread', by: '@lab', name: 'Lab', evidence: 'full' }) })
  // the same post sent by the reader too
  const dup = row({ ...b, id: 'inbox:1', source_id: 'inbox', meta: JSON.stringify({ kind: 'post', by: '@dev', name: 'Dev Person', evidence: 'full', sentByYou: true }) })
  const rest = buildRest([a, b, c, dup], sources, new Map([[c.id, 'story-1']]))
  const t = rest.find((s) => s.kind === 'threads')!
  assert.deepEqual(t.items.map((i) => i.url), [c.url, b.url, a.url])
  assert.equal(t.items[0].storyId, 'story-1')
  assert.equal(t.items[0].kind, 'thread')
  assert.equal(t.items[0].by, '@lab')
  assert.equal(t.items[0].source, 'Lab')
  assert.match(t.items[1].note ?? '', /sent by you/)
  assert.equal(t.more, 0)
})

test('videos: newest first, "Not transcribed"; at most 40 listed, the rest counted in more', () => {
  const vids = Array.from({ length: 45 }, (_, i) => row({ source_id: 'yt', title: `Video ${i}`, published: new Date(Date.parse('2026-12-05T00:00:00Z') + i * 60000).toISOString(), url: `https://www.youtube.com/watch?v=vid${String(i).padStart(5, '0')}`, meta: JSON.stringify({ kind: 'video', name: 'Chan', evidence: 'listing', note: 'Not transcribed' }) }))
  const v = buildRest(vids, sources, new Map()).find((s) => s.kind === 'videos')!
  assert.equal(v.items.length, 40)
  assert.equal(v.more, 5)
  assert.equal(v.items[0].title, 'Video 44')
  assert.equal(v.items[0].note, 'Not transcribed')
  assert.equal(v.items[0].source, 'Chan')
})

test('changelogs: one row per product, its latest version, a count with routine releases; dated notes too', () => {
  const rows = [
    row({ source_id: 'gh-cc', title: 'v2.1.40', product: 'claude-code', version: '2.1.40', published: '2026-12-05T10:00:00.000Z', url: 'https://github.com/anthropics/claude-code/releases/tag/v2.1.40' }),
    row({ source_id: 'gh-cc', title: 'v2.1.41-beta.1', product: 'claude-code', version: '2.1.41-beta.1', noise: 'prerelease-tag', published: '2026-12-05T12:00:00.000Z' }),
    row({ source_id: 'md-cc', title: '2.1.40', product: 'claude-code', version: '2.1.40', published: null, date_precision: null }),
    row({ source_id: 'gh-cc', title: 'v2.1.39', product: 'claude-code', version: '2.1.39', published: '2026-12-04T10:00:00.000Z' }),
    row({ source_id: 'notes', title: 'December 5, 2026', published: '2026-12-05T00:00:00.000Z', date_precision: 'day' }),
    row({ source_id: 'blog', title: 'Not a changelog' }),
  ]
  const c = buildRest(rows, sources, new Map([[rows[0].id, 'cc-story']])).find((s) => s.kind === 'changelogs')!
  assert.equal(c.items.length, 2)
  const cc = c.items.find((i) => i.title.startsWith('Claude Code'))!
  assert.equal(cc.title, 'Claude Code 2.1.40', 'the latest stable version names the row')
  assert.equal(cc.count, 3, 'three releases, the beta included')
  assert.equal(cc.storyId, 'cc-story')
  assert.equal(cc.source, 'Anthropic')
  assert.equal(c.items.find((i) => i.title === 'Claude Platform release notes')!.count, 1)
})

test('repos: repositories that shipped, and those two or more items linked', () => {
  const rows = [
    row({ source_id: 'gh-cc', title: 'v2.1.40', product: 'claude-code', version: '2.1.40' }),
    row({ source_id: 'blog', links: JSON.stringify(['https://github.com/acme/widget', 'https://github.com/acme', 'https://github.com/features/copilot']) }),
    post({ links: JSON.stringify(['https://github.com/acme/widget/blob/main/README.md']) }),
    row({ source_id: 'blog', links: JSON.stringify(['https://github.com/lonely/one']) }),
  ]
  const r = buildRest(rows, sources, new Map()).find((s) => s.kind === 'repos')!
  assert.deepEqual(r.items.map((i) => i.title).sort(), ['acme/widget', 'anthropics/claude-code'])
  assert.equal(r.items.find((i) => i.title === 'acme/widget')!.count, 2)
  assert.equal(r.items.find((i) => i.title === 'acme/widget')!.url, 'https://github.com/acme/widget')
})

test('the sections pass the contract, with unique ids across sections and storyIds that exist', () => {
  const p = post()
  const rows = [p, row({ source_id: 'yt', title: 'V', url: 'https://www.youtube.com/watch?v=abcdefgh', meta: JSON.stringify({ kind: 'video', name: 'Chan', evidence: 'listing' }) })]
  const rest = buildRest(rows, sources, new Map([[p.id, 's1']]))
  assert.deepEqual(rest.map((s) => s.kind), ['threads', 'videos', 'changelogs', 'repos'])
  const ed = {
    schemaVersion: 1, number: 1, date: '2026-12-06', generatedAt: '2026-12-06T02:00:00Z', window: { from: '2026-12-04T02:00:00Z', to: '2026-12-06T02:00:00Z' },
    counts: { sourcesRead: 1, itemsSeen: 2, routine: 0, kept: 1, cut: 0, merged: 1 },
    stories: [{ id: 's1', topic: 'T', headline: 'H', delta: { kind: 'added', segments: [{ t: 'text', s: 'X ' }, { t: 'ins', s: 'adds y' }, { t: 'text', s: '.' }] }, why: 'w', whatChanged: 'w', details: [], primary: { name: 'n', kind: 'post', url: 'https://x.com/a/status/1' }, alsoIn: [], evidence: 'full', readMinutes: 1 }],
    trims: [], noise: [], rest,
  }
  assert.deepEqual(validateEdition(ed), [])
})
