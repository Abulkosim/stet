// The source boundary: findings 3, 5, 10 and 17 of docs/reviews/2026-12-05-codex-pipeline.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { gzipSync } from 'node:zlib'
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

const DATA = mkdtempSync(join(tmpdir(), 'stet-boundary-'))
process.env.STET_DATA_DIR = DATA
const { isPublicAddress, safeGet, safeLookup, testHooks, NetError } = await import('../src/net.ts')
const { githubCredentials, fetchText } = await import('../src/http.ts')
const { fetchFullText } = await import('../src/fullText.ts')
const { permalink } = await import('../src/util.ts')
const { parseFeedItems } = await import('../src/fetchers/feed.ts')
const { cleanEnv } = await import('../src/writer/claudeCli.ts')
const { openDb } = await import('../src/db.ts')
const { ensureText, storeBody, readByDigest, getText } = await import('../src/texts.ts')
const { buildTexts, BindingError, evidenceFor } = await import('../src/story.ts')

function serve(handler: (req: any, res: any) => void): Promise<{ url: string; server: Server; seen: any[] }> {
  const seen: any[] = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    handler(req, res)
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(server.address() as any).port}`, server, seen })))
}
const article = (text: string) => `<html><head><title>t</title></head><body><article><h1>Heading</h1><p>${text.repeat(30)}</p></article></body></html>`

// ---------- finding 3 ----------
test('finding 3: non-public addresses are refused, IPv4 and IPv6, including metadata and mapped forms', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fc00::1', 'fd00:ec2::254', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', '::ffff:10.0.0.1'])
    assert.equal(isPublicAddress(ip), false, ip)
  for (const ip of ['8.8.8.8', '140.82.112.3', '2606:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPublicAddress(ip), true, ip)
})

test('finding 3: a feed entry pointing at an internal address is not fetched, directly or by name', async () => {
  const s = await serve((_q, res) => res.end(article('INTERNAL-ONLY staging text. ')))
  try {
    await assert.rejects(safeGet(`${s.url}/secret`), (e: any) => e instanceof NetError && e.code === 'blocked-address')
    await assert.rejects(new Promise((res, rej) => safeLookup('localhost', {}, (err: any, a: any) => (err ? rej(err) : res(a)))), (e: any) => e.code === 'blocked-address')
    const src: any = { id: 'blog', name: 'Blog', method: 'rss', url: 'https://publisher.example/feed', kind: 'blog', org: 'P' }
    const ft = await fetchFullText({ id: 'b', sourceId: 'blog', title: 't', url: `${s.url}/secret`, canonicalUrl: '', published: null, links: [] } as any, src)
    assert.equal(ft.ok, false)
    assert.match(ft.reason ?? '', /blocked-address/)
    assert.equal(s.seen.length, 0, 'no request reached the internal server')
  } finally {
    s.server.closeAllConnections(); s.server.close()
  }
})

test('finding 3: every redirect hop is checked: private targets, other schemes, and loops are refused', async () => {
  testHooks.allowLoopback = true // the test server itself is on loopback; its redirects are what is tested
  const s = await serve((req, res) => {
    if (req.url === '/to-private') return res.writeHead(302, { location: 'http://10.0.0.1/secret' }).end()
    if (req.url === '/to-metadata') return res.writeHead(301, { location: 'http://169.254.169.254/latest/meta-data/' }).end()
    if (req.url === '/to-file') return res.writeHead(302, { location: 'file:///etc/passwd' }).end()
    if (req.url?.startsWith('/loop')) return res.writeHead(302, { location: `/loop${Number(req.url.slice(5) || 0) + 1}` }).end()
    res.end('ok')
  })
  try {
    await assert.rejects(safeGet(`${s.url}/to-private`), (e: any) => e.code === 'blocked-address')
    await assert.rejects(safeGet(`${s.url}/to-metadata`), (e: any) => e.code === 'blocked-address')
    await assert.rejects(safeGet(`${s.url}/to-file`), (e: any) => e.code === 'bad-scheme')
    await assert.rejects(safeGet(`${s.url}/loop0`, { maxRedirects: 3 }), (e: any) => e.code === 'too-many-redirects')
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

test('finding 3 and 17: the byte cap is counted while streaming, after decompression and before decoding', async () => {
  testHooks.allowLoopback = true
  const bomb = gzipSync(Buffer.alloc(20_000_000, 0x61)) // 20 MB of "a", about 20 KB on the wire
  const s = await serve((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      for (let i = 0; i < 40; i++) res.write(Buffer.alloc(100_000, 0x62))
      return res.end()
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
    res.end(bomb)
  })
  try {
    await assert.rejects(safeGet(`${s.url}/big`, { maxBytes: 1_000_000 }), (e: any) => e.code === 'too-large')
    await assert.rejects(safeGet(`${s.url}/bomb`, { maxBytes: 1_000_000 }), (e: any) => e.code === 'too-large')
    const ok = await safeGet(`${s.url}/big`, { maxBytes: 5_000_000 })
    assert.equal(ok.body.length, 4_000_000)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

test('finding 3: GitHub credentials only for https://api.github.com, never on article fetches', async () => {
  process.env.GH_TOKEN = 'tok-test-123'
  assert.ok(githubCredentials('https://api.github.com/repos/o/r/releases')?.authorization)
  assert.equal(githubCredentials('http://api.github.com/repos/o/r/releases'), undefined)
  assert.equal(githubCredentials('https://api.github.com.evil.example/x'), undefined)
  assert.equal(githubCredentials('https://github.com/o/r'), undefined)
  testHooks.allowLoopback = true
  const s = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(article('Plain public article text. ')))
  try {
    const src: any = { id: 'blog', name: 'Blog', method: 'github-api', url: 'https://api.github.com/repos/o/r/releases', kind: 'blog', org: 'P' }
    const ft = await fetchFullText({ id: 'a', sourceId: 'blog', title: 't', url: `${s.url}/article`, canonicalUrl: '', published: null, links: [] } as any, src)
    assert.equal(ft.ok, true)
    assert.equal(s.seen[0].headers.authorization, undefined)
    // credentials handed to a non-https request are not sent either
    await fetchText(`${s.url}/x`, { credentials: { authorization: 'Bearer tok-test-123' } })
    assert.equal(s.seen[1].headers.authorization, undefined)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

// ---------- finding 10 ----------
test('finding 10: account and tracking parameters never survive ingestion; identity parameters do', () => {
  assert.equal(permalink('https://publisher.example/post?subscriber=alice&utm_source=rss'), 'https://publisher.example/post')
  assert.equal(permalink('https://news.example/item?id=42&token=abc&email=a%40b.c'), 'https://news.example/item?id=42')
  assert.equal(permalink('https://user:pw@publisher.example/post#part-2'), 'https://publisher.example/post#part-2')
  assert.equal(permalink('javascript:alert(1)'), null)
  const xml = '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>Post</title><link>https://publisher.example/post?subscriber=alice&amp;utm_source=rss</link><guid>g1</guid><pubDate>Sat, 05 Dec 2026 10:00:00 GMT</pubDate><description>hi</description></item></channel></rss>'
  const it = parseFeedItems(xml, { id: 'f', name: 'f', method: 'rss', url: 'https://publisher.example/feed', kind: 'blog', org: 'P' } as any, 'https://publisher.example/feed').items[0]
  assert.equal(it.url, 'https://publisher.example/post')
  assert.ok(!/alice/.test(JSON.stringify(it)))
})

test('finding 10: the negative-control switch is gone from the writer; only the probe has it', () => {
  process.env.STET_PROBE_NEGATIVE = '1'
  assert.equal(cleanEnv().CLAUDE_CODE_SESSION_ORIGIN, 'claude_ai_chat')
  delete process.env.STET_PROBE_NEGATIVE
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'writer', 'claudeCli.ts'), 'utf8')
  assert.ok(!/STET_PROBE_NEGATIVE/.test(src))
})

// ---------- finding 5 ----------
test('finding 5: the fragment shortcut needs the same origin; a summary is listing evidence, not full', async () => {
  testHooks.allowLoopback = true
  const s = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(article('The real page text, read in full. ')))
  try {
    const src: any = { id: 'cl', name: 'Changelog', method: 'rss', url: 'https://changes.example/changelog/rss.xml', htmlUrl: 'https://changes.example/changelog', kind: 'changelog', org: 'C' }
    const other = await fetchFullText({ id: 'c', sourceId: 'cl', title: 't', url: `${s.url}/changelog#x`, canonicalUrl: '', published: null, summaryText: 's'.repeat(200), links: [] } as any, src)
    assert.equal(other.method, 'readability', 'another origin is fetched, not taken from the feed')
    const sum = await fetchFullText({ id: 'c', sourceId: 'cl', title: 't', url: 'https://changes.example/changelog#x', canonicalUrl: '', published: null, summaryText: 'A summary of the entry, two sentences long. Nothing more.', links: [] } as any, src)
    assert.equal(sum.evidence, 'listing')
    const full = await fetchFullText({ id: 'c', sourceId: 'cl', title: 't', url: 'https://changes.example/changelog#x', canonicalUrl: '', published: null, contentText: 'The whole entry as the feed carries it. '.repeat(3), links: [] } as any, src)
    assert.equal(full.evidence, 'full')
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

const db = openDb()
const src: any = { id: 'cl', name: 'Changelog', method: 'md-dated', url: 'https://changes.example/c.md', htmlUrl: 'https://changes.example/c', kind: 'changelog', org: 'C', productName: 'Thing' }
const row = (o: any) => ({ id: 'cl:1', source_id: 'cl', title: 'Entry', url: 'https://changes.example/c#one', canonical_url: 'https://changes.example/c#one', published: '2026-12-05T00:00:00.000Z', date_precision: 'day', first_seen: '2026-12-05T01:00:00Z', last_seen: '2026-12-05T01:00:00Z', content_hash: 'h1', summary_text: null, content_text: 'Entry one body text. '.repeat(20), inline_is_primary: 1, links: '[]', product: null, version: null, prerelease: 0, noise: null, position: 0, ...o })

test('finding 5: a changed URL with the same content hash is fetched again, never re-linked to the old body', async () => {
  const r1 = await ensureText(row({}) as any, src, new Date())
  const r2 = await ensureText(row({ url: 'https://changes.example/c#one-renamed', content_text: 'A different body for the new URL. '.repeat(10) }) as any, src, new Date())
  assert.notEqual(r1.digest, r2.digest)
  assert.equal(r2.url, 'https://changes.example/c#one-renamed')
  assert.equal(getText('cl:1')!.url, 'https://changes.example/c#one-renamed')
})

test('finding 9: texts are stored under their digest and never overwritten', () => {
  const a = storeBody('first body')
  const b = storeBody('second body')
  assert.notEqual(a.file, b.file)
  assert.equal(readByDigest(a.digest), 'first body')
  assert.equal(readByDigest(b.digest), 'second body')
  assert.match(a.file, /^[0-9a-f]{64}\.txt$/)
  // a damaged body reads as missing, never as a different text
  writeFileSync(join(DATA, 'texts', a.file), 'tampered')
  assert.equal(readByDigest(a.digest), '')
})

test('finding 5: a missing primary text stops the story; another text never becomes T1', () => {
  const ins = db.prepare(`INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  ins.run('p:1', 'cl', 'Primary', 'https://changes.example/c#p', 'https://changes.example/c#p', '2026-12-05T00:00:00Z', 'day', 'x', 'x', 'h', null, null, 0, '[]', null, null, 0, null, 0)
  ins.run('o:1', 'other', 'Other', 'https://other.example/o', 'https://other.example/o', '2026-12-05T00:00:00Z', 'day', 'x', 'x', 'h', null, null, 0, '[]', null, null, 0, null, 0)
  const pb = storeBody('Primary body. '.repeat(30))
  const ob = storeBody('Other body. '.repeat(30))
  db.prepare("INSERT OR REPLACE INTO texts (item_id, url, ok, method, chars, file, digest, evidence, content_hash, links, fetched_at) VALUES ('o:1', 'https://other.example/o', 1, 'readability', 300, ?, ?, 'full', 'h', '[]', 'x')").run(ob.file, ob.digest)
  const ctx: any = { sourceById: new Map([['cl', src], ['other', { ...src, id: 'other', name: 'Other', org: 'O' }]]) }
  const c: any = { storyId: 's', primary: 'p:1', members: ['p:1', 'o:1'], attached: [], versions: [], binding: { itemId: 'p:1', url: 'https://changes.example/c#p', method: 'source-body', digest: pb.digest, file: pb.file, evidence: 'listing', chars: 420 } }
  const texts = buildTexts(c, ctx)
  assert.equal(texts[0].itemId, 'p:1')
  assert.equal(texts[0].url, 'https://changes.example/c#p')
  assert.equal(evidenceFor(texts[0]), 'listing', 'listing evidence stays listing')
  // the bound body disappears: the story cannot be written, and T2 is not promoted
  writeFileSync(join(DATA, 'texts', pb.file), 'gone')
  assert.throws(() => buildTexts(c, ctx), BindingError)
})

// ---------- finding 17 ----------
test('finding 17: a damaged http-meta.json is a cache miss, not a crash; the cache is written atomically', () => {
  const d = mkdtempSync(join(tmpdir(), 'stet-meta-'))
  mkdirSync(join(d, 'cache'), { recursive: true })
  writeFileSync(join(d, 'cache', 'http-meta.json'), '{"https://x": {"etag": "a"')
  const out = execFileSync(process.execPath, ['-e', "import('./src/http.ts').then(m => { console.log(JSON.stringify(m.loadMeta())); m.saveMeta() })"], { cwd: join(import.meta.dirname, '..'), env: { ...process.env, STET_DATA_DIR: d } }).toString().trim()
  assert.equal(out, '{}')
  assert.deepEqual(JSON.parse(readFileSync(join(d, 'cache', 'http-meta.json'), 'utf8')), {})
  assert.deepEqual(readdirSync(join(d, 'cache')).filter((f) => f.includes('.tmp')), [])
})
