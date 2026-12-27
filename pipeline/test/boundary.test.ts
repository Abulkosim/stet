// The source boundary: findings 3, 5, 10 and 17 of docs/reviews/2026-12-05-codex-pipeline.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { gzipSync } from 'node:zlib'
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, mkdirSync, rmSync } from "node:fs"
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from "node:child_process"

const DATA = mkdtempSync(join(tmpdir(), 'stet-boundary-'))
process.env.STET_DATA_DIR = DATA
const { isPublicAddress, safeGet, safeLookup, testHooks, NetError, credentialsAllowed } = await import('../src/net.ts')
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

test('finding 3: GitHub credentials only for an exact configured endpoint, never on article fetches', async () => {
  process.env.GH_TOKEN = 'tok-test-123'
  const eps = ['https://api.github.com/repos/o/r/releases?per_page=30', 'https://api.github.com/repos/o/r/releases/latest']
  assert.ok(githubCredentials('https://api.github.com/repos/o/r/releases?per_page=30', eps)?.credentials.authorization)
  assert.equal(githubCredentials('https://api.github.com/repos/o/other/releases', eps), undefined, 'same origin, not configured')
  assert.equal(githubCredentials('https://api.github.com/user', eps), undefined)
  assert.equal(githubCredentials('http://api.github.com/repos/o/r/releases?per_page=30', eps), undefined)
  assert.equal(githubCredentials('https://api.github.com.evil.example/x', eps), undefined)
  assert.equal(githubCredentials('https://github.com/o/r', eps), undefined)
  testHooks.allowLoopback = true
  const s = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(article('Plain public article text. ')))
  try {
    const src: any = { id: 'blog', name: 'Blog', method: 'github-api', url: 'https://api.github.com/repos/o/r/releases', kind: 'blog', org: 'P' }
    const ft = await fetchFullText({ id: 'a', sourceId: 'blog', title: 't', url: `${s.url}/article`, canonicalUrl: '', published: null, links: [] } as any, src)
    assert.equal(ft.ok, true)
    assert.equal(s.seen[0].headers.authorization, undefined)
    // credentials handed to a URL that is not one of their endpoints are not sent
    await fetchText(`${s.url}/x`, { auth: { credentials: { authorization: 'Bearer tok-test-123' }, credentialUrls: ['https://api.github.com/repos/o/r/releases'] } })
    assert.equal(s.seen[1].headers.authorization, undefined)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

// ---------- round 2, defect 3: classification by bytes against the special registries ----------
test('defect 3: special-purpose IPv6 and IPv4 space is refused by bytes, whatever the spelling', () => {
  const deny = [
    '64:ff9b::a00:1', '64:ff9b::808:808', '64:ff9b:1::1', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:2::1', '2001:10::1', '2001:20::1',
    '2001:1ff:ffff::1', '2001:db8::1', '2001:0db8:0000::0001', '3fff::1', '3fff:fff::1', '5f00::1', '2002::1', '2002:c0a8:101::1', 'fc00::1', 'fd12::1',
    'fe80::1', 'febf::1', 'ff02::1', '::', '::1', '0:0:0:0:0:0:0:1', '::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:169.254.169.254', '::ffff:0:a00:1',
    '::10.0.0.1', '::8.8.8.8', '100::1', '2620:4f:8000::1', '192.0.0.9', '192.31.196.1', '192.52.193.1', '192.175.48.1', '255.255.255.255', 'fe80::1%eth0', 'not-an-ip',
  ]
  for (const ip of deny) assert.equal(isPublicAddress(ip), false, ip)
  for (const ip of ['8.8.8.8', '2606:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001::1', '::ffff:8.8.8.8', '::ffff:808:808']) assert.equal(isPublicAddress(ip), true, ip)
})

test('defect 3: credentials do not follow a same-origin redirect to a URL that is not a configured endpoint', async () => {
  testHooks.allowLoopback = true
  const s = await serve((req, res) => {
    if (req.url === '/releases') return res.writeHead(302, { location: '/user/private' }).end()
    res.end('ok')
  })
  try {
    const ep = `${s.url}/releases`
    // https is required for credentials, so the scope check is exercised on the parsed URL set
    await safeGet(ep, { credentials: { authorization: 'Bearer t' }, credentialUrls: [ep] })
    assert.equal(s.seen[0].headers.authorization, undefined, 'plain http never gets credentials')
    assert.equal(s.seen[1].headers.authorization, undefined)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
  // the per-hop rule safeGet applies: exact configured URL, https, nothing else
  const allowed = new Set(['https://api.github.com/repos/o/r/releases?per_page=30'])
  assert.equal(credentialsAllowed(new URL('https://api.github.com/repos/o/r/releases?per_page=30'), allowed), true)
  assert.equal(credentialsAllowed(new URL('https://api.github.com/repositories/1/releases?per_page=30'), allowed), false, 'a rename redirect on the same origin')
  assert.equal(credentialsAllowed(new URL('https://api.github.com/user'), allowed), false)
  assert.equal(credentialsAllowed(new URL('http://api.github.com/repos/o/r/releases?per_page=30'), allowed), false)
})

// ---------- round 2, defect 6: redirect bodies inside the budget ----------
test('defect 6: a redirect response is destroyed once its headers are read; one deadline covers the chain', async () => {
  testHooks.allowLoopback = true
  let redirectSocketClosedAt = 0
  let nextHopAt = 0
  const s = await serve((req, res) => {
    if (req.url === '/slow-redirect') {
      res.writeHead(302, { location: '/next', 'content-type': 'text/plain' })
      res.write(Buffer.alloc(64 * 1024, 0x61))
      const t = setInterval(() => res.write(Buffer.alloc(64 * 1024, 0x61)), 20)
      res.on('close', () => {
        clearInterval(t)
        redirectSocketClosedAt = Date.now()
      })
      return
    }
    if (req.url === '/next') {
      nextHopAt = Date.now()
      return res.end('done')
    }
    // each hop takes 400 ms; three hops cannot fit in one second
    if (req.url?.startsWith('/hop')) {
      const n = Number(req.url.slice(4))
      return setTimeout(() => res.writeHead(302, { location: `/hop${n + 1}` }).end(), 400)
    }
    res.end('x')
  })
  try {
    const r = await safeGet(`${s.url}/slow-redirect`, { maxBytes: 100_000 })
    assert.equal(r.body.toString(), 'done')
    await new Promise((x) => setTimeout(x, 100))
    assert.ok(redirectSocketClosedAt > 0, 'the redirect response was closed')
    assert.ok(redirectSocketClosedAt <= nextHopAt + 50, 'it was closed before the next hop, not drained alongside it')
    const t0 = Date.now()
    await assert.rejects(safeGet(`${s.url}/hop0`, { timeoutMs: 1000, maxRedirects: 10 }), (e: any) => e.code === 'timeout')
    assert.ok(Date.now() - t0 < 1500, 'one deadline for the whole chain')
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

test('a JSON Feed entry keeps its plain text and links alongside its summary', async () => {
  const src: any = { id: 'log', method: 'rss', url: 'https://changes.example/log', entryPage: true }
  const body = 'Use <name> to choose a profile. See https://changes.example/profiles'
  const feed = JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'Changes', items: [{ id: '1', url: src.url + '#profiles', content_text: body, summary: 'Profiles' }] })
  const [it] = parseFeedItems(feed, src, src.url).items
  assert.equal(it.summaryText, 'Profiles')
  assert.equal(it.contentText, body)
  assert.deepEqual(it.links, ['https://changes.example/profiles'])
  assert.equal((await fetchFullText(it, src)).text, body)
})

test('a yearless changelog uses the run clock across New Year', async () => {
  const { fetchSource } = await import('../src/fetchSource.ts')
  const s = await serve((_q, res) => res.end('## January 1\nNew tools\n## December 31\nOld tools'))
  testHooks.allowLoopback = true
  try {
    const src: any = { id: 'log', method: 'md-dated', url: s.url }
    const result = await fetchSource(src, { now: new Date('2024-01-01T12:00:00Z') })
    assert.deepEqual(result.items.map((it) => it.published), ['2024-01-01T00:00:00.000Z', '2023-12-31T00:00:00.000Z'])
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
    const src: any = { id: 'cl', name: 'Changelog', method: 'rss', url: 'https://changes.example/changelog/rss.xml', htmlUrl: 'https://changes.example/changelog', entryPage: true, kind: 'changelog', org: 'C' }
    const other = await fetchFullText({ id: 'c', sourceId: 'cl', title: 't', url: `${s.url}/changelog#x`, canonicalUrl: '', published: null, summaryText: 's'.repeat(200), links: [] } as any, src)
    // fetched, not taken from the feed; the page has no entry #x, so the link has no text (never the whole page)
    assert.deepEqual([other.method, other.ok], ['anchor-section', false], 'another origin is fetched, not taken from the feed')
    const sum = await fetchFullText({ id: 'c', sourceId: 'cl', title: 't', url: 'https://changes.example/changelog#x', canonicalUrl: '', published: null, summaryText: 'A summary of the entry, two sentences long. Nothing more.', links: [] } as any, src)
    assert.equal(sum.evidence, 'listing')
    const full = await fetchFullText({ id: 'c', sourceId: 'cl', title: 't', url: 'https://changes.example/changelog#x', canonicalUrl: '', published: null, contentText: 'The whole entry as the feed carries it. '.repeat(3), links: [] } as any, src)
    assert.equal(full.evidence, 'full')
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections(); s.server.close()
  }
})

test('row 5: the shortcut is for configured entry pages only, and an identity query is part of the page', async () => {
  const { pageIdentity } = await import('../src/fullText.ts')
  // two resources told apart by ?id= are two pages; tracking parameters are not identity
  assert.notEqual(pageIdentity('https://n.example/item?id=1#a'), pageIdentity('https://n.example/item?id=2'))
  assert.equal(pageIdentity('https://n.example/changelog/?utm_source=x#e'), pageIdentity('https://n.example/changelog'))
  testHooks.allowLoopback = true
  let hits = 0
  const s = await serve((_q, res) => { hits++; res.writeHead(200, { 'content-type': 'text/html' }).end(article('The page itself. ')) })
  try {
    const listing = `${s.url}/item?id=1`
    const entry = { id: 'c', sourceId: 'n', title: 't', url: `${s.url}/item?id=2#x`, canonicalUrl: '', published: null, contentText: 'The feed body of the entry. '.repeat(4), links: [] } as any
    // same origin and path, a different ?id=: fetched, not taken from the feed
    const a = await fetchFullText(entry, { id: 'n', name: 'N', method: 'rss', url: `${s.url}/rss`, htmlUrl: listing, entryPage: true, kind: 'news', org: 'N' } as any)
    // (fetched; the page has no entry #x, so the entry is unavailable rather than the whole page)
    assert.equal(a.method, 'anchor-section')
    // a source not configured as an entry page: fetched, even for the listing page itself
    const b = await fetchFullText({ ...entry, url: `${listing}#x` }, { id: 'n', name: 'N', method: 'rss', url: `${s.url}/rss`, htmlUrl: listing, kind: 'news', org: 'N' } as any)
    assert.equal(b.method, 'anchor-section')
    assert.equal(hits, 2)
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
  const c: any = { storyId: 's', primary: 'p:1', members: ['p:1', 'o:1'], attached: [], versions: [], binding: { itemId: 'p:1', url: 'https://changes.example/c#p', method: 'source-body', digest: pb.digest, file: pb.file, evidence: 'partial', chars: 420 } }
  const texts = buildTexts(c, ctx)
  assert.equal(texts[0].itemId, 'p:1')
  assert.equal(texts[0].url, 'https://changes.example/c#p')
  assert.equal(evidenceFor(texts[0]), 'partial', 'the bound evidence is kept')
  // a listing never leads: the primary is judged again on its binding
  assert.throws(() => buildTexts({ ...c, binding: { ...c.binding, evidence: 'listing' } }, ctx), BindingError)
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

test('row 10: stored URLs are migrated to permalinks, and the Hacker News lookup uses the permalink', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stet-migrate-db-'))
  const run = (code: string) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, STET_DATA_DIR: dir }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const db = JSON.stringify(new URL('../src/db.ts', import.meta.url).href)
  const hn = JSON.stringify(new URL('../src/hn.ts', import.meta.url).href)
  // a database written before the permalink policy: user_version 1, a subscriber token in the URL
  run(`const { openDb } = await import(${db}); const d = openDb();
    d.prepare("INSERT INTO items (id, source_id, title, url, canonical_url, first_seen, last_seen, inline_is_primary, links, prerelease, position) VALUES ('i', 's', 't', 'https://n.example/post?id=7&subscriber=SECRET123', 'https://n.example/post?id=7&subscriber=SECRET123', 'x', 'x', 0, '[]', 0, 0)").run();
    d.prepare("INSERT INTO hn (url, hn_id, points, comments, checked_at) VALUES ('https://n.example/post?id=7&subscriber=SECRET123', '1', 5, 0, '2026-12-05T00:00:00Z')").run();
    d.exec('PRAGMA user_version = 1')`)
  const out = run(`const { openDb } = await import(${db}); const d = openDb();
    d.prepare("INSERT INTO hn (url, hn_id, points, comments, checked_at) VALUES ('https://n.example/post?id=7', '9', 42, 3, ?)").run(new Date().toISOString());
    const { hnFor } = await import(${hn});
    const h = await hnFor('https://n.example/post?id=7&subscriber=SECRET123', new Date());
    console.log(JSON.stringify({ item: d.prepare("SELECT url FROM items WHERE id = 'i'").get().url, hn: d.prepare('SELECT url FROM hn').all().map((r) => r.url), points: h.points }))`)
  const o = JSON.parse(out)
  assert.equal(o.item, 'https://n.example/post?id=7')
  assert.deepEqual(o.hn, ['https://n.example/post?id=7'])
  assert.equal(o.points, 42, 'the lookup went to the permalink row, no request with the token')
  rmSync(dir, { recursive: true })
})

// ---------- review 3, defect 2: private URL material ----------
test('review 3 #2: a fragment is kept only when it is a public entry anchor', () => {
  assert.equal(permalink('https://example.com/changelog#v1-2-3'), 'https://example.com/changelog#v1-2-3')
  assert.equal(permalink('https://example.com/changelog#december-4-2026'), 'https://example.com/changelog#december-4-2026')
  assert.equal(permalink('https://example.com/post#access_token=abc123'), 'https://example.com/post')
  assert.equal(permalink('https://example.com/post#k=v&sig=1'), 'https://example.com/post')
  assert.equal(permalink('https://example.com/post#eyJhbGciOiJIUzI1NiJ9abcdefGHIJKLmnop1234'), 'https://example.com/post', 'a token-like fragment')
})

test('review 3 #2: when no public permalink can be made, the URL stays out of model input', async () => {
  const { withHeader } = await import('../src/texts.ts')
  const src: any = { name: 'S', kind: 'blog' }
  const h = withHeader({ title: 'T', url: 'ftp://user:pw@files.example/x', published: null, date_precision: null, version: null } as any, src, undefined, 'body')
  assert.ok(!/URL:/.test(h) && !/pw@/.test(h), h)
})

test('review 3 #2: when the migration changes a stored URL, the text fetched through the old URL is dropped and fetched again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stet-migrate-texts-'))
  const run = (code: string) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, STET_DATA_DIR: dir }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const db = JSON.stringify(new URL('../src/db.ts', import.meta.url).href)
  run(`const { openDb } = await import(${db}); const d = openDb();
    d.prepare("INSERT INTO items (id, source_id, title, url, canonical_url, first_seen, last_seen, inline_is_primary, links, prerelease, position) VALUES ('i', 's', 't', 'https://n.example/post?subscriber=SECRET', 'https://n.example/post?subscriber=SECRET', 'x', 'x', 0, '[]', 0, 0)").run();
    d.prepare("INSERT INTO items (id, source_id, title, url, canonical_url, first_seen, last_seen, inline_is_primary, links, prerelease, position) VALUES ('j', 's', 't', 'https://n.example/other', 'https://n.example/other', 'x', 'x', 0, '[]', 0, 0)").run();
    d.prepare("INSERT INTO texts (item_id, url, ok, fetched_at) VALUES ('i', 'https://n.example/post?subscriber=SECRET', 1, 'x')").run();
    d.prepare("INSERT INTO texts (item_id, url, ok, fetched_at) VALUES ('j', 'https://n.example/other', 1, 'x')").run();
    d.exec('PRAGMA user_version = 1')`)
  const out = run(`const { openDb } = await import(${db}); const d = openDb();
    console.log(JSON.stringify(d.prepare('SELECT item_id FROM texts ORDER BY item_id').all().map((r) => r.item_id)))`)
  assert.deepEqual(JSON.parse(out), ['j'], 'the personalised fetch is gone; the other text stays')
  rmSync(dir, { recursive: true })
})

// ---------- review 3, defect 5: stale text and resumed runs ----------
test('review 3 #5: a stored article with no revision signal is fetched again on a later day', async () => {
  const { reusableText } = await import('../src/texts.ts')
  const now = new Date('2026-12-06T07:00:00Z')
  const have: any = { ok: 1, url: 'https://a.example/p', content_hash: null, fetched_at: '2026-12-05T07:00:00Z' }
  const row: any = { url: 'https://a.example/p', content_hash: null }
  assert.equal(reusableText(have, row, now, true), false, 'no content hash, fetched a day ago: revalidate')
  assert.equal(reusableText({ ...have, fetched_at: '2026-12-06T05:00:00Z' }, row, now, true), true, 'fetched earlier today: reuse')
  assert.equal(reusableText({ ...have, content_hash: 'h1' }, { ...row, content_hash: 'h1' }, now, true), true, 'a content hash that still matches: reuse')
  assert.equal(reusableText({ ...have, content_hash: 'h1' }, { ...row, content_hash: 'h2' }, now, true), false, 'the hash changed: refetch')
  assert.equal(reusableText(have, row, now, false), false, 'the stored body is gone: refetch')
})

// review 2026-12-06 finding 9: a bodyless 304 labelled gzip is not decoded; the cached body is used
test('finding 9 (2026-12-06): a gzip 200, then a 304 labelled gzip with no body, through the real cache path', async () => {
  testHooks.allowLoopback = true
  const body = JSON.stringify([{ id: 1, tag_name: 'v1.0.0', html_url: 'https://github.com/a/b/releases/tag/v1.0.0', body: 'notes' }])
  let n = 0
  const s = await serve((req, res) => {
    n++
    if (req.headers['if-none-match'] === '"v1"') {
      res.writeHead(304, { 'content-encoding': 'gzip', etag: '"v1"' })
      return res.end()
    }
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', etag: '"v1"' })
    res.end(gzipSync(body))
  })
  try {
    const a = await fetchText(`${s.url}/releases`, { conditional: true })
    assert.equal(a.status, 200)
    assert.equal(a.body, body)
    const b = await fetchText(`${s.url}/releases`, { conditional: true })
    assert.equal(b.error, undefined)
    assert.equal(b.notModified, true)
    assert.equal(b.body, body, 'the cached body')
    // a truncated gzip 200 is still refused
    const t = await serve((_req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' })
      res.end(gzipSync(body).subarray(0, 12))
    })
    try {
      await assert.rejects(safeGet(`${t.url}/x`), (e: any) => e instanceof NetError)
    } finally {
      t.server.close()
    }
  } finally {
    s.server.close()
    testHooks.allowLoopback = false
  }
})
