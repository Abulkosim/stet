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

const { openDb } = await import('../src/db.ts')
/** A fresh inbox: no file, no records, offset 0. */
function reset(content = '') {
  const db = openDb()
  db.exec("DELETE FROM inbox_links; DELETE FROM inbox_bad; DELETE FROM inbox_keys; DELETE FROM kv WHERE key LIKE 'inbox:%'")
  writeFileSync(FILE, content)
}
const links = () => (openDb().prepare('SELECT url, key FROM inbox_links ORDER BY line_offset').all() as any[]).map((r) => r.url)
const bads = () => (openDb().prepare('SELECT code, url FROM inbox_bad ORDER BY line_offset').all() as any[]).map((r) => r.code)

test('the inbox file: valid links in order, each once; bad lines are named by offset, not followed', () => {
  reset(line('https://x.com/dev/status/2128932614069444731') + 'not json\n' + line('javascript:alert(1)') + line('https://blog.example.org/post') + line('https://blog.example.org/post') + line('https://a.example.org/n', { note: 'x'.repeat(201) }))
  const r = ib.scanInbox(FILE)
  assert.deepEqual(links(), ['https://x.com/dev/status/2128932614069444731', 'https://blog.example.org/post'])
  assert.deepEqual(bads(), ['not-json-line', 'bad-url', 'bad-link'])
  assert.equal(r.bad, 3)
  assert.deepEqual(validateInboxLink({ url: links()[0], addedAt: '2026-12-06T03:00:00Z' }), [])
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

test('the inbox as a source: each key read once; the state says waiting, read with its edition and place, or failed with a code', async () => {
  reset(line('https://blog.example.org/one') + line('https://blog.example.org/broken'))
  const deps = { file: FILE, article: async (it: any) => (it.url.includes('broken') ? { itemId: it.id, url: it.url, ok: false, method: 'readability', reason: 'network error (timeout)', ms: 1, textLen: 0, snippetLen: 0 } : article(it)) }
  const src: any = ib.INBOX_SOURCE
  const r1 = await ib.fetchInbox(src, { window: W, now: NOW }, deps)
  assert.equal(r1.ok, true)
  assert.equal(r1.items.length, 1)
  r1.commit!(new Set(r1.items.map((i) => i.id)))
  let st = ib.inboxState()
  assert.deepEqual(st.links['https://blog.example.org/one'], { status: 'waiting' })
  assert.deepEqual(st.links['https://blog.example.org/broken'], { status: 'failed', error: 'timeout' })
  // a second run reads nothing again; a link appended since is read
  appendFileSync(FILE, line('https://blog.example.org/two'))
  const r2 = await ib.fetchInbox(src, { window: W, now: NOW }, deps)
  assert.deepEqual(r2.items.map((i) => i.url), ['https://blog.example.org/two'])
  r2.commit!(new Set(r2.items.map((i) => i.id)))
  ib.applyInboxOutcomes('2026-12-06', ib.inboxOutcomes([{ storyId: 's1', members: [r1.items[0].id], attached: [] }, { storyId: 'c1', members: ['other'], attached: [r2.items[0].id] }], new Set(['s1']), () => false))
  st = ib.inboxState()
  assert.deepEqual(st.links['https://blog.example.org/one'], { status: 'read', edition: '2026-12-06', where: 'story', storyId: 's1' } as any)
  assert.deepEqual(st.links['https://blog.example.org/two'], { status: 'read', edition: '2026-12-06', where: 'cut', trimId: 'trim-c1' } as any)
  // a later edition does not move an outcome already recorded
  ib.applyInboxOutcomes('2026-12-07', [{ key: 'url:https://blog.example.org/one', itemId: r1.items[0].id, where: 'cut', trimId: 'trim-x' }])
  assert.equal((ib.inboxState().links['https://blog.example.org/one'] as any).edition, '2026-12-06')
  assert.equal(ib.writeInboxState(), null)
  assert.deepEqual(JSON.parse(readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8')).links['https://blog.example.org/one'].where, 'story')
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

// ---------- review 2026-12-06 ----------

// finding 6: the item and its pending row land together; a pending item stays in the window
test('finding 6: a fetch that never committed leaves the link unread; a pending item stays in the window until an edition records it', async () => {
  reset(line('https://blog.example.org/crash'))
  const src: any = ib.INBOX_SOURCE
  // read, but the process died before the fetch stage committed: nothing is recorded
  const r = await ib.fetchInbox(src, { window: W, now: NOW }, { file: FILE, article })
  assert.equal(r.items.length, 1)
  assert.equal((openDb().prepare('SELECT COUNT(*) AS n FROM inbox_keys').get() as any).n, 0, 'no pending row without its item')
  // the next run reads it again, and this time the fetch stage stores both in one transaction
  const { storeSource } = await import('../src/stages/fetch.ts')
  const { makeCtx } = await import('../src/run.ts')
  const { FakeWriter } = await import('../src/writer/fake.ts')
  const ctx = makeCtx({ now: NOW, dry: false, writer: new FakeWriter(6) })
  openDb().prepare('INSERT OR IGNORE INTO sources (id) VALUES (?)').run('inbox')
  const again = await ib.fetchInbox(src, { window: W, now: NOW }, { file: FILE, article })
  assert.equal(again.items.length, 1)
  storeSource(ctx, again)
  assert.equal((openDb().prepare("SELECT status FROM inbox_keys").get() as any).status, 'pending')
  // three days later, with no edition published in between, it is still in the window
  const { windowItems } = await import('../src/items.ts')
  const later = new Date(NOW.getTime() + 3 * 86400e3)
  const ids = windowItems({ window: { from: new Date(later.getTime() - 48 * 3600e3), to: later }, sourceById: new Map([['inbox', ib.INBOX_SOURCE]]) } as any).map((x) => x.id)
  assert.ok(ids.includes(again.items[0].id))
  // once an edition records it, it leaves with the window like any item
  ib.applyInboxOutcomes('2026-12-09', [{ key: 'url:https://blog.example.org/crash', itemId: again.items[0].id, where: 'cut', trimId: 'trim-z' }])
  const after = windowItems({ window: { from: new Date(later.getTime() - 48 * 3600e3), to: later }, sourceById: new Map([['inbox', ib.INBOX_SOURCE]]) } as any).map((x) => x.id)
  assert.ok(!after.includes(again.items[0].id))
})

// finding 7: outcomes are replayed from the live edition's provenance
test('finding 7: outcomes in the live provenance are replayed after a crash past the switch, once', async () => {
  reset(line('https://blog.example.org/replay'))
  const r = await ib.fetchInbox(ib.INBOX_SOURCE, { window: W, now: NOW }, { file: FILE, article })
  r.commit!(new Set(r.items.map((i) => i.id)))
  const dir = join(DATA, 'editions-replay')
  mkdirSync(join(dir, 'archive'), { recursive: true })
  writeFileSync(join(dir, 'archive', 'p.json'), JSON.stringify({ inbox: [{ key: 'url:https://blog.example.org/replay', itemId: r.items[0].id, where: 'story', storyId: 'acme-1' }] }))
  assert.equal(ib.inboxState().links['https://blog.example.org/replay'].status, 'waiting')
  ib.replayInboxOutcomes(dir, { date: '2026-12-06', provenance: { file: 'archive/p.json' } })
  ib.replayInboxOutcomes(dir, { date: '2026-12-06', provenance: { file: 'archive/p.json' } })
  assert.deepEqual(ib.inboxState().links['https://blog.example.org/replay'], { status: 'read', edition: '2026-12-06', where: 'story', storyId: 'acme-1' } as any)
})

// finding 7: where a merged link ended is where the reader finds it
test('finding 7: a sent article merged into a cut cluster led by another URL ends "cut" with that trim; a video ends in the deeper layer', () => {
  const outs = ((): any => {
    openDb().exec("DELETE FROM inbox_keys")
    openDb().prepare("INSERT INTO inbox_keys (key, status, item_id) VALUES ('url:a', 'pending', 'inbox:a'), ('yt:v', 'pending', 'inbox:v'), ('url:s', 'pending', 'inbox:s'), ('url:r', 'pending', 'inbox:r')").run()
    return ib.inboxOutcomes([
      { storyId: 'cut-1', members: ['blog:lead'], attached: ['inbox:a', 'inbox:s'] },
      { storyId: 'story-1', members: ['blog:x', 'inbox:s'], attached: [] },
      { storyId: 'cut-2', members: ['inbox:v'], attached: [] },
    ], new Set(['story-1']), (id) => id === 'inbox:v', ['inbox:a', 'inbox:r'])
  })()
  assert.deepEqual(outs, [
    { key: 'url:a', itemId: 'inbox:a', where: 'cut', trimId: 'trim-cut-1' },
    { key: 'url:r', itemId: 'inbox:r', where: 'cut' },
    { key: 'url:s', itemId: 'inbox:s', where: 'story', storyId: 'story-1' },
    { key: 'yt:v', itemId: 'inbox:v', where: 'rest', trimId: 'trim-cut-2' },
  ], 'a sent item counted as routine ends in the cuts too')
})

// finding 10: valid records win; bounded scans from a durable offset; a partial last line waits
test('finding 10: a malformed line never overwrites a valid one; scans are bounded; a partial last line waits', () => {
  reset(line('https://blog.example.org/keep') + JSON.stringify({ url: 'https://blog.example.org/keep', addedAt: 'not a date' }) + '\n' + JSON.stringify({ addedAt: '2026-12-06T03:00:00Z' }) + '\n')
  ib.scanInbox(FILE)
  assert.deepEqual(links(), ['https://blog.example.org/keep'])
  assert.deepEqual(bads(), ['bad-link', 'bad-url'], 'the line without a URL is recorded by its offset')
  const st = ib.inboxState()
  assert.equal(st.links['https://blog.example.org/keep'].status, 'waiting', 'the valid record decides the state')
  // a line still being written waits for the next scan
  appendFileSync(FILE, '{"url":"https://blog.example.org/half')
  ib.scanInbox(FILE)
  assert.equal(links().length, 1)
  appendFileSync(FILE, '","addedAt":"2026-12-06T03:00:00Z"}\n')
  ib.scanInbox(FILE)
  assert.deepEqual(links(), ['https://blog.example.org/keep', 'https://blog.example.org/half'])
  // bounded: a scan reads at most its budget, the rest on the next scans; an over-long line is one bad record
  reset(Array.from({ length: 50 }, (_, i) => line(`https://blog.example.org/p${i}`)).join('') + 'x'.repeat(ib.MAX_LINE + 10) + '\n' + line('https://blog.example.org/after'))
  const first = ib.scanInbox(FILE, 1000)
  assert.ok(first.valid > 0 && first.valid < 50 && first.bytes <= 1000)
  for (let i = 0; i < 40; i++) ib.scanInbox(FILE, 1000)
  assert.equal(links().length, 51)
  assert.deepEqual(bads(), ['line-too-long'])
})

// finding 11: aliases are one key, read once, and share one outcome
test('finding 11: tracking-parameter aliases, and x.com and twitter.com forms, are one key read once', async () => {
  reset(line('https://blog.example.org/post?utm_source=a') + line('https://blog.example.org/post?utm_source=b') + line('https://x.com/dev/status/2128932614069444732') + line('https://twitter.com/dev/status/2128932614069444732?s=20'))
  let reads = 0
  const deps = { file: FILE, article: async (it: any) => (reads++, article(it)), postGet: async () => (reads++, { status: 200, body: fxBody('2128932614069444732') }), session: new (await import('../src/x.ts')).XSession() }
  const r = await ib.fetchInbox(ib.INBOX_SOURCE, { window: W, now: NOW }, deps)
  assert.equal(reads, 2)
  assert.equal(r.items.length, 2)
  r.commit!(new Set(r.items.map((i) => i.id)))
  ib.applyInboxOutcomes('2026-12-06', r.items.map((it) => ({ key: it.id === ib.itemIdForKey('url:https://blog.example.org/post') ? 'url:https://blog.example.org/post' : 'x:2128932614069444732', itemId: it.id, where: 'cut' as const, trimId: 'trim-t' })))
  const st = ib.inboxState()
  for (const u of ['https://blog.example.org/post?utm_source=a', 'https://blog.example.org/post?utm_source=b', 'https://x.com/dev/status/2128932614069444732', 'https://twitter.com/dev/status/2128932614069444732?s=20']) assert.equal(st.links[u].status, 'read', u)
})

// finding 12: a sent post waits when the run's X budget is spent
test('finding 12: over the run\'s X budget a sent post waits, it does not fail', async () => {
  reset(line('https://x.com/dev/status/2128932614069444799'))
  const { XSession } = await import('../src/x.ts')
  const r = await ib.fetchInbox(ib.INBOX_SOURCE, { window: W, now: NOW }, { file: FILE, session: new XSession({ cap: 0 }), postGet: async () => ({ status: 200, body: fxBody('2128932614069444799') }) })
  r.commit!(new Set())
  assert.equal(r.items.length, 0)
  assert.equal((r.extra as any).deferred, 1)
  assert.equal(ib.inboxState().links['https://x.com/dev/status/2128932614069444799'].status, 'waiting')
})

// finding 3: a sent link that redirects to a post is read as a post
test('finding 3: a sent link that redirects to a video or a post is read by that reader, never as an article', async () => {
  const r = await ib.readLink({ url: 'https://short.example.org/abc', addedAt: '2026-12-06T03:00:00Z' }, NOW, {
    article: async (it: any) => ({ itemId: it.id, url: it.url, ok: false, method: 'none', reason: 'media-url', mediaUrl: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', ms: 1, textLen: 0, snippetLen: 0 }),
    get: async () => ({ status: 200, body: JSON.stringify({ title: 'A talk', author_name: 'Chan' }) }),
  })
  assert.ok('item' in r)
  assert.equal(r.item.meta?.kind, 'video')
  assert.equal(r.item.meta?.evidence, 'listing')
  assert.equal(r.item.id, ib.itemIdForKey('url:https://short.example.org/abc'))
})

test('the first inbox table is carried over once: a read link whose item is stored waits for an edition to say where it ended', () => {
  const db = openDb()
  reset('')
  db.exec("DELETE FROM inbox")
  db.prepare("INSERT OR IGNORE INTO items (id, source_id, title, url, canonical_url, first_seen, last_seen, links, inline_is_primary, prerelease, position) VALUES ('inbox:legacy', 'inbox', 't', 'https://blog.example.org/legacy', 'https://blog.example.org/legacy', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z', '[]', 1, 0, 0)").run()
  db.prepare("INSERT INTO inbox (url, added_at, status, item_id, error, edition, processed_at) VALUES ('https://blog.example.org/legacy', '2026-12-06T00:00:00Z', 'read', 'inbox:legacy', NULL, '2026-12-06', '2026-12-06T01:00:00Z'), ('https://blog.example.org/bad', '2026-12-06T00:00:00Z', 'failed', NULL, 'timeout', NULL, '2026-12-06T01:00:00Z')").run()
  reset(line('https://blog.example.org/legacy') + line('https://blog.example.org/bad'))
  ib.scanInbox(FILE)
  const st = ib.inboxState()
  assert.deepEqual(st.links['https://blog.example.org/legacy'], { status: 'waiting' })
  assert.deepEqual(st.links['https://blog.example.org/bad'], { status: 'failed', error: 'timeout' })
  assert.ok(ib.pendingItemIds().has('inbox:legacy'))
  db.exec("DELETE FROM inbox")
})
