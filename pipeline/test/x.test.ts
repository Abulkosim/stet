// Posts on X through the links path (src/x.ts): the AI News feed, the three routes with their
// fallbacks and backoff, the cache by post id, the per-run cap, and the network boundary.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import dns from 'node:dns'

const DATA = mkdtempSync(join(tmpdir(), 'stet-x-'))
process.env.STET_DATA_DIR = DATA
const x = await import('../src/x.ts')
const { canonicalUrl } = await import('../src/util.ts')
const { testHooks } = await import('../src/net.ts')
const { openDb } = await import('../src/db.ts')

const NOW = new Date('2026-12-06T04:00:00Z')
// an X id made at a given time (ids carry their own time)
const idAt = (iso: string, n = 0) => String(((BigInt(Date.parse(iso)) - 1288834974657n) << 22n) + BigInt(n))

const fx = (id: string, handle: string, text: string, o: any = {}) => ({
  code: 200,
  status: { id, text, author: { screen_name: handle, name: `${handle} Name` }, created_at: 'Fri Dec 04 19:21:03 +0000 2026', created_timestamp: 1796412063, raw_text: { facets: o.facets ?? [] }, quote: o.quote, replying_to: o.replying_to ?? null },
  thread: o.thread,
})

test('X status links: every form of the link is one post', () => {
  assert.deepEqual(x.parseStatusUrl('https://x.com/AnthropicAI/status/2128932614069444731/photo/1?utm_source=a'), { id: '2128932614069444731', handle: 'AnthropicAI' })
  assert.deepEqual(x.parseStatusUrl('https://twitter.com/i/web/status/2128932614069444731'), { id: '2128932614069444731', handle: null })
  assert.equal(x.parseStatusUrl('https://x.com/AnthropicAI'), null)
  assert.equal(x.parseStatusUrl('https://example.com/a/status/2128932614069444731'), null)
  const forms = ['https://x.com/AnthropicAI/status/2128932614069444731', 'https://twitter.com/anthropicai/status/2128932614069444731/photo/1', 'https://mobile.twitter.com/i/status/2128932614069444731?s=20']
  assert.deepEqual(new Set(forms.map((f) => canonicalUrl(f))), new Set(['https://x.com/i/status/2128932614069444731']))
  assert.equal(new Date(x.snowflakeTime('2128932614069444731')!).toISOString().slice(0, 16), '2026-12-04T19:21')
})

test('AI News: post links of the issues in the window only, newest issue first, each post once', () => {
  const a = idAt('2026-12-05T01:00:00Z'), b = idAt('2026-12-04T12:00:00Z'), c = idAt('2026-12-01T00:00:00Z')
  const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>AI News</title>
  <item><title>old</title><link>https://latent.space/p/old</link><pubDate>Tue, 01 Dec 2026 02:00:00 GMT</pubDate><content:encoded><![CDATA[<a href="https://x.com/old/status/${c}">x</a>]]></content:encoded></item>
  <item><title>yesterday</title><link>https://latent.space/p/y</link><pubDate>Fri, 04 Dec 2026 13:00:00 GMT</pubDate><content:encoded><![CDATA[<a href="https://x.com/bbb/status/${b}?utm_source=latent.space&amp;x=1">b</a> <a href="https://x.com/aaa/status/${a}/photo/1">a again</a>]]></content:encoded></item>
  <item><title>today</title><link>https://latent.space/p/t</link><pubDate>Sat, 05 Dec 2026 02:00:00 GMT</pubDate><content:encoded><![CDATA[<a href="https://x.com/aaa/status/${a}">a</a> <a href="https://x.com/aaa">profile</a>]]></content:encoded></item>
  </channel></rss>`
  const r = x.postIdsFromAiNews(xml, { from: new Date('2026-12-04T04:00:00Z'), to: NOW })
  assert.equal(r.issues, 2)
  assert.deepEqual(r.ids, [{ id: a, handle: 'aaa' }, { id: b, handle: 'bbb' }])
})

test('FxTwitter: the self-thread in order, its head as the post, links expanded, the quoted post kept', () => {
  const j = fx('30000', 'dev', 'third', {
    thread: [
      { id: '30000', text: 'third', author: { screen_name: 'dev' } },
      { id: '10000', text: 'first https://blog.example.com/post', author: { screen_name: 'dev' }, raw_text: { facets: [{ type: 'url', replacement: 'https://blog.example.com/post' }, { type: 'media', replacement: 'https://x.com/dev/status/10000/photo/1' }] }, created_at: 'Fri Dec 04 10:00:00 +0000 2026' },
      { id: '20000', text: 'second', author: { screen_name: 'dev' } },
      { id: '25000', text: 'a reply from someone else', author: { screen_name: 'other' } },
    ],
    quote: { id: '50000', text: 'quoted words', author: { screen_name: 'q' } },
  })
  const p = x.parseFx(j, '30000')!
  assert.equal(p.headId, '10000')
  assert.equal(p.url, 'https://x.com/dev/status/10000')
  assert.deepEqual(p.posts.map((t) => t.id), ['10000', '20000', '30000'])
  assert.deepEqual(p.links, ['https://blog.example.com/post', 'https://x.com/q/status/50000'])
  assert.equal(p.quoted?.handle, 'q')
  assert.equal(p.evidence, 'full')
  const it = x.postToItem(p, { id: 'x-ainews', name: 'AI News posts', type: 'x-links', method: 'x-links', url: 'https://latent.space/feeds/news.xml', kind: 'post', org: 'X' } as any)
  assert.equal(it.meta?.kind, 'thread')
  assert.equal(it.meta?.by, '@dev')
  assert.equal(it.canonicalUrl, 'https://x.com/i/status/10000')
  assert.equal(it.contentText, 'first https://blog.example.com/post\n\nsecond\n\nthird')
  assert.equal(it.meta?.quoted?.text, 'quoted words')
  assert.equal(it.inlineIsPrimary, true)
  assert.equal(x.parseFx({ code: 404, message: 'NOT_FOUND' }, '1'), null)
})

test('the embed endpoint cuts long posts: its text is partial; vxTwitter is full', () => {
  const e = x.parseEmbed({ __typename: 'Tweet', id_str: '123456', text: 'Long post that goes on and on https://t.co/abc', created_at: '2026-12-04T10:00:00.000Z', user: { screen_name: 'dev', name: 'Dev' }, note_tweet: { id: 'n' }, entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://docs.example.com/x' }] } }, '123456')!
  assert.equal(e.evidence, 'partial')
  assert.match(e.posts[0].text, /docs\.example\.com/)
  assert.deepEqual(e.links, ['https://docs.example.com/x'])
  const short = x.parseEmbed({ id_str: '123457', text: 'Short post.', created_at: '2026-12-04T10:00:00.000Z', user: { screen_name: 'dev', name: 'Dev' }, entities: {} }, '123457')!
  assert.equal(short.evidence, 'full')
  assert.equal(x.parseEmbed({ __typename: 'TweetTombstone' }, '1'), null)
  const v = x.parseVx({ tweetID: '123458', text: 'All of it.', user_screen_name: 'dev', user_name: 'Dev', date_epoch: 1796412063 }, '123458')!
  assert.equal(v.evidence, 'full')
  assert.equal(v.route, 'vxtwitter')
})

test('routes: FxTwitter first; a 429 rests it and the post falls through to vxTwitter, then the embed endpoint', async () => {
  const asked: string[] = []
  let t = 0
  const state = new x.RouteState(() => t)
  const get: x.Getter = async (url) => {
    asked.push(new URL(url).hostname)
    if (url.includes('fxtwitter')) return { status: 429, body: '', retryAfter: 60 }
    if (url.includes('vxtwitter')) return { status: 500, body: '' }
    return { status: 200, body: JSON.stringify({ id_str: '123456', text: 'hi there', created_at: '2026-12-04T10:00:00.000Z', user: { screen_name: 'dev', name: 'Dev' }, entities: {} }) }
  }
  const r = await x.fetchPost('123456', 'dev', get, state)
  assert.ok('post' in r && r.post.route === 'embed')
  assert.deepEqual(asked, ['api.fxtwitter.com', 'api.vxtwitter.com', 'cdn.syndication.twimg.com'])
  // both rested: the next post goes straight to the embed endpoint, without hammering the others
  asked.length = 0
  await x.fetchPost('123457', 'dev', get, state)
  assert.deepEqual(asked, ['cdn.syndication.twimg.com'])
  assert.equal(state.stats.fxtwitter.skipped, 1)
  // the pause honours Retry-After and grows; after it, FxTwitter is asked again
  t += 61_000
  asked.length = 0
  await x.fetchPost('123458', 'dev', get, state)
  assert.equal(asked[0], 'api.fxtwitter.com')
  assert.ok(state.pause.fxtwitter > 15000)
  // every route failing gives the last code, and nothing is thrown
  const none = await x.fetchPost('123459', 'dev', async () => ({ status: 404, body: '' }), new x.RouteState())
  assert.deepEqual(none, { error: 'http-404' })
})

test('posts are cached by id forever; at most `cap` are fetched in a run, 4 at a time; a thread is one post', async () => {
  openDb()
  let inFlight = 0, most = 0, calls = 0
  const get: x.Getter = async (url) => {
    calls++
    inFlight++
    most = Math.max(most, inFlight)
    await new Promise((r) => setTimeout(r, 5))
    inFlight--
    const id = url.match(/thread\/(\d+)/)![1]
    // ids 90000 and 90001 are one self-thread
    const thread = id === '90000' || id === '90001' ? [{ id: '90000', text: 'one', author: { screen_name: 'dev' } }, { id: '90001', text: 'two', author: { screen_name: 'dev' } }] : undefined
    return { status: 200, body: JSON.stringify(fx(id, 'dev', `post ${id}`, { thread })) }
  }
  const ids = Array.from({ length: 10 }, (_, i) => ({ id: String(90000 + i), handle: 'dev' }))
  const r1 = await x.getPosts(ids, NOW, { get, cap: 8, pauseMs: 0 })
  assert.equal(r1.fetched, 8)
  assert.equal(r1.deferred, 2)
  assert.ok(most <= 4, `at most 4 in flight, saw ${most}`)
  assert.equal(r1.posts.length, 7) // 8 fetched, two of them one thread
  calls = 0
  const r2 = await x.getPosts(ids, new Date(NOW.getTime() + 30 * 86400e3), { get, cap: 8, pauseMs: 0 })
  assert.equal(calls, 2, 'only the two deferred are fetched; the rest come from the cache')
  assert.equal(r2.cached, 8)
  // a failure is not kept forever: retried after 12 hours, not before
  const fail: x.Getter = async () => ({ status: 404, body: '' })
  await x.getPosts([{ id: '77777', handle: 'dev' }], NOW, { get: fail, pauseMs: 0 })
  calls = 0
  const again = await x.getPosts([{ id: '77777', handle: 'dev' }], new Date(NOW.getTime() + 3600e3), { get, pauseMs: 0 })
  assert.equal(calls, 0)
  assert.equal(again.failed[0].error, 'http-404')
  const later = await x.getPosts([{ id: '77777', handle: 'dev' }], new Date(NOW.getTime() + 13 * 3600e3), { get, pauseMs: 0 })
  assert.equal(later.posts.length, 1)
})

test('the AI News source: posts made in the window become items; a quiet day is not a failure', async () => {
  const inWin = idAt('2026-12-05T00:00:00Z', 1), old = idAt('2026-12-01T00:00:00Z', 1)
  const xml = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>t</title><item><title>i</title><link>https://latent.space/p/i</link><pubDate>Sat, 05 Dec 2026 02:00:00 GMT</pubDate><content:encoded><![CDATA[<a href="https://x.com/dev/status/${inWin}">a</a> <a href="https://x.com/dev/status/${old}">old</a>]]></content:encoded></item></channel></rss>`
  const src: any = { id: 'x-ainews', name: 'Posts on X (AI News)', type: 'x-links', method: 'x-links', url: 'https://latent.space/feeds/news.xml', kind: 'post', org: 'X' }
  const asked: string[] = []
  const r = await x.fetchXLinks(src, { window: { from: new Date('2026-12-04T04:00:00Z'), to: NOW }, now: NOW }, {
    feed: async () => ({ status: 200, body: xml }),
    get: async (u) => (asked.push(u), { status: 200, body: JSON.stringify(fx(inWin, 'dev', 'A post in the window.')) }),
    pauseMs: 0,
  })
  assert.equal(r.ok, true)
  assert.equal(r.items.length, 1)
  assert.equal(asked.length, 1, 'the post made before the window is not fetched')
  assert.equal(r.items[0].id, `x-ainews:x${inWin}`)
  const quiet = await x.fetchXLinks(src, { window: { from: new Date('2026-12-06T00:00:00Z'), to: NOW }, now: NOW }, { feed: async () => ({ status: 200, body: xml }), get: async () => ({ error: 'unused' }) })
  assert.equal(quiet.ok, true)
  assert.equal(quiet.items.length, 0)
  const down = await x.fetchXLinks(src, { window: { from: new Date('2026-12-04T04:00:00Z'), to: NOW }, now: NOW }, { feed: async () => ({ status: 503, body: '' }) })
  assert.equal(down.ok, false)
})

// ---------- the boundary ----------
function serve(handler: (req: any, res: any) => void): Promise<{ url: string; server: Server; seen: any[] }> {
  const seen: any[] = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    handler(req, res)
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(server.address() as any).port}`, server, seen })))
}

test('boundary: the post routes go through net.ts: a private address is refused, by IP or by name', async () => {
  const s = await serve((_q, res) => res.end('{}'))
  try {
    assert.deepEqual(await x.netGetter(`${s.url}/2/thread/1`), { error: 'blocked-address' })
    const lookup = mock.method(dns, 'lookup', (_h: string, _o: any, cb: any) => cb(null, [{ address: '10.0.0.7', family: 4 }]))
    try {
      assert.deepEqual(await x.netGetter('https://api.fxtwitter.com/2/thread/2128932614069444731'), { error: 'blocked-address' })
    } finally {
      lookup.mock.restore()
    }
    assert.equal(s.seen.length, 0)
  } finally {
    s.server.closeAllConnections(); s.server.close()
  }
})

test('boundary: a post request carries the generic User-Agent and nothing personal; a redirect to a private address is refused', async () => {
  testHooks.allowLoopback = true
  const s = await serve((req, res) => {
    if (req.url === '/hop') return res.writeHead(302, { location: 'http://169.254.169.254/latest' }).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  })
  try {
    const r = await x.netGetter(`${s.url}/2/thread/1`)
    assert.ok('status' in r && r.status === 200)
    const h = s.seen[0].headers
    assert.equal(h['user-agent'], 'stet/0.1')
    assert.equal(h.cookie, undefined)
    assert.equal(h.authorization, undefined)
    assert.deepEqual(await x.netGetter(`${s.url}/hop`), { error: 'blocked-address' })
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

// ---------- review 2026-12-06 ----------

// finding 5: the quoted post is someone else's words: kept apart, with its own author and permalink
test('a quoted post is kept apart from the author\'s own words, with its own handle and permalink', () => {
  const long = 'Bob explains the whole release in detail. '.repeat(10)
  const p = x.parseFx(fx('40000', 'alice', 'Worth reading', { quote: { id: '40001', text: long, author: { screen_name: 'bob', name: 'Bob' } } }), '40000')!
  assert.equal(x.postText(p), 'Worth reading', 'the post\'s own text is the author\'s words only')
  assert.deepEqual({ ...p.quoted, text: undefined }, { id: '40001', handle: 'bob', name: 'Bob', url: 'https://x.com/bob/status/40001', text: undefined, evidence: 'full' })
  const it = x.postToItem(p, { id: 'inbox', name: 'Links you sent', type: 'inbox', method: 'inbox', url: 'https://stet.invalid/inbox', kind: 'blog', org: 'You' } as any)
  assert.equal(it.contentText, 'Worth reading')
  assert.equal(it.meta?.quoted?.by, '@bob')
  assert.equal(it.meta?.quoted?.url, 'https://x.com/bob/status/40001')
  assert.equal(it.meta?.quoted?.text, long.trim())
  assert.ok(it.links.includes('https://x.com/bob/status/40001'))
})

// finding 8: a malformed mirror answer is no post, never an exception
test('malformed mirror answers are no post, not a thrown error', async () => {
  assert.equal(x.parseFx({ status: { id: '40010', text: 'hi there', author: { screen_name: 'dev' }, created_at: 'Fri Dec 04 19:21:03 +0000 2026', raw_text: { facets: {} } } }, '40010')?.posts[0].text, 'hi there')
  assert.doesNotThrow(() => x.parseFx({ status: { id: '40011', text: 'x', author: { screen_name: 'dev' }, created_at: 'Fri Dec 04 19:21:03 +0000 2026' }, thread: [null, 5, { id: '40011', text: 'x', author: { screen_name: 'dev' }, raw_text: { facets: [null, 3] } }] }, '40011'))
  assert.doesNotThrow(() => x.parseEmbed({ id_str: '40012', text: 'y', user: { screen_name: 'dev' }, created_at: '2026-12-04T19:21:03.000Z', entities: { urls: {}, media: 7 } }, '40012'))
  const state = new x.RouteState()
  const r = await x.fetchPost('40013', 'dev', async () => ({ status: 200, body: '{"status":{"id":"40013","text":{"a":1},"author":"dev","quote":7},"thread":{"x":1}}' }), state)
  assert.deepEqual(r, { error: 'no-post' })
})

// finding 12: the mirror must answer for the post asked for
test('a mirror answer about another post is refused and never cached under the asked id', async () => {
  const wrong: x.Getter = async (url) => (url.includes('fxtwitter') ? { status: 200, body: JSON.stringify(fx('67890', 'dev', 'another post')) } : url.includes('vxtwitter') ? { status: 200, body: JSON.stringify({ tweetID: '67890', user_screen_name: 'dev', text: 'another', date_epoch: 1796412063 }) } : { status: 200, body: JSON.stringify({ id_str: '67890', text: 'another', user: { screen_name: 'dev' }, created_at: '2026-12-04T19:21:03.000Z' }) })
  const r = await x.getPosts([{ id: '12345', handle: 'dev' }], NOW, { get: wrong, pauseMs: 0, session: new x.XSession() })
  assert.equal(r.posts.length, 0)
  assert.equal(r.failed[0].error, 'wrong-post')
  // a self-thread that contains the asked id is the right post
  const thread = fx('12399', 'dev', 'head', { thread: [{ id: '12399', text: 'head', author: { screen_name: 'dev' } }, { id: '12400', text: 'second', author: { screen_name: 'dev' } }] })
  assert.ok(x.parseFx(thread, '12400'))
  assert.equal(x.parseFx(thread, '12401'), null)
})

// finding 12: one budget, one backoff and one in-flight lookup per id for the whole run
test('one run-wide budget, concurrency and backoff for every caller; one lookup per id in flight', async () => {
  let calls = 0, inFlight = 0, most = 0
  const get: x.Getter = async (url) => {
    calls++
    inFlight++
    most = Math.max(most, inFlight)
    await new Promise((r) => setTimeout(r, 5))
    inFlight--
    const id = url.match(/thread\/(\d+)/)?.[1] ?? '0'
    return { status: 200, body: JSON.stringify(fx(id, 'dev', `post ${id}`)) }
  }
  const s = new x.XSession({ cap: 5 })
  const a = Array.from({ length: 4 }, (_, i) => ({ id: String(61000 + i), handle: 'dev' }))
  const b = Array.from({ length: 4 }, (_, i) => ({ id: String(61002 + i), handle: 'dev' }))
  const [ra, rb] = await Promise.all([x.getPosts(a, NOW, { get, pauseMs: 0, session: s }), x.getPosts(b, NOW, { get, pauseMs: 0, session: s })])
  assert.equal(calls, 5, 'five fetches in all: the cap is the run\'s, and 61002 and 61003 were looked up once')
  assert.ok(most <= 4)
  assert.equal(ra.deferred + rb.deferred, 1)
  // a route rested by one caller is rested for the next
  const s2 = new x.XSession()
  await x.getPosts([{ id: '62000', handle: 'dev' }], NOW, { get: async (u) => (u.includes('fxtwitter') ? { status: 429, body: '' } : { status: 404, body: '' }), pauseMs: 0, session: s2 })
  const asked: string[] = []
  await x.getPosts([{ id: '62001', handle: 'dev' }], NOW, { get: async (u) => (asked.push(u), { status: 404, body: '' }), pauseMs: 0, session: s2 })
  assert.ok(!asked.some((u) => u.includes('fxtwitter')), 'the second caller skips the resting route')
})

// J: post text is kept 7 days after its window closes, then only id, author, time and permalink stay
test('retention: a cached post keeps its text 7 days after its window closes, then only its facts', async () => {
  const id = idAt('2026-11-20T00:00:00Z', 7)
  await x.getPosts([{ id, handle: 'dev' }], NOW, { get: async () => ({ status: 200, body: JSON.stringify({ ...fx(id, 'dev', 'Secret words of an old post'), status: { ...fx(id, 'dev', 'Secret words of an old post').status, created_at: 'Fri Nov 20 00:00:00 +0000 2026', created_timestamp: undefined } }) }), pauseMs: 0, session: new x.XSession() })
  openDb().prepare("INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, summary_text, content_text, links, inline_is_primary, prerelease, position, meta) VALUES ('x-ainews:x" + id + "', 'x-ainews', 'Secret words', 'https://x.com/dev/status/" + id + "', 'https://x.com/i/status/" + id + "', '2026-11-20T00:00:00.000Z', 'time', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', 'Secret words', 'Secret words of an old post', '[]', 1, 0, 0, '{\"kind\":\"post\",\"by\":\"@dev\",\"evidence\":\"full\"}')").run()
  assert.equal(x.prunePostText(new Date('2026-11-28T00:00:00Z'), 48), 0, 'within 7 days of the window: kept')
  assert.ok(x.prunePostText(new Date('2026-11-30T00:00:00Z'), 48) >= 1)
  const row = openDb().prepare('SELECT json FROM x_posts WHERE id = ?').get(id) as any
  assert.ok(!row.json.includes('Secret'))
  assert.deepEqual(Object.keys(JSON.parse(row.json)).sort(), ['createdAt', 'handle', 'headId', 'id', 'pruned', 'url'])
  const item = openDb().prepare("SELECT title, summary_text, content_text FROM items WHERE id = ?").get(`x-ainews:x${id}`) as any
  assert.equal(item.content_text, null)
  assert.equal(item.summary_text, null)
  assert.ok(!item.title.includes('Secret'))
  assert.equal(x.cachedPost(id, NOW), null, 'a pruned post is read again if it is ever asked for')
})
