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

test('threads: posts in the window, newest first, those in a story last (A8: reachable from the story); one row per post; "sent by you" kept', () => {
  const a = post({ published: '2026-12-05T09:00:00.000Z' })
  const b = post({ published: '2026-12-05T12:00:00.000Z' })
  const c = post({ published: '2026-12-05T08:00:00.000Z', meta: JSON.stringify({ kind: 'thread', by: '@lab', name: 'Lab', evidence: 'full' }) })
  // the same post sent by the reader too
  const dup = row({ ...b, id: 'inbox:1', source_id: 'inbox', meta: JSON.stringify({ kind: 'post', by: '@dev', name: 'Dev Person', evidence: 'full', sentByYou: true }) })
  const rest = buildRest([a, b, c, dup], sources, new Map([[c.id, 'story-1']]))
  const t = rest.find((s) => s.kind === 'threads')!
  assert.deepEqual(t.items.map((i) => i.url), [b.url, a.url, c.url])
  assert.equal(t.items[2].storyId, 'story-1')
  assert.equal(t.items[2].kind, 'thread')
  assert.equal(t.items[2].by, '@lab')
  assert.equal(t.items[2].source, 'Lab')
  assert.match(t.items[0].note ?? '', /sent by you/)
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

test('changelogs: build metadata does not put a newer patch behind an older one', () => {
  const rows = ['2.1.39', '2.1.40+build.5'].map((version) => row({ source_id: 'gh-cc', product: 'claude-code', version }))
  const c = buildRest(rows, sources, new Map()).find((s) => s.kind === 'changelogs')!
  assert.equal(c.items[0].title, 'Claude Code 2.1.40+build.5')
  assert.equal(c.items[0].url, rows[1].url)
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

test('a damaged list of post links keeps the post and any links in its extracted text', () => {
  for (const links of ['{}', 'null', '{']) {
    const p = post({ links })
    const rest = buildRest([p], sources, new Map(), new Map([[p.id, ['https://github.com/acme/widget']]]))
    assert.equal(rest.find((s) => s.kind === 'threads')!.items.length, 1)
    assert.equal(rest.find((s) => s.kind === 'repos')!.items[0]?.title, 'acme/widget')
  }
})

test('repos: repositories items linked, not the ones that merely shipped', () => {
  const rows = [
    row({ source_id: 'gh-cc', title: 'v2.1.40', product: 'claude-code', version: '2.1.40' }),
    row({ source_id: 'blog', links: JSON.stringify(['https://github.com/acme/widget', 'https://github.com/acme', 'https://github.com/features/copilot']) }),
    post({ links: JSON.stringify(['https://github.com/acme/widget/blob/main/README.md']) }),
    row({ source_id: 'blog', links: JSON.stringify(['https://github.com/lonely/one']) }),
  ]
  const r = buildRest(rows, sources, new Map()).find((s) => s.kind === 'repos')!
  assert.deepEqual(r.items.map((i) => i.title).sort(), ['acme/widget', 'lonely/one'])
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

// review 2026-12-06 finding 1 and G: drafts are never shown or counted; the title is the latest
// stable release; prereleases alone give the product name and "Prereleases only".
test('changelogs: a draft never appears; prereleases alone give the product name and a note', () => {
  const draftOnly = [row({ source_id: 'gh-cc', title: 'v2.0.0', product: 'claude-code', version: '2.0.0', noise: 'draft', url: 'https://github.com/anthropics/claude-code/releases/tag/untagged-abc', canonical_url: 'https://github.com/anthropics/claude-code/releases#draft-1' })]
  const c1 = buildRest(draftOnly, sources, new Map()).find((s) => s.kind === 'changelogs')!
  assert.equal(c1.items.length, 0, 'a draft-only window has no row')
  const r1 = buildRest(draftOnly, sources, new Map()).find((s) => s.kind === 'repos')!
  assert.equal(r1.items.length, 0, 'nor a repository row')
  const pre = [
    row({ source_id: 'gh-cc', title: 'v2.1.41-alpha.23', product: 'claude-code', version: '2.1.41-alpha.23', prerelease: 1, noise: 'prerelease-flag', url: 'https://github.com/anthropics/claude-code/releases/tag/v2.1.41-alpha.23' }),
    row({ source_id: 'gh-cc', title: 'v2.1.41-rc0', product: 'claude-code', version: '2.1.41-rc0', noise: 'prerelease-tag' }),
    row({ source_id: 'gh-cc', title: 'v2.2.0', product: 'claude-code', version: '2.2.0', noise: 'draft' }),
  ]
  const c2 = buildRest(pre, sources, new Map()).find((s) => s.kind === 'changelogs')!
  assert.equal(c2.items.length, 1)
  assert.equal(c2.items[0].title, 'Claude Code')
  assert.equal(c2.items[0].note, 'Prereleases only')
  assert.equal(c2.items[0].count, 2, 'the draft is not counted')
  assert.ok(!JSON.stringify(c2).includes('2.2.0'))
  // a stable release and later prereleases: the stable one names the row and is linked
  const mixed = [...pre, row({ source_id: 'gh-cc', title: 'v2.1.40', product: 'claude-code', version: '2.1.40', published: '2026-12-04T10:00:00.000Z', url: 'https://github.com/anthropics/claude-code/releases/tag/v2.1.40' })]
  const c3 = buildRest(mixed, sources, new Map()).find((s) => s.kind === 'changelogs')!
  assert.equal(c3.items[0].title, 'Claude Code 2.1.40')
  assert.equal(c3.items[0].url, 'https://github.com/anthropics/claude-code/releases/tag/v2.1.40')
  assert.equal(c3.items[0].count, 3)
  assert.equal(c3.items[0].note, undefined)
})

// review finding 15 and H: repos are discovery: repositories items linked (stored and extracted
// links), counted by distinct referring items; a followed repository needs two other referrers.
test('repos: discovery by distinct referring items, extracted links included, own release feed excluded', () => {
  const p1 = post({ links: JSON.stringify(['https://github.com/acme/widget']) })
  const p1sent = row({ ...p1, id: 'inbox:p1', source_id: 'inbox', meta: JSON.stringify({ kind: 'post', by: '@dev', name: 'Dev', evidence: 'full', sentByYou: true }) })
  const a1 = row({ source_id: 'blog', title: 'Article one' })
  const a2 = row({ source_id: 'blog', title: 'Article two' })
  const rel = row({ source_id: 'gh-cc', title: 'v2.1.40', product: 'claude-code', version: '2.1.40', links: JSON.stringify(['https://github.com/anthropics/claude-code/issues/1']) })
  const once = row({ source_id: 'blog', title: 'Mentions cc once', links: JSON.stringify(['https://github.com/anthropics/claude-code']) })
  const textLinks = new Map([[a1.id, ['https://github.com/beta/tool']], [a2.id, ['https://github.com/beta/tool/tree/main']]])
  const r = buildRest([p1, p1sent, a1, a2, rel, once], sources, new Map(), textLinks).find((s) => s.kind === 'repos')!
  const by = Object.fromEntries(r.items.map((i) => [i.title, i.count]))
  assert.equal(by['acme/widget'], 1, 'one post found twice is one referrer')
  assert.equal(by['beta/tool'], 2, 'links found only in the extracted text count')
  assert.equal(by['anthropics/claude-code'], undefined, 'a followed repository with one outside referrer is not listed; its own release feed does not count')
  const twice = row({ source_id: 'blog', title: 'Mentions cc again', links: JSON.stringify(['https://github.com/anthropics/claude-code/pull/2']) })
  const r2 = buildRest([rel, once, twice], sources, new Map()).find((s) => s.kind === 'repos')!
  assert.deepEqual(r2.items.map((i) => [i.title, i.count]), [['anthropics/claude-code', 2]])
})

// I: post titles read as plain text: styled letters folded, thread counters gone, emoji kept, never empty
test('post titles: styled Unicode letters folded, a leading thread counter stripped, emoji kept, never empty', async () => {
  const { postTitle } = await import('../src/x.ts')
  assert.equal(postTitle('𝗧𝗵𝗲 𝗽𝗿𝗼𝗺𝗶𝘀𝗲 of agents 🚀'), 'The promise of agents 🚀')
  assert.equal(postTitle('1/ We are releasing a model'), 'We are releasing a model')
  assert.equal(postTitle('1/7 We are releasing'), 'We are releasing')
  assert.equal(postTitle('🧵'), '🧵')
  assert.equal(postTitle('   '), 'Post on X')
  assert.equal(postTitle('[Update]'), '[Update]')
})
