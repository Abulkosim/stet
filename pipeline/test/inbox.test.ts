// Links the reader sent (src/inbox.ts): hostile input checked before anything is fetched, each
// kind through its own path, each link read once, and a state for every link.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import dns from 'node:dns'

const DATA = mkdtempSync(join(tmpdir(), 'stet-inbox-'))
process.env.STET_DATA_DIR = DATA
const ib = await import('../src/inbox.ts')
const { validateInboxLink } = await import('../../shared/settings.ts')
mkdirSync(join(DATA, 'inbox'), { recursive: true })
const FILE = join(DATA, 'inbox', 'links.jsonl')
const NOW = new Date('2026-12-06T04:00:00Z')
const W = { from: new Date('2026-12-04T04:00:00Z'), to: NOW }
const line = (url: string, o: any = {}) => JSON.stringify({ url, addedAt: '2026-12-06T03:00:00Z', ...o }) + '\n'
const fxBody = (id: string) => JSON.stringify({ code: 200, status: { id, text: 'A post the reader sent, long enough to read.', author: { screen_name: 'dev', name: 'Dev' }, created_at: 'Fri Dec 04 19:21:03 +0000 2026', raw_text: { facets: [] } } })
const article = async (it: any) => ({ itemId: it.id, url: it.url, ok: true, method: 'readability', evidence: 'full' as const, ms: 1, textLen: 400, snippetLen: 0, text: 'Body of the article. '.repeat(20), pageTitle: 'Acme ships Widget 2', pageDate: '2026-12-01T00:00:00.000Z', links: ['https://github.com/acme/widget'] })

test('the inbox file: valid links in order, each once; bad lines are named, not followed', () => {
  writeFileSync(FILE, line('https://x.com/dev/status/2128932614069444731') + 'not json\n' + line('javascript:alert(1)') + line('https://blog.example.org/post') + line('https://blog.example.org/post') + line('https://a.example.org/n', { note: 'x'.repeat(201) }))
  const r = ib.readInbox(FILE)
  assert.deepEqual(r.links.map((l) => l.url), ['https://x.com/dev/status/2128932614069444731', 'https://blog.example.org/post'])
  assert.deepEqual(r.bad.map((b) => b.problem), ['not-json', 'bad-link', 'bad-link'])
  assert.deepEqual(validateInboxLink(r.links[0]), [])
})

test('what a link is: a post on X, a YouTube video, or an article', () => {
  assert.equal(ib.linkKind('https://twitter.com/dev/status/2128932614069444731'), 'x')
  assert.equal(ib.linkKind('https://youtu.be/aaaaaaaaaaa'), 'youtube')
  assert.equal(ib.youtubeVideoId('https://www.youtube.com/watch?v=aaaaaaaaaaa&t=30'), 'aaaaaaaaaaa')
  assert.equal(ib.youtubeVideoId('https://www.youtube.com/shorts/bbbbbbbbbbb'), 'bbbbbbbbbbb')
  assert.equal(ib.linkKind('https://www.youtube.com/@channel'), 'article')
  assert.equal(ib.linkKind('https://blog.example.org/post'), 'article')
})

test('each kind through its path; every item says "sent by you"; a video is listed, not transcribed', async () => {
  const x = await ib.readLink({ url: 'https://x.com/dev/status/2128932614069444731', addedAt: '2026-12-06T03:00:00Z' }, NOW, { postGet: async () => ({ status: 200, body: fxBody('2128932614069444731') }) })
  assert.ok('item' in x)
  assert.equal(x.item.meta?.by, '@dev')
  assert.equal(x.item.meta?.sentByYou, true)
  assert.equal(x.item.sourceId, 'inbox')
  const v = await ib.readLink({ url: 'https://youtu.be/aaaaaaaaaaa', addedAt: '2026-12-06T03:00:00Z' }, NOW, { get: async (u) => (assert.match(u, /^https:\/\/www\.youtube\.com\/oembed\?url=/), { status: 200, body: JSON.stringify({ title: 'A talk', author_name: 'Chan' }) }) })
  assert.ok('item' in v)
  assert.equal(v.item.url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa')
  assert.equal(v.item.meta?.evidence, 'listing')
  assert.match(v.item.meta?.note ?? '', /Not transcribed/)
  const a = await ib.readLink({ url: 'https://blog.example.org/post?utm_source=feed&id=7', addedAt: '2026-12-06T03:00:00Z' }, NOW, { article })
  assert.ok('item' in a)
  assert.equal(a.item.url, 'https://blog.example.org/post?id=7', 'tracking parameters go')
  assert.equal(a.item.title, 'Acme ships Widget 2')
  assert.equal(a.item.inlineIsPrimary, true)
  assert.deepEqual(a.item.links, ['https://github.com/acme/widget'])
})

test('hostile links: nothing is fetched for a non-public address; a name that resolves privately is refused by net.ts', async () => {
  let asked = 0
  const spy = async (it: any) => (asked++, article(it))
  for (const url of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data/', 'http://intranet.local/x', 'https://user:pw@blog.example.org/', 'http://[::1]/', 'https://blog.example.org:8443/'])
    assert.deepEqual(await ib.readLink({ url, addedAt: '2026-12-06T03:00:00Z' }, NOW, { article: spy }), { error: 'bad-url' }, url)
  assert.equal(asked, 0)
  const lookup = mock.method(dns, 'lookup', (_h: string, _o: any, cb: any) => cb(null, [{ address: '10.1.2.3', family: 4 }]))
  try {
    assert.deepEqual(await ib.readLink({ url: 'https://evil.example.org/page', addedAt: '2026-12-06T03:00:00Z' }, NOW), { error: 'blocked-address' })
  } finally {
    lookup.mock.restore()
  }
  const down = await ib.readLink({ url: 'https://blog.example.org/gone', addedAt: '2026-12-06T03:00:00Z' }, NOW, { article: async (it: any) => ({ itemId: it.id, url: it.url, ok: false, method: 'readability', reason: 'HTTP 404', ms: 1, textLen: 0, snippetLen: 0 }) })
  assert.deepEqual(down, { error: 'http-404' })
})

test('the inbox as a source: each link read once; state says waiting, read with its edition, or failed with a code', async () => {
  writeFileSync(FILE, line('https://blog.example.org/one') + line('https://blog.example.org/broken'))
  const deps = { file: FILE, article: async (it: any) => (it.url.includes('broken') ? { itemId: it.id, url: it.url, ok: false, method: 'readability', reason: 'network error (timeout)', ms: 1, textLen: 0, snippetLen: 0 } : article(it)) }
  const src: any = ib.INBOX_SOURCE
  const r1 = await ib.fetchInbox(src, { window: W, now: NOW }, deps)
  assert.equal(r1.ok, true)
  assert.equal(r1.items.length, 1)
  let st = ib.inboxState(FILE)
  assert.deepEqual(st.links['https://blog.example.org/one'], { status: 'waiting' })
  assert.deepEqual(st.links['https://blog.example.org/broken'], { status: 'failed', error: 'timeout' })
  // a second run reads nothing again; a link appended since is read
  appendFileSync(FILE, line('https://blog.example.org/two'))
  const r2 = await ib.fetchInbox(src, { window: W, now: NOW }, deps)
  assert.deepEqual(r2.items.map((i) => i.url), ['https://blog.example.org/two'])
  ib.markRead(new Set([r1.items[0].id]), '2026-12-06')
  st = ib.inboxState(FILE)
  assert.deepEqual(st.links['https://blog.example.org/one'], { status: 'read', edition: '2026-12-06' })
  assert.deepEqual(st.links['https://blog.example.org/two'], { status: 'waiting' })
  ib.writeInboxState()
  assert.deepEqual(JSON.parse(readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8')).links['https://blog.example.org/one'], { status: 'read', edition: '2026-12-06' })
})

test('a sent link is in the window from when it was read, whatever its own date', async () => {
  const { openDb } = await import('../src/db.ts')
  const { windowItems } = await import('../src/items.ts')
  const db = openDb()
  const ins = db.prepare("INSERT INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, links, inline_is_primary, prerelease, position) VALUES (?, ?, 't', ?, ?, ?, 'time', ?, ?, '[]', 1, 0, 0)")
  ins.run('inbox:old', 'inbox', 'https://blog.example.org/2019', 'https://blog.example.org/2019', '2019-01-01T00:00:00.000Z', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')
  ins.run('inbox:stale', 'inbox', 'https://blog.example.org/stale', 'https://blog.example.org/stale', '2026-12-05T00:00:00.000Z', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z')
  const ctx: any = { window: W, sourceById: new Map([['inbox', ib.INBOX_SOURCE]]) }
  const ids = windowItems(ctx).map((r) => r.id)
  assert.ok(ids.includes('inbox:old'), 'an old article sent in the window is in it')
  assert.ok(!ids.includes('inbox:stale'), 'a link read before the window is not')
})
