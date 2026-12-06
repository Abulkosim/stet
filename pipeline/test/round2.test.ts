// Round two of docs/reviews/2026-12-06-codex-pipeline-5.md at the boundaries Codex names: the live
// database around a dry run, the published edition and its sent-link receipts, and the tick.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(import.meta.dirname, '..')
const CLI = join(ROOT, 'src', 'cli.ts')
const TICK = join(ROOT, 'scripts', 'tick.ts')
const DATA = mkdtempSync(join(tmpdir(), 'stet-round2-'))
process.env.STET_DATA_DIR = DATA
process.env.STET_LIVE_DATA_DIR = DATA
mkdirSync(join(DATA, 'reader'), { recursive: true })
// the real config in this process (nothing here fetches); a child run gets one with no sources
// but the inbox, so nothing it does reaches the network
const CONF = mkdtempSync(join(tmpdir(), 'stet-round2-conf-'))
cpSync(join(ROOT, '..', 'config'), CONF, { recursive: true })
process.env.STET_CONFIG_DIR = CONF
const CONF_EMPTY = mkdtempSync(join(tmpdir(), 'stet-round2-conf0-'))
cpSync(join(ROOT, '..', 'config'), CONF_EMPTY, { recursive: true })
writeFileSync(join(CONF_EMPTY, 'sources.json'), '[]')

const { openDb } = await import('../src/db.ts')
const db = openDb()

/** Every row of the tables a run can change, and every file under the data folder but the DB's own. */
function snapshot(dir: string): string {
  const d = new DatabaseSync(join(dir, 'stet.db'), { readOnly: true })
  const rows = ['items', 'texts', 'x_posts', 'inbox_keys', 'inbox_links', 'kv', 'sources'].map((t) => [t, d.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()])
  d.close()
  const files: string[] = []
  const walk = (p: string) => {
    for (const f of readdirSync(p)) {
      const q = join(p, f)
      if (/^stet\.db|^run\.lock/.test(f) && p === dir) continue
      if (statSync(q).isDirectory()) walk(q)
      else files.push(`${q.slice(dir.length)} ${createHash('sha1').update(readFileSync(q)).digest('hex')}`)
    }
  }
  walk(dir)
  return JSON.stringify({ rows, files: files.sort() })
}

test('decision 3 / P1 dry run: --dry --now=2026-12-20 on the live folder leaves the live database and files exactly as they were', () => {
  const ins = db.prepare("INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, prerelease, position, meta) VALUES (?, ?, ?, ?, ?, ?, 'time', ?, ?, 'h', ?, ?, 1, '[]', 0, 0, ?)")
  const meta = (by: string) => JSON.stringify({ kind: 'post', by, evidence: 'full' })
  // a post the reader sent on Dec 6, still waiting for an edition, and a feed post of the same day
  ins.run('inbox:pending', 'inbox', 'A sent post', 'https://x.com/dev/status/2128932614069444701', 'https://x.com/dev/status/2128932614069444701', '2026-12-06T03:00:00.000Z', '2026-12-06T03:10:00.000Z', '2026-12-06T03:10:00.000Z', 'The words of the sent post.', 'The words of the sent post, whole.', meta('@dev'))
  ins.run('feed:post', 'x-ainews', 'A feed post', 'https://x.com/ann/status/2128932614069444702', 'https://x.com/ann/status/2128932614069444702', '2026-12-06T02:00:00.000Z', '2026-12-06T03:10:00.000Z', '2026-12-06T03:10:00.000Z', 'Words of a feed post.', 'Words of a feed post, whole.', meta('@ann'))
  db.prepare("INSERT OR REPLACE INTO inbox_keys (key, status, item_id, read_at) VALUES ('x:2128932614069444701', 'pending', 'inbox:pending', '2026-12-06T03:10:00.000Z')").run()
  for (const [id, by] of [['2128932614069444701', 'dev'], ['2128932614069444702', 'ann']]) db.prepare("INSERT OR REPLACE INTO x_posts (id, ok, json, route, fetched_at) VALUES (?, 1, ?, 'fx', '2026-12-06T03:10:00.000Z')").run(id, JSON.stringify({ id, handle: by, url: `https://x.com/${by}/status/${id}`, createdAt: '2026-12-06T02:00:00.000Z', posts: [{ id, text: 'words' }] }))
  writeFileSync(join(DATA, 'reader', 'links.jsonl'), JSON.stringify({ url: 'https://x.com/dev/status/2128932614069444701', addedAt: '2026-12-06T03:00:00Z' }) + '\n')
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const before = snapshot(DATA)
  const r = spawnSync(process.execPath, [CLI, '--dry', '--now=2026-12-20T08:00:00Z'], { cwd: ROOT, env: { ...process.env, STET_CONFIG_DIR: CONF_EMPTY, GH_TOKEN: 'unused' }, encoding: 'utf8', timeout: 120000 })
  assert.match(r.stdout, /running on a copy of the data folder at /, r.stdout + r.stderr)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  assert.equal(snapshot(DATA), before, 'the live folder is unchanged')
  // the run itself pruned on its copy: the copy is where the simulated clock acted
  const scratch = r.stdout.match(/copy of the data folder at (\S+);/)![1]
  const copy = new DatabaseSync(join(scratch, 'stet.db'), { readOnly: true })
  assert.equal((copy.prepare("SELECT content_text FROM items WHERE id = 'feed:post'").get() as any).content_text, null, 'the feed post was pruned in the copy')
  assert.ok((copy.prepare("SELECT content_text FROM items WHERE id = 'inbox:pending'").get() as any).content_text, 'a pending sent post keeps its text until an edition places it')
  copy.close()
})

// ---------- receipts from the published edition (decision 4; P1 receipts, P1 anchors; findings 7 and 11) ----------
const ib = await import('../src/inbox.ts')
const { makeCtx, saveStage, loadStage } = await import('../src/run.ts')
const { FakeWriter } = await import('../src/writer/fake.ts')
const { storeSource } = await import('../src/stages/fetch.ts')
const { publishStage, readManifest } = await import('../src/stages/publish.ts')
const ED = join(DATA, 'editions')
const SENT = ['https://blog.example.org/att', 'https://blog.example.org/sec', 'https://changes.example.org/log#dec-3', 'https://changes.example.org/log#dec-4']
const idOf = (u: string) => ib.itemIdForKey(ib.linkKey(u)!)

/** The edition the reader opens: through the manifest, as the app reads it. */
const live = () => {
  const m = JSON.parse(readFileSync(join(ED, 'manifest.json'), 'utf8'))
  return { m, e: JSON.parse(readFileSync(join(ED, m.edition.file), 'utf8')), pv: JSON.parse(readFileSync(join(ED, m.provenance.file), 'utf8')) }
}

function stages(ctx: any, alsoInSec: boolean) {
  const row = (id: string, source_id: string, url: string) => ({ id, source_id, canonical_url: url, noise: null })
  const WINDOW = [
    row('openai-news:1', 'openai-news', 'https://openai.com/a?id=1'), row('openai-news:2', 'openai-news', 'https://openai.com/a?id=2'), row('feed:sec', 'openai-news', 'https://blog.example.org/sec'),
    ...SENT.map((u) => row(idOf(u), 'inbox', u)),
  ]
  const cand = (storyId: string, primary: string, title: string, members: string[], attached: string[] = [], url = 'https://openai.com/a?id=1') => ({ storyId, primary, title, members, attached, versions: [], keys: [], score: 1, signals: {}, key: primary, eligible: true, binding: { itemId: primary, url, method: 'readability', digest: 'd'.repeat(64), file: 'x.txt', evidence: 'full', chars: 400 } })
  const one = cand('s-one', 'openai-news:1', 'Story one', ['openai-news:1', 'feed:sec', idOf(SENT[1])], [idOf(SENT[3])])
  const two = cand('s-two', 'openai-news:2', 'Story two', ['openai-news:2'], [idOf(SENT[0])], 'https://openai.com/a?id=2')
  const three = cand('s-three', idOf(SENT[2]), 'Changelog entry of December 3', [idOf(SENT[2])], [], SENT[2])
  ctx.reads = {}
  saveStage(ctx, 'fetch', { sources: [{ id: 'openai-news', ok: true, items: 3, newItems: 0, invalid: 0, ms: 1, capped: false }], window: WINDOW, ok: 1, failed: 0, items: 3, newItems: 0, requests: 1, notModified: 0 })
  loadStage(ctx, 'fetch')
  saveStage(ctx, 'noise', { windowItems: 7, itemsSeen: 7, distinctUrls: 7, routine: 0, noise: [], sourcesRead: 1, window: WINDOW })
  loadStage(ctx, 'noise')
  saveStage(ctx, 'rank', { clusters: 3, trains: 0, candidates: [one, two, three], rest: [], hnLookups: 0 })
  loadStage(ctx, 'rank')
  saveStage(ctx, 'fulltext', { candidates: [one, two, three], fetched: 3, failed: 0 })
  loadStage(ctx, 'fulltext')
  saveStage(ctx, 'edit', { picks: [{ id: 's-one', by: 'editor' }], cuts: { 's-two': 'below-cut', 's-three': 'below-cut' }, duplicateOf: {}, model: 'm', cached: false, filled: 0 })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'edit')
  saveStage(ctx, 'write', { stories: [], calls: 0, cachedCalls: 0 })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'write')
  const story = {
    id: 's-one', topic: 'Models', headline: 'OpenAI ships story one',
    delta: { kind: 'added', segments: [{ t: 'text', s: 'OpenAI ' }, { t: 'ins', s: 'now ships story one' }, { t: 'text', s: '.' }] },
    why: 'Why one. Why two.', whatChanged: 'What one. What two.', details: ['Detail one.', 'Detail two.'],
    primary: { name: 'OpenAI news', kind: 'blog', url: 'https://openai.com/a?id=1' },
    // the sent article, as the feed carried it (a tracking alias of the URL the reader sent)
    alsoIn: alsoInSec ? [{ name: 'Example blog', kind: 'blog', url: 'https://blog.example.org/sec?utm_source=feed' }] : [],
    evidence: 'full', readMinutes: 1,
  }
  saveStage(ctx, 'judge', { stories: [{ storyId: 's-one', codePass: true, attempts: [], result: null, story, draft: null, texts: [], subjects: ['OpenAI'] }] })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'judge')
  const round = { verdicts: [], quote: null, whyExplainsHeadline: { verdict: 'yes', reason: 'ok' }, pass: true, model: 'sonnet-x', cached: false, ms: 1 }
  saveStage(ctx, 'verify', { model: 'sonnet', calls: 1, stories: [{ storyId: 's-one', pass: true, reason: 'verified', rounds: [round], rewrite: null, draft: null, story, result: null }], refills: [] })
  ctx.reads = {}
}

test('decision 4: every sent link gets a receipt that points at something the published edition renders, and "sent by you" survives a feed copy and an attached place', async () => {
  // four links sent: two entries of one changelog page among them
  db.exec("DELETE FROM inbox_links; DELETE FROM inbox_bad; DELETE FROM inbox_keys; DELETE FROM kv WHERE key LIKE 'inbox:%'")
  writeFileSync(join(DATA, 'reader', 'links.jsonl'), SENT.map((url) => JSON.stringify({ url, addedAt: '2026-12-06T03:00:00Z' }) + '\n').join(''))
  const NOW = new Date('2026-12-06T04:00:00Z')
  let reads = 0
  const article = async (it: any) => (reads++, { itemId: it.id, url: it.url, ok: true, method: 'readability', evidence: 'full' as const, ms: 1, textLen: 400, snippetLen: 0, text: `Body of ${it.url}. `.repeat(20), pageTitle: `Page ${it.url}`, links: [] })
  const ctx = makeCtx({ now: NOW, dry: false, writer: new FakeWriter(6) })
  db.prepare('INSERT OR IGNORE INTO sources (id) VALUES (?)').run('inbox')
  const got = await ib.fetchInbox(ib.INBOX_SOURCE, { window: ctx.window, now: NOW }, { file: join(DATA, 'reader', 'links.jsonl'), article })
  assert.equal(reads, 4, 'two entries of one page are two reads')
  assert.equal(new Set(got.items.map((i) => i.id)).size, 4)
  storeSource(ctx, got)
  // the feed's copy of one sent article, and two feed stories
  const ins = db.prepare("INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, content_text, inline_is_primary, links, prerelease, position) VALUES (?, 'openai-news', ?, ?, ?, '2026-12-05T08:00:00Z', 'time', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'h', 'Body.', 1, '[]', 0, 0)")
  ins.run('openai-news:1', 'Story one', 'https://openai.com/a?id=1', 'https://openai.com/a?id=1')
  ins.run('openai-news:2', 'Story two', 'https://openai.com/a?id=2', 'https://openai.com/a?id=2')
  ins.run('feed:sec', 'Secondary', 'https://blog.example.org/sec', 'https://blog.example.org/sec')
  stages(ctx, true)
  publishStage(ctx)
  const { e, pv } = live()
  const byKey = Object.fromEntries(pv.inbox.map((r: any) => [r.key, r]))
  // the article merged into a cut led by another URL: its own trim, not the cut's
  const att = byKey[ib.linkKey(SENT[0])!]
  assert.equal(att.where, 'cut')
  assert.notEqual(att.trimId, 'trim-s-two')
  const attTrim = e.trims.find((t: any) => t.id === att.trimId)
  assert.equal(attTrim.url, SENT[0])
  assert.match(attTrim.why, /^Sent by you/)
  // the article the feed also carried, as a secondary source: still "sent by you"
  const sec = byKey[ib.linkKey(SENT[1])!]
  assert.deepEqual([sec.where, sec.storyId], ['story', 's-one'])
  assert.match(e.stories[0].alsoIn[0].note, /sent by you/i)
  // two changelog entries: two destinations, each the entry sent
  const d3 = byKey[ib.linkKey(SENT[2])!], d4 = byKey[ib.linkKey(SENT[3])!]
  assert.equal(d3.trimId, 'trim-s-three')
  assert.equal(e.trims.find((t: any) => t.id === d3.trimId).url, SENT[2])
  assert.equal(e.trims.find((t: any) => t.id === d4.trimId).url, SENT[3])
  assert.notEqual(d3.trimId, d4.trimId)
  // every receipt resolves in the rendered edition, and the state says the same
  for (const r of pv.inbox) {
    if (r.where === 'story') assert.ok(e.stories.some((s: any) => s.id === r.storyId))
    if (r.where === 'cut') assert.ok(e.trims.some((t: any) => t.id === r.trimId), r.key)
  }
  const st = ib.inboxState()
  for (const u of SENT) assert.equal(st.links[u].status, 'read', u)
  assert.equal((st.links[SENT[0]] as any).trimId, att.trimId)

  // the same day's edition replaced: a link that moved is where the new edition put it
  const again = makeCtx({ now: new Date('2026-12-06T04:30:00Z'), dry: false, writer: new FakeWriter(6) })
  stages(again, false)
  // a legacy extracted-links field that is not JSON costs nothing (P2): one row, an empty list
  db.prepare("UPDATE texts SET links = '{not json' WHERE item_id = ?").run(idOf(SENT[0]))
  publishStage(again)
  const second = live()
  const sec2 = second.pv.inbox.find((r: any) => r.key === ib.linkKey(SENT[1])!)
  assert.equal(sec2.where, 'cut')
  assert.ok(second.e.trims.some((t: any) => t.id === sec2.trimId && t.url === SENT[1]))
  assert.deepEqual({ where: (ib.inboxState().links[SENT[1]] as any).where, trimId: (ib.inboxState().links[SENT[1]] as any).trimId }, { where: 'cut', trimId: sec2.trimId })
})

test('decision 4 / finding 7: the tick on an already-published date replays the live receipts under the lock', () => {
  // a run that died after its switch: the database never heard where the links ended
  db.exec("UPDATE inbox_keys SET status = 'pending', edition = NULL, where_ = NULL, story_id = NULL, trim_id = NULL, rest_id = NULL")
  assert.equal(ib.inboxState().links[SENT[0]].status, 'waiting')
  const m = readManifest()!
  const r = spawnSync(process.execPath, [TICK, `--now=${m.date}T05:00:00+05:00`], { cwd: ROOT, env: { ...process.env, STET_CONFIG_DIR: CONF_EMPTY, STET_LIVE_DATA_DIR: join(DATA, 'not-live'), GH_TOKEN: 'unused' }, encoding: 'utf8', timeout: 60000 })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /already published/)
  const st = JSON.parse(readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8'))
  for (const u of SENT) assert.equal(st.links[u].status, 'read', u)
  assert.equal(st.links[SENT[1]].where, 'cut')
})

// ---------- media from ordinary feeds (decision 5; P1 identity, P1 hour, P2 bad row, P2 unread/lastmod) ----------
const media = await import('../src/media.ts')
const { XSession } = await import('../src/x.ts')
const FEED: any = { id: 'some-feed', name: 'Some feed', type: 'feed', method: 'rss', url: 'https://feed.example.org/rss', kind: 'blog', org: 'Example' }
const MNOW = new Date('2026-12-06T04:00:00Z')
const MWIN = { from: new Date('2026-12-04T04:00:00Z'), to: MNOW }
const fx = (id: string, handle: string, text: string) => JSON.stringify({ code: 200, status: { id, text, author: { screen_name: handle, name: handle }, created_at: 'Fri Dec 04 19:21:03 +0000 2026', raw_text: { facets: [] } } })
const feedItem = (id: string, url: string, o: any = {}) => ({ id, sourceId: FEED.id, title: `Entry ${id}`, url, canonicalUrl: url, published: '2026-12-05T10:00:00.000Z', datePrecision: 'time', summaryText: 'The feed copy.', contentText: 'The feed copy.', inlineIsPrimary: true, links: [], contentHash: id, ...o })

test('P2: a malformed character reference in one post costs nothing to the other post of the feed', async () => {
  const items = [feedItem('f:1', 'https://x.com/a/status/2128932614069445001'), feedItem('f:2', 'https://x.com/b/status/2128932614069445002')]
  const postGet = async (u: string) => (u.includes('445001') ? { status: 200, body: fx('2128932614069445001', 'a', 'Bad reference &#99999999; in this post, which is long enough.') } : { status: 200, body: fx('2128932614069445002', 'b', 'A healthy post with words of its own, long enough.') })
  const out = await media.routeMedia(items as any, FEED, MNOW, { postGet, session: new XSession(), pauseMs: 0, window: MWIN })
  assert.equal(out.length, 2)
  for (const it of out) {
    assert.equal(it.meta?.kind, 'post', it.id)
    assert.equal(it.meta?.evidence, 'full', `${it.id} was read`)
    assert.ok(String(it.contentText ?? '').length > 20, `${it.id} has its text`)
  }
})

test('P1 identity: a feed post keeps its feed id whether X answered or not; an unread post is "unread", with its own cut reason', async () => {
  const it = feedItem('feed-entry-7', 'https://x.com/c/status/2128932614069445003')
  const failed = await media.routeMedia([it] as any, FEED, MNOW, { postGet: async () => ({ status: 503, body: '' }), session: new XSession(), pauseMs: 0, window: MWIN })
  // the next day X answers
  const TOMORROW = new Date(MNOW.getTime() + 86400e3)
  const read = await media.routeMedia([it] as any, FEED, TOMORROW, { postGet: async () => ({ status: 200, body: fx('2128932614069445003', 'c', 'The post itself, read whole this time, with enough words.') }), session: new XSession(), pauseMs: 0, window: { from: MWIN.from, to: TOMORROW } })
  assert.equal(failed[0].id, 'feed-entry-7')
  assert.equal(read[0].id, 'feed-entry-7')
  assert.equal(failed[0].meta?.unread, true)
  assert.equal(failed[0].contentText, undefined, "the feed's copy never stands in for the post")
  assert.equal(read[0].meta?.evidence, 'full')
  // stored, an unread post is cut as unread, not "not transcribed"
  const ctx = makeCtx({ now: MNOW, dry: true, writer: new FakeWriter(6) })
  db.prepare('INSERT OR IGNORE INTO sources (id) VALUES (?)').run('x-ainews')
  storeSource(ctx, { id: 'x-ainews', type: 'feed', method: 'rss', ok: true, itemCount: 1, newestDate: null, ms: 0, items: [{ ...failed[0], id: 'x-ainews:unread', sourceId: 'x-ainews' }], extra: { emptyOk: true } } as any)
  const { factCut } = await import('../src/stages/edit.ts')
  assert.equal(factCut({ storyId: 's', primary: 'x-ainews:unread', members: ['x-ainews:unread'], attached: [], listing: true } as any), 'post-unread')
})

test('P2 lastmod: a sitemap video dated only by lastmod keeps that precision after its listing is read', async () => {
  const it = feedItem('sm:1', 'https://www.youtube.com/watch?v=bbbbbbbbbbb', { datePrecision: 'lastmod' })
  const out = await media.routeMedia([it] as any, FEED, MNOW, { get: async () => ({ status: 200, body: JSON.stringify({ title: 'A talk', author_name: 'Chan' }) }), budget: new media.ListingBudget(), window: MWIN })
  assert.equal(out[0].meta?.kind, 'video')
  assert.equal(out[0].datePrecision, 'lastmod')
})

test('P1 hour: 240 old and new watch URLs: the window first, at most 40 listing reads, 4 at a time, cached; the rest wait for the next run', async () => {
  db.exec("DELETE FROM kv WHERE key LIKE 'listing:%'")
  const vid = (i: number) => `v${String(i).padStart(10, '0')}`
  // 200 in the window, 40 long before it
  const items = Array.from({ length: 240 }, (_, i) => feedItem(`yt:${i}`, `https://www.youtube.com/watch?v=${vid(i)}`, { published: i < 200 ? '2026-12-05T10:00:00.000Z' : '2026-10-01T10:00:00.000Z' }))
  let reads = 0, active = 0, peak = 0
  const get = async (u: string) => {
    reads++
    active++
    peak = Math.max(peak, active)
    await new Promise((r) => setTimeout(r, 5))
    active--
    const v = new URL(decodeURIComponent(new URL(u).searchParams.get('url')!)).searchParams.get('v')
    return { status: 200, body: JSON.stringify({ title: `Talk ${v}`, author_name: 'Chan' }) }
  }
  const run1 = await media.routeMedia(items as any, FEED, MNOW, { get, budget: new media.ListingBudget(), window: MWIN })
  assert.equal(reads, 40)
  assert.ok(peak <= 4, `peak ${peak}`)
  assert.equal(run1.length, 240, 'every entry is still listed')
  assert.equal(run1.filter((x) => x.meta?.kind === 'video' && x.title.startsWith('Talk')).length, 40)
  assert.ok(run1.slice(200).every((x) => !x.title.startsWith('Talk')), 'entries outside the window are never read')
  // the next run: the 40 read are cached, the next 40 are read
  const run2 = await media.routeMedia(items as any, FEED, MNOW, { get, budget: new media.ListingBudget(), window: MWIN })
  assert.equal(reads, 80)
  assert.equal(run2.filter((x) => x.title.startsWith('Talk')).length, 80)
  assert.equal(media.LISTING_TIMEOUT_MS, 10_000)
})

// ---------- the post cache and old formats (P1 wrong words, decision 1) ----------
test('P1 cache: a cached answer under one post id that holds only another post is not used; the post is read again', async () => {
  const { getPosts } = await import('../src/x.ts')
  const A = '2128932614069446001', B = '2128932614069446002'
  db.prepare("INSERT OR REPLACE INTO x_posts (id, ok, json, route, fetched_at) VALUES (?, 1, ?, 'fx', '2026-12-06T03:00:00.000Z')").run(A, JSON.stringify({ id: B, headId: B, handle: 'bob', url: `https://x.com/bob/status/${B}`, createdAt: '2026-12-05T02:00:00.000Z', posts: [{ id: B, text: "Bob's words" }] }))
  let reads = 0
  const got = await getPosts([{ id: A, handle: 'alice' }], MNOW, { get: async (u: string) => (reads++, { status: 200, body: fx(A, 'alice', 'Alice wrote these words herself, long enough to read.') }), session: new XSession(), pauseMs: 0 })
  assert.equal(reads, 1, 'read again')
  assert.equal(got.posts[0].id, A)
  assert.ok(!JSON.stringify(got.posts[0]).includes("Bob's words"))
})

test('decision 1: a format change drops old post rows and extracted texts, and requeues every sent link no published edition placed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stet-formats-'))
  mkdirSync(join(dir, 'editions', 'archive'), { recursive: true })
  // a published edition whose provenance placed one link
  writeFileSync(join(dir, 'editions', 'archive', 'p.json'), JSON.stringify({ inbox: [{ key: 'url:https://blog.example.org/placed', itemId: 'inbox:placed', where: 'story', storyId: 's1' }] }))
  writeFileSync(join(dir, 'editions', 'manifest.json'), JSON.stringify({ date: '2026-12-06', edition: { file: 'archive/e.json', sha256: 'a'.repeat(64) }, provenance: { file: 'archive/p.json' }, previous: [] }))
  const old = new DatabaseSync(join(dir, 'stet.db'))
  old.close()
  // the first open makes the current schema; then the old state is put back as an old version had it
  const script = (body: string) => spawnSync(process.execPath, ['-e', `import('./src/db.ts').then(({ openDb }) => { const d = openDb(); ${body} })`], { cwd: ROOT, env: { ...process.env, STET_DATA_DIR: dir }, encoding: 'utf8' })
  let r = script(`
    d.exec("UPDATE kv SET value = '1' WHERE key LIKE 'format:%'")
    d.exec("CREATE TABLE IF NOT EXISTS inbox (url TEXT PRIMARY KEY, added_at TEXT, status TEXT, item_id TEXT, error TEXT, edition TEXT, processed_at TEXT)")
    const ins = d.prepare("INSERT INTO items (id, source_id, title, url, canonical_url, first_seen, last_seen, links, inline_is_primary, prerelease, position, content_text, meta) VALUES (?, ?, 't', ?, ?, 'x', 'x', '[]', 1, 0, 0, ?, ?)")
    ins.run('inbox:alice', 'inbox', 'https://x.com/alice/status/2128932614069446003', 'https://x.com/alice/status/2128932614069446003', 'Hi. ' + "Bob's long quoted words. ".repeat(20), JSON.stringify({ kind: 'post', by: '@alice', evidence: 'full' }))
    ins.run('feed:as-article', 'openai-news', 'https://x.com/carol/status/2128932614069446004', 'https://x.com/carol/status/2128932614069446004', 'the feed copy', JSON.stringify({ kind: 'blog' }))
    ins.run('blog:1', 'openai-news', 'https://openai.com/a', 'https://openai.com/a', 'An article.', null)
    // sent articles an older version read: one a published edition placed, one it never did (the
    // live case: the old row stayed beside the new read of the same link, two candidates for one link)
    ins.run('inbox:placed', 'inbox', 'https://blog.example.org/placed', 'https://blog.example.org/placed', 'Placed.', JSON.stringify({ kind: 'blog', sentByYou: true }))
    ins.run('inbox:old-lost', 'inbox', 'https://blog.example.org/lost', 'https://blog.example.org/lost', 'Old read.', JSON.stringify({ kind: 'blog', name: 'blog.example.org', sentByYou: true }))
    d.exec("INSERT INTO texts (item_id, url, ok, method, chars, evidence, content_hash, links, fetched_at) VALUES ('blog:1', 'https://openai.com/a', 1, 'readability', 10, 'full', 'h', '[]', 'x'), ('inbox:alice', 'https://x.com/alice/status/2128932614069446003', 1, 'x', 10, 'full', 'h', '[]', 'x')")
    d.exec("INSERT INTO x_posts (id, ok, json, fetched_at) VALUES ('2128932614069446003', 1, '{}', 'x')")
    d.exec("INSERT OR REPLACE INTO inbox_keys (key, status, item_id) VALUES ('url:https://blog.example.org/placed', 'done', 'inbox:placed'), ('url:https://blog.example.org/lost', 'done', NULL), ('x:2128932614069446003', 'pending', 'inbox:alice')")
    d.exec("INSERT INTO inbox_links (url, key, added_at, line_offset) VALUES ('https://blog.example.org/lost', 'url:https://blog.example.org/lost', 'x', 0)")
    d.exec("INSERT OR REPLACE INTO kv (key, value, at) VALUES ('inbox:offset', '999', 'x')")
  `)
  assert.equal(r.status, 0, r.stderr)
  // the next open, by a newer version
  r = script(`console.log(JSON.stringify({
    items: d.prepare('SELECT id FROM items ORDER BY id').all().map((x) => x.id),
    texts: d.prepare('SELECT COUNT(*) AS n FROM texts').get().n,
    posts: d.prepare('SELECT COUNT(*) AS n FROM x_posts').get().n,
    keys: d.prepare('SELECT key, status FROM inbox_keys ORDER BY key').all().map((x) => [x.key, x.status]),
    links: d.prepare('SELECT COUNT(*) AS n FROM inbox_links').get().n,
    offset: d.prepare("SELECT value FROM kv WHERE key = 'inbox:offset'").get() ?? null,
    oldTable: d.prepare("SELECT name FROM sqlite_master WHERE name = 'inbox'").get() ?? null,
  }))`)
  assert.equal(r.status, 0, r.stderr)
  const got = JSON.parse(r.stdout.trim())
  assert.deepEqual(got.items, ['blog:1', 'inbox:placed'], "the sent post with Bob's words, the feed's article copy of a post and the old read of an unplaced link are gone, to be read again")
  assert.equal(got.texts, 0, 'every extracted text is read again in the new format')
  assert.equal(got.posts, 0)
  assert.deepEqual(got.keys, [['url:https://blog.example.org/placed', 'done']], 'only what a published edition placed stays read; the rest is read from the file again')
  assert.equal(got.links, 0)
  assert.equal(got.offset, null, 'the file is scanned from its start')
  assert.equal(got.oldTable, null)
})

// ---------- model input: evidence selection and the resumed primary (P2, finding 4) ----------
test('P2 evidence: an ineligible listing never takes the version a good release text needs; a quote that does not fit is not given; a resumed run\'s primary is judged on its body', async () => {
  const { buildTexts, BindingError, OTHER_CAP, PRIMARY_CAP } = await import('../src/story.ts')
  const { storeBody } = await import('../src/texts.ts')
  const ctx: any = makeCtx({ now: MNOW, dry: true, writer: new FakeWriter(6) })
  const ins = db.prepare("INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, first_seen, last_seen, links, inline_is_primary, prerelease, position, content_text, meta, product, version) VALUES (?, ?, ?, ?, ?, 'x', 'x', '[]', 1, 0, 0, ?, ?, ?, ?)")
  const text = (id: string, url: string, body: string, evidence = 'full') => {
    const b = storeBody(body)
    db.prepare("INSERT OR REPLACE INTO texts (item_id, url, ok, method, chars, file, digest, evidence, content_hash, links, fetched_at) VALUES (?, ?, 1, 'readability', ?, ?, ?, ?, 'h', '[]', 'x')").run(id, url, body.length, b.file, b.digest, evidence)
    return b
  }
  // 1. the primary, a video listing of release 1.2.0, and the 1.2.0 release notes
  ins.run('ev:p', 'openai-news', 'Widget 1.2.0', 'https://openai.com/w', 'https://openai.com/w', 'x', null, null, null)
  const pb = text('ev:p', 'https://openai.com/w', 'Widget 1.2.0 adds a planner. '.repeat(30))
  ins.run('ev:v', 'openai-news', 'Widget 1.2.0 video', 'https://www.youtube.com/watch?v=ccccccccccc', 'https://youtube.com/watch?v=ccccccccccc', 'x', JSON.stringify({ kind: 'video', evidence: 'listing' }), 'widget', '1.2.0')
  text('ev:v', 'https://www.youtube.com/watch?v=ccccccccccc', 'A video about Widget 1.2.0. '.repeat(20), 'listing')
  ins.run('ev:r', 'openai-news', 'Widget 1.2.0 release', 'https://github.com/acme/widget/releases/tag/1.2.0', 'https://github.com/acme/widget/releases/tag/1.2.0', 'x', null, 'widget', '1.2.0')
  text('ev:r', 'https://github.com/acme/widget/releases/tag/1.2.0', 'Release notes of Widget 1.2.0 with the planner flags. '.repeat(20))
  const bind = (b: any, chars: number) => ({ itemId: 'ev:p', url: 'https://openai.com/w', method: 'readability', digest: b.digest, file: b.file, evidence: 'full', chars })
  const c1: any = { storyId: 'ev', primary: 'ev:p', members: ['ev:p', 'ev:v', 'ev:r'], attached: [], versions: [], signals: {}, binding: bind(pb, 900) }
  assert.ok(buildTexts(c1, ctx).some((t) => t.itemId === 'ev:r'), 'the release notes are given')
  // 2. a quoted post of 5,000 characters with 2,900 left in the budget: not given
  const fill = (k: number) => {
    ins.run(`ev:f${k}`, 'openai-news', `Filler ${k}`, `https://openai.com/f${k}`, `https://openai.com/f${k}`, 'x', null, null, null)
    text(`ev:f${k}`, `https://openai.com/f${k}`, `Filler text ${k} about other things entirely. `.repeat(200))
  }
  ;[1, 2, 3].forEach(fill)
  const big = storeBody('Primary words about the planner and nothing else. '.repeat(480).slice(0, PRIMARY_CAP))
  db.prepare("UPDATE texts SET file = ?, digest = ?, chars = ? WHERE item_id = 'ev:p'").run(big.file, big.digest, PRIMARY_CAP)
  ins.run('ev:q', 'x-ainews', 'A post', 'https://x.com/dan/status/2128932614069446010', 'https://x.com/dan/status/2128932614069446010', 'Worth reading.', JSON.stringify({ kind: 'post', by: '@dan', evidence: 'full', quoted: { by: '@eve', name: 'Eve', url: 'https://x.com/eve/status/2128932614069446011', text: 'Eve says. '.repeat(500), evidence: 'full' } }), null, null)
  text('ev:q', 'https://x.com/dan/status/2128932614069446010', 'Worth reading, says Dan about the planner release today.')
  const c2: any = { ...c1, members: ['ev:p', 'ev:f1', 'ev:f2', 'ev:f3', 'ev:q'], binding: bind(big, PRIMARY_CAP) }
  const t2 = buildTexts(c2, ctx)
  const total = t2.reduce((n, t) => n + t.chars, 0)
  assert.ok(!t2.some((t) => t.role === 'quoted post'), `the quote does not fit (${total} characters given before it)`)
  assert.ok(OTHER_CAP === 6000)
  // 3. a resumed run whose saved binding says 900 characters for a whole thread of 24,001
  const thread = storeBody('A thread that goes on. '.repeat(1100).slice(0, PRIMARY_CAP + 1))
  ins.run('ev:t', 'x-ainews', 'A thread', 'https://x.com/fay/status/2128932614069446012', 'https://x.com/fay/status/2128932614069446012', 'x', JSON.stringify({ kind: 'thread', by: '@fay', evidence: 'full' }), null, null)
  const c3: any = { storyId: 'ev3', primary: 'ev:t', members: ['ev:t'], attached: [], versions: [], signals: {}, binding: { itemId: 'ev:t', url: 'https://x.com/fay/status/2128932614069446012', method: 'x-post', digest: thread.digest, file: thread.file, evidence: 'full', chars: 900 } }
  assert.throws(() => buildTexts(c3, ctx), BindingError)
})

// ---------- the rest of P2/P3 ----------
test('P2 drafts: a draft release in the window is never counted, labelled or listed in the edition\'s noise', async () => {
  const { noiseStage } = await import('../src/stages/noise.ts')
  const ctx: any = makeCtx({ now: MNOW, dry: true, writer: new FakeWriter(6) })
  const w = (id: string, noise: string | null) => ({ id, source_id: 'gh-openai-codex', canonical_url: `https://github.com/openai/codex/releases/tag/${id}`, noise })
  saveStage(ctx, 'fetch', { sources: [{ id: 'gh-openai-codex', ok: true, items: 3, newItems: 0, invalid: 0, ms: 1, capped: false }], window: [w('rust-v1', null), w('rust-v2-alpha', 'prerelease-tag'), w('secret-draft', 'draft')], ok: 1, failed: 0, items: 3, newItems: 0, requests: 1, notModified: 0 })
  ctx.reads = {}
  const out = noiseStage(ctx).out
  assert.equal(out.itemsSeen, 2)
  assert.equal(out.routine, 1)
  assert.ok(!out.noise.some((n) => /draft/i.test(n.label)), JSON.stringify(out.noise))
  assert.ok(!out.window.some((x) => x.id === 'secret-draft'))
})

test('P3 rest: a stable 1.2.0 and a later noisy subpackage row of the same version: the title, link and date come from the stable row', async () => {
  const { buildRest } = await import('../src/rest.ts')
  const src: any = { id: 'gh-acme', name: 'acme releases', kind: 'release', method: 'github-atom', org: 'Acme', productName: 'acme' }
  const row = (id: string, url: string, published: string, noise: string | null): any => ({ id, source_id: 'gh-acme', title: id, url, canonical_url: url, published, date_precision: 'time', product: 'acme', version: '1.2.0', noise, prerelease: 0, meta: null, links: '[]' })
  const rows = [row('stable', 'https://github.com/acme/acme/releases/tag/v1.2.0', '2026-12-05T08:00:00Z', null), row('sub', 'https://github.com/acme/acme/releases/tag/sub-v1.2.0', '2026-12-05T10:00:00Z', 'non-main-package')]
  const rest = buildRest(rows, new Map([['gh-acme', src]]), new Map())
  const item = rest.flatMap((s) => s.items).find((i) => /1\.2\.0/.test(i.title))!
  assert.equal(item.url, 'https://github.com/acme/acme/releases/tag/v1.2.0')
})

test('finding 13: a YouTube search page is not a channel', async () => {
  const { addedSource } = await import('../src/config.ts')
  const a = (url: string) => addedSource({ id: 'user-yt', name: 'YT', type: 'youtube', url, addedAt: '2026-12-06T00:00:00Z' } as any)
  assert.deepEqual(a('https://www.youtube.com/results?search_query=claude'), { error: 'bad-url' })
  assert.deepEqual(a('https://www.youtube.com/watch?v=aaaaaaaaaaa'), { error: 'bad-url' })
  assert.ok('source' in a('https://www.youtube.com/@AnthropicAI'))
  assert.ok('source' in a('https://www.youtube.com/channel/UCrDwWp7EBBv4NwvScIpBDOA'))
})
