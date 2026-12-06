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
  assert.deepEqual(p.links, ['https://blog.example.com/post'])
  assert.equal(p.quoted?.handle, 'q')
  assert.equal(p.evidence, 'full')
  const it = x.postToItem(p, { id: 'x-ainews', name: 'AI News posts', type: 'x-links', method: 'x-links', url: 'https://latent.space/feeds/news.xml', kind: 'post', org: 'X' } as any)
  assert.equal(it.meta?.kind, 'thread')
  assert.equal(it.meta?.by, '@dev')
  assert.equal(it.canonicalUrl, 'https://x.com/i/status/10000')
  assert.match(it.contentText!, /first[\s\S]*second[\s\S]*third[\s\S]*Quoted post by @q:\nquoted words/)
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
