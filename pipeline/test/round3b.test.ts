// Round three (code side) of docs/reviews/2026-12-06-codex-pipeline-6.md, at the boundaries Codex
// names: the published edition and its receipts, the tick and the CLI as processes, the real store,
// the real extractor behind a local HTTP server, and the real writer process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, existsSync, rmSync, readdirSync, appendFileSync, chmodSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'

const ROOT = join(import.meta.dirname, '..')
const CLI = join(ROOT, 'src', 'cli.ts')
const TICK = join(ROOT, 'scripts', 'tick.ts')
const DATA = mkdtempSync(join(tmpdir(), 'stet-round3b-'))
process.env.STET_DATA_DIR = DATA
process.env.STET_ISOLATED = '1'
delete process.env.STET_LIVE_DATA_DIR
mkdirSync(join(DATA, 'reader'), { recursive: true })
const CONF = mkdtempSync(join(tmpdir(), 'stet-round3b-conf-'))
cpSync(join(ROOT, '..', 'config'), CONF, { recursive: true })
process.env.STET_CONFIG_DIR = CONF
// a child run gets a config with no sources but the inbox: nothing it does reaches the network
const CONF_EMPTY = mkdtempSync(join(tmpdir(), 'stet-round3b-conf0-'))
cpSync(join(ROOT, '..', 'config'), CONF_EMPTY, { recursive: true })
writeFileSync(join(CONF_EMPTY, 'sources.json'), '[]')

const { openDb } = await import('../src/db.ts')
const db = openDb()
const ib = await import('../src/inbox.ts')
const { makeCtx, saveStage, loadStage } = await import('../src/run.ts')
const { FakeWriter } = await import('../src/writer/fake.ts')
const { storeSource, snapshotRow, rowsChangedSinceSnapshot } = await import('../src/stages/fetch.ts')
const { noiseStage } = await import('../src/stages/noise.ts')
const { publishStage } = await import('../src/stages/publish.ts')
const { windowItems, getItem } = await import('../src/items.ts')
const { resetSettings } = await import('../src/config.ts')
const { testHooks } = await import('../src/net.ts')
const { XSession, storePost } = await import('../src/x.ts')
const ED = join(DATA, 'editions')
const FILE = join(DATA, 'reader', 'links.jsonl')
const idOf = (u: string) => ib.itemIdForKey(ib.linkKey(u)!)
const live = () => {
  const m = JSON.parse(readFileSync(join(ED, 'manifest.json'), 'utf8'))
  return { m, e: JSON.parse(readFileSync(join(ED, m.edition.file), 'utf8')), pv: JSON.parse(readFileSync(join(ED, m.provenance.file), 'utf8')) }
}
const stateOf = (u: string) => JSON.parse(readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8')).links[u]

/** A clean slate: no items, texts, receipts or editions. */
function fresh() {
  db.exec("DELETE FROM items; DELETE FROM texts; DELETE FROM inbox_links; DELETE FROM inbox_bad; DELETE FROM inbox_keys; DELETE FROM editions; DELETE FROM kv WHERE key LIKE 'inbox:%'")
  rmSync(ED, { recursive: true, force: true })
  mkdirSync(ED, { recursive: true })
  writeFileSync(FILE, '')
  rmSync(join(DATA, 'reader', 'settings.json'), { force: true })
  resetSettings()
}

const article = async (it: any) => ({ itemId: it.id, url: it.url, ok: true, method: 'readability', evidence: 'full' as const, ms: 1, textLen: 400, snippetLen: 0, text: `Body of ${it.url}. `.repeat(20), pageTitle: `Page ${it.url}`, links: [] })

/** Links appended to the reader's file, read by the real inbox and stored by the real fetch stage. */
async function send(urls: string[], now: Date, deps: any = {}) {
  appendFileSync(FILE, urls.map((url) => JSON.stringify({ url, addedAt: now.toISOString() }) + '\n').join(''))
  const ctx = makeCtx({ now, dry: false, writer: new FakeWriter(6) })
  db.prepare('INSERT OR IGNORE INTO sources (id) VALUES (?)').run('inbox')
  const got = await ib.fetchInbox(ib.INBOX_SOURCE, { window: ctx.window, now }, { file: FILE, article, ...deps })
  storeSource(ctx, got)
  return got
}

/** A feed item of a configured source, stored as the fetch stage stores it. */
function feedItem(id: string, url: string, published: string, now: Date, o: any = {}) {
  const ctx = makeCtx({ now, dry: false, writer: new FakeWriter(6) })
  db.prepare('INSERT OR IGNORE INTO sources (id) VALUES (?)').run('openai-news')
  return storeSource(ctx, { id: 'openai-news', type: 'feed', method: 'rss', ok: true, itemCount: 1, newestDate: null, ms: 0, items: [{ id, sourceId: 'openai-news', title: `Entry ${id}`, url, canonicalUrl: url, published, datePrecision: 'time', summaryText: 'The feed copy.', contentText: 'The feed copy, a few words.', inlineIsPrimary: true, links: [], contentHash: 'h1', ...o }], extra: { emptyOk: true } } as any)
}

/**
 * One run from its window on: the real window query and snapshot, the real noise stage, one
 * candidate per item of the window (no merging), the story picked, the rest cut, then the real
 * publication. Returns the context.
 */
function run(now: Date, storyItem: string, o: { binding?: (id: string) => any } = {}) {
  const ctx: any = makeCtx({ now, dry: false, writer: new FakeWriter(6) })
  ctx.reads = {}
  const window = windowItems(ctx).map(snapshotRow)
  saveStage(ctx, 'fetch', { sources: [], window, ok: 1, failed: 0, items: window.length, newItems: 0, requests: 0, notModified: 0 })
  ctx.reads = {}
  saveStage(ctx, 'noise', noiseStage(ctx).out)
  const ids = (loadStage(ctx, 'noise') as any).window.filter((w: any) => !w.noise).map((w: any) => w.id as string)
  const cand = (id: string, i: number) => {
    const r = getItem(id)!
    const storyId = id === storyItem ? 's-story' : `s-${i}`
    return { storyId, primary: id, title: r.title, members: [id], attached: [], versions: [], keys: [], score: 1, signals: {}, key: id, eligible: true, binding: o.binding?.(id) ?? { itemId: id, url: r.url, method: 'readability', digest: 'd'.repeat(64), file: 'x.txt', evidence: 'full', chars: 400 } }
  }
  const cands = ids.map(cand)
  saveStage(ctx, 'rank', { clusters: cands.length, trains: 0, candidates: cands, rest: [], hnLookups: 0 })
  loadStage(ctx, 'rank')
  saveStage(ctx, 'fulltext', { candidates: cands, fetched: cands.length, failed: 0 })
  loadStage(ctx, 'fulltext')
  saveStage(ctx, 'edit', { picks: [{ id: 's-story', by: 'editor' }], cuts: Object.fromEntries(cands.filter((c: any) => c.storyId !== 's-story').map((c: any) => [c.storyId, 'below-cut'])), duplicateOf: {}, model: 'm', cached: false, filled: 0 })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'edit')
  saveStage(ctx, 'write', { stories: [], calls: 0, cachedCalls: 0 })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'write')
  const p = getItem(storyItem)!
  const story = {
    id: 's-story', topic: 'Models', headline: 'OpenAI ships the story',
    delta: { kind: 'added', segments: [{ t: 'text', s: 'OpenAI ' }, { t: 'ins', s: 'now ships the story' }, { t: 'text', s: '.' }] },
    why: 'Why one. Why two.', whatChanged: 'What one. What two.', details: ['Detail one.', 'Detail two.'],
    primary: { name: 'OpenAI news', kind: 'blog', url: o.binding?.(storyItem)?.url ?? p.url }, alsoIn: [], evidence: 'full', readMinutes: 1,
  }
  saveStage(ctx, 'judge', { stories: [{ storyId: 's-story', codePass: true, attempts: [], result: null, story, draft: null, texts: [], subjects: ['OpenAI'] }] })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'judge')
  const round = { verdicts: [], quote: null, whyExplainsHeadline: { verdict: 'yes', reason: 'ok' }, pass: true, model: 'sonnet-x', cached: false, ms: 1 }
  saveStage(ctx, 'verify', { model: 'sonnet', calls: 1, stories: [{ storyId: 's-story', pass: true, reason: 'verified', rounds: [round], rewrite: null, draft: null, story, result: null }], refills: [] })
  ctx.reads = {}
  publishStage(ctx)
  return ctx
}

/** A local HTTP server for the real fetchers (net.ts allows loopback only under its test hook). */
function serve(handler: (req: any, res: any) => void): Promise<{ url: string; server: Server }> {
  return new Promise((resolve) => {
    const server = createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, server }))
  })
}

test('a page of invalid releases reports the rejected count', async () => {
  const { fetchSource } = await import('../src/fetchSource.ts')
  const s = await serve((_q, res) => res.end('[{"id":1}]'))
  testHooks.allowLoopback = true
  try {
    const result = await fetchSource({ id: 'gh', method: 'github-api', url: s.url } as any)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'no valid items (1 invalid)')
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections()
    s.server.close()
  }
})

test('fetch counts invalid releases from the first page and the latest release', async () => {
  const { fetchStage } = await import('../src/stages/fetch.ts')
  const pre = { id: 1, tag_name: 'v1.0.0-rc.1', html_url: 'https://github.com/o/r/releases/tag/v1.0.0-rc.1' }
  const s = await serve((req, res) => res.end(JSON.stringify(req.url === '/releases/latest' ? { id: 3 } : [pre, { id: 2 }])))
  testHooks.allowLoopback = true
  try {
    fresh()
    const ctx = makeCtx({ now: new Date('2026-12-06T01:00:00Z'), dry: true, writer: new FakeWriter(6) })
    ctx.sources = [{ ...ctx.sourceById.get('gh-openai-codex')!, url: s.url + '/releases' }]
    const { out, line } = await fetchStage(ctx)
    assert.equal(out.sources[0].items, 1)
    assert.equal(out.sources[0].invalid, 2)
    assert.match(line, /2 invalid dropped/)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections()
    s.server.close()
  }
})

// ---------- P1: a receipt can stop publication ----------

test('P1 receipt: a sent article read before the inbox was switched off stays waiting; the edition with one story and no merged items publishes', async () => {
  fresh()
  const SENT = 'https://blog.example.org/read-then-off'
  // read on Dec 5; the run that would have placed it failed before publication
  await send([SENT], new Date('2026-12-05T10:00:00Z'))
  assert.equal(ib.inboxState().links[SENT].status, 'waiting')
  // then the inbox is switched off
  writeFileSync(join(DATA, 'reader', 'settings.json'), JSON.stringify({ schemaVersion: 1, timezone: 'Asia/Tashkent', time: '07:00', depth: 6, topics: [{ name: 'Models', keywords: ['model'], on: true }], sourcesOff: ['inbox'], sourcesAdded: [] }))
  resetSettings()
  const NOW = new Date('2026-12-06T04:00:00Z')
  feedItem('openai-news:healthy', 'https://openai.com/healthy', '2026-12-05T20:00:00.000Z', NOW)
  run(NOW, 'openai-news:healthy')
  const { e, pv } = live()
  assert.deepEqual(e.counts, { ...e.counts, itemsSeen: 1, kept: 1, cut: 0, merged: 0 })
  assert.equal(e.trims.length, 0, 'no trim for a link this run did not count')
  assert.deepEqual(pv.inbox, [])
  assert.equal(ib.inboxState().links[SENT].status, 'waiting', 'it waits for an edition that has its item')
  fresh()
})

test('P1 receipt: a same-day replacement after a placed link aged out of the window places it again and the counts reconcile', async () => {
  fresh()
  const SENT = 'https://blog.example.org/aged'
  // read on Dec 3; placed by the 07:00 edition of Dec 6 (still waiting, so still in the window)
  await send([SENT], new Date('2026-12-03T10:00:00Z'))
  feedItem('openai-news:a', 'https://openai.com/a', '2026-12-05T20:00:00.000Z', new Date('2026-12-06T02:00:00Z'))
  run(new Date('2026-12-06T02:00:00Z'), 'openai-news:a')
  const first = live()
  const r1 = first.pv.inbox.find((r: any) => r.key === ib.linkKey(SENT))
  assert.equal(r1.where, 'cut')
  // replaced at 17:00 the same day: the read is now more than 48 hours old
  feedItem('openai-news:b', 'https://openai.com/b', '2026-12-06T10:00:00.000Z', new Date('2026-12-06T12:00:00Z'))
  run(new Date('2026-12-06T12:00:00Z'), 'openai-news:b')
  const { m, e, pv } = live()
  assert.equal(m.generatedAt, '2026-12-06T12:00:00.000Z', 'the replacement published')
  assert.equal(e.counts.itemsSeen, e.counts.kept + e.counts.cut + e.counts.merged)
  const r2 = pv.inbox.find((r: any) => r.key === ib.linkKey(SENT))
  assert.ok(e.trims.some((t: any) => t.id === r2.trimId && t.url === SENT), 'placed in the edition that is live')
  assert.deepEqual({ where: ib.inboxState().links[SENT].where, trimId: (ib.inboxState().links[SENT] as any).trimId }, { where: 'cut', trimId: r2.trimId })
  fresh()
})

// ---------- P1: a new alias of a placed link ----------

const fx = (id: string, handle: string, text: string) => JSON.stringify({ code: 200, status: { id, text, author: { screen_name: handle, name: handle }, created_at: 'Fri Dec 05 19:21:03 +0000 2026', raw_text: { facets: [] } } })

test('P1 alias: a short link to a post already placed is read where the post is, and the unchanged edition is left alone', async () => {
  fresh()
  const POST = 'https://x.com/dev/status/2128932614069447001'
  const SHORT = 'https://short.example.org/p1'
  const NOW = new Date('2026-12-06T02:00:00Z')
  const postGet = async () => ({ status: 200, body: fx('2128932614069447001', 'dev', 'The post the reader sent, long enough to be read whole today.') })
  await send([POST], NOW, { postGet, session: new XSession() })
  feedItem('openai-news:a', 'https://openai.com/a', '2026-12-05T20:00:00.000Z', NOW)
  run(NOW, 'openai-news:a')
  const before = live()
  const placed = ib.inboxState().links[POST] as any
  assert.equal(placed.status, 'read')
  // the reader sends a short link to the same post; the run reruns the same day
  const LATER = new Date('2026-12-06T03:00:00Z')
  const redirect = async (it: any) => ({ itemId: it.id, url: it.url, ok: false, method: 'none', reason: 'media-url', mediaUrl: POST, ms: 1, textLen: 0, snippetLen: 0 })
  await send([SHORT], LATER, { article: redirect, postGet, session: new XSession() })
  run(LATER, 'openai-news:a')
  const after = live()
  assert.equal(after.m.edition.sha256, before.m.edition.sha256, 'the visible edition is unchanged')
  const alias = ib.inboxState().links[SHORT] as any
  assert.equal(alias.status, 'read')
  assert.deepEqual([alias.edition, alias.where, alias.trimId, alias.storyId], [placed.edition, placed.where, placed.trimId, placed.storyId], 'the same destination as the post')
  fresh()
})

// ---------- P1: a replay of an obsolete revision ----------

test('P1 replay: the tick replays the revision that is live when it holds the lock, not the one it first read', async () => {
  fresh()
  const SENT = 'https://blog.example.org/moved'
  await send([SENT], new Date('2026-12-06T01:00:00Z'))
  feedItem('openai-news:a', 'https://openai.com/a', '2026-12-05T20:00:00.000Z', new Date('2026-12-06T01:00:00Z'))
  // revision A: the sent article is a cut
  run(new Date('2026-12-06T02:00:00Z'), 'openai-news:a')
  assert.equal(live().pv.inbox[0].where, 'cut')
  // the tick reads manifest A, then waits before the lock
  const pause = join(DATA, 'tick-pause')
  const child = spawn(process.execPath, [TICK, '--now=2026-12-06T10:00:00+05:00'], { cwd: ROOT, env: { ...process.env, STET_CONFIG_DIR: CONF_EMPTY, STET_PAUSE_BEFORE_TICK_LOCK: pause, GH_TOKEN: 'unused' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout!.on('data', (d) => (out += d))
  child.stderr!.on('data', (d) => (out += d))
  const done = new Promise<number>((r) => child.on('close', (c) => r(c ?? 1)))
  for (let i = 0; i < 600 && !existsSync(`${pause}.ready`); i++) await new Promise((r) => setTimeout(r, 50))
  assert.ok(existsSync(`${pause}.ready`), out)
  // a run replaces it with revision B: the sent article is the story
  run(new Date('2026-12-06T03:00:00Z'), idOf(SENT))
  const b = live()
  assert.equal(b.pv.inbox[0].where, 'story')
  writeFileSync(`${pause}.go`, '')
  assert.equal(await done, 0, out)
  assert.match(out, /already published/)
  const st = stateOf(SENT)
  assert.deepEqual([st.where, st.storyId], ['story', 's-story'], 'the reader is pointed at the live story')
  const row = db.prepare('SELECT edition_sha FROM inbox_keys WHERE key = ?').get(ib.linkKey(SENT)) as any
  assert.equal(row.edition_sha, b.m.edition.sha256)
  fresh()
})

// ---------- P1: the state writer and a short write ----------

test('P1 state: a short write never leaves damaged JSON; every receipt reaches the state file whole', async () => {
  fresh()
  const urls = Array.from({ length: 30 }, (_, i) => `https://blog.example.org/short-${i}`)
  await send(urls, new Date('2026-12-06T01:00:00Z'))
  const real = ib.stateIo.writeSync
  // at most 7 bytes a call, as a full disk or a signal can make writeSync do
  ib.stateIo.writeSync = (fd: number, buf: Buffer, off: number, len: number) => writeSync(fd, buf, off, Math.min(len, 7))
  try {
    assert.equal(ib.writeInboxState(), null)
  } finally {
    ib.stateIo.writeSync = real
  }
  const st = JSON.parse(readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8'))
  for (const u of urls) assert.equal(st.links[u].status, 'waiting', u)
  // a write that makes no progress fails and leaves the good file as it was
  const good = readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8')
  ib.stateIo.writeSync = () => 0
  try {
    assert.equal(ib.writeInboxState(), 'inbox-state-write-failed')
  } finally {
    ib.stateIo.writeSync = real
  }
  assert.equal(readFileSync(join(DATA, 'inbox', 'state.json'), 'utf8'), good)
  fresh()
})

// ---------- P1: the live data folder ----------

test('P1 live folder: STET_DATA_DIR alone, as deployed, is live: --now and --dry run on a copy; only STET_ISOLATED=1 runs in place', () => {
  const EXT = mkdtempSync(join(tmpdir(), 'stet-srv-data-'))
  mkdirSync(join(EXT, 'editions'), { recursive: true })
  writeFileSync(join(EXT, 'editions', 'marker'), 'live')
  const env: any = { ...process.env, STET_DATA_DIR: EXT, STET_CONFIG_DIR: CONF_EMPTY, GH_TOKEN: 'unused' }
  delete env.STET_ISOLATED
  delete env.STET_LIVE_DATA_DIR
  for (const args of [['--now=2026-12-20T08:00:00Z'], ['--dry']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 120000 })
    assert.match(r.stdout, /running on a copy of the data folder at /, `${args}: ${r.stdout}${r.stderr}`)
    assert.ok(!existsSync(join(EXT, 'status.json')), `${args}: no status written to the live folder`)
    assert.deepEqual(readdirSync(join(EXT, 'runs')).length, 0, `${args}: no run stored in the live folder`)
    assert.ok(!existsSync(join(EXT, 'stet.db')), `${args}: the live database was never opened for writing`)
  }
  // the tick on a simulated clock does not settle receipts or state in the live folder either
  const t = spawnSync(process.execPath, [TICK, '--now=2026-12-20T00:30:00Z'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60000 })
  assert.equal(t.status, 0, t.stdout + t.stderr)
  assert.ok(!existsSync(join(EXT, 'inbox', 'state.json')))
  // an isolated folder is said explicitly, and then used as it is
  const r = spawnSync(process.execPath, [CLI, '--now=2026-12-20T08:00:00Z'], { cwd: ROOT, env: { ...env, STET_ISOLATED: '1' }, encoding: 'utf8', timeout: 120000 })
  assert.doesNotMatch(r.stdout, /running on a copy/)
  assert.ok(existsSync(join(EXT, 'status.json')))
})

// ---------- P1: the writer's login ----------

test('P1 login: "MCP connection failed" with "Not logged in to Linear" on the next line is not a logout; the next story is still written', async () => {
  const { interpret, ClaudeCliWriter, writerAuthFailed, resetWriterAuth } = await import('../src/writer/claudeCli.ts')
  const env = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'MCP connection failed\nNot logged in to Linear' })
  assert.deepEqual(interpret(1, env, {}), { ok: false, code: 'cli-error' })
  assert.deepEqual(interpret(1, 'MCP connection failed\nNot logged in to Linear', {}), { ok: false, code: 'exit-nonzero' })
  assert.deepEqual(interpret(1, JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' }), {}, 'warning: MCP linear\nNot logged in · Please run /login'), { ok: false, code: 'cli-error' })
  // the CLI's own complete diagnostics still are
  assert.deepEqual(interpret(1, JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }), {}), { ok: false, code: 'writer-auth' })
  assert.deepEqual(interpret(1, JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'x', api_error_status: 401 }), {}), { ok: false, code: 'writer-auth' })
  const dir = mkdtempSync(join(tmpdir(), 'stet-fakeclaude3-'))
  const bin = join(dir, 'claude')
  const ok = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { headline: 'Story two' }, modelUsage: { 'claude-x': {} } })
  writeFileSync(bin, `#!/bin/sh
if grep -q two; then
  echo '${ok}'
  exit 0
fi
printf '%s\\n' '${env.replace(/'/g, "'\\''")}'
exit 1
`)
  chmodSync(bin, 0o755)
  resetWriterAuth()
  const w = new ClaudeCliWriter({ model: 'sonnet', timeoutSec: 10, bin })
  await assert.rejects(w.complete('s', 'story one', { type: 'object' }, 'one'), (e: any) => e.code === 'cli-error')
  assert.equal(writerAuthFailed(), false, 'not latched')
  assert.deepEqual(await w.complete('s', 'story two', { type: 'object' }, 'two'), { headline: 'Story two' })
  resetWriterAuth()
})

// ---------- P1: a dated changelog entry ----------

const MD = `# Changelog

## Dec 4

- The \`--legacy\` flag is removed from the CLI; scripts that pass it now fail.

## Dec 3

- The \`--legacy\` flag is added to the CLI, so old scripts keep working.

## Dec 2

- Nothing else.
`
const HTML = `<html><head><title>Changelog</title></head><body><main>
<h1>Changelog</h1>
<h2 id="dec-4">Dec 4</h2><p>The --legacy flag is removed from the CLI; scripts that pass it now fail.</p>
<h2 id="dec-3">Dec 3</h2><p>The --legacy flag is added to the CLI, so old scripts keep working.</p>
<h2 id="dec-1">Dec 1</h2><p>Short.</p>
<h2 id="older">Older</h2>
${'<p>Filler paragraph about other things on this page, long enough for Readability. </p>'.repeat(10)}
</main></body></html>`

test('P1 entry: #dec-3 of a markdown or HTML changelog is the Dec 3 entry only; a missing or short entry is unavailable, never the whole page', async () => {
  const { fetchFullText } = await import('../src/fullText.ts')
  testHooks.allowLoopback = true
  const s = await serve((req, res) => {
    if (req.url.startsWith('/log.md')) return res.writeHead(200, { 'content-type': 'text/markdown' }).end(MD)
    res.writeHead(200, { 'content-type': 'text/html' }).end(HTML)
  })
  const src: any = { id: 'inbox', name: 'Links', method: 'inbox', url: 'https://stet.invalid/inbox', kind: 'blog', org: 'You' }
  const read = (url: string) => fetchFullText({ id: 'i', sourceId: 'inbox', title: '', url, canonicalUrl: url, published: null, links: [] } as any, src)
  try {
    for (const page of ['log.md', 'log.html']) {
      const d3 = await read(`${s.url}/${page}#dec-3`)
      assert.equal(d3.ok, true, page)
      assert.equal(d3.evidence, 'full')
      assert.match(d3.text!, /flag is added/, page)
      assert.doesNotMatch(d3.text!, /removed|Dec 4/, `${page}: nothing of Dec 4`)
      const d4 = await read(`${s.url}/${page}#dec-4`)
      assert.match(d4.text!, /removed/)
      assert.doesNotMatch(d4.text!, /flag is added/, `${page}: nothing of Dec 3`)
      const missing = await read(`${s.url}/${page}#dec-9`)
      assert.equal(missing.ok, false, `${page}: an entry that is not there`)
      assert.ok(!missing.text, 'no text at all, not the whole page')
    }
    const short = await read(`${s.url}/log.html#dec-1`)
    assert.equal(short.ok, false)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections()
    s.server.close()
  }
  // the two entries are two items, each with its anchor in its identity
  fresh()
  const got = await send(['https://changes.example.org/log#dec-3', 'https://changes.example.org/log#dec-4'], new Date('2026-12-06T01:00:00Z'))
  const rows = got.items.map((i) => getItem(i.id)!)
  assert.deepEqual(rows.map((r) => r.canonical_url).sort(), ['https://changes.example.org/log#dec-3', 'https://changes.example.org/log#dec-4'])
  fresh()
})

// ---------- P1: credits (JSON-LD authors, a byline bound to its body) ----------

test('P1 credit: every JSON-LD author is kept, and a bound body keeps the byline read with it after a newer fetch', async () => {
  const { ensureText, textRecForDigest, getText } = await import('../src/texts.ts')
  const page = (authors: string, body: string) => `<html><head><title>Joint statement</title><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article', author: JSON.parse(authors) })}</script></head><body><article><h1>Joint statement</h1>${`<p>${body} </p>`.repeat(12)}</article></body></html>`
  let version = 1
  testHooks.allowLoopback = true
  const s = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(version === 1 ? page('[{"@type":"Person","name":"Alice Smith"},{"@type":"Person","name":"Bob Jones"}]', 'We, the signatories, state this together.') : page('[{"@type":"Person","name":"Carol King"}]', 'A revised text by one author only.')))
  try {
    fresh()
    const NOW = new Date('2026-12-06T01:00:00Z')
    feedItem('openai-news:joint', `${s.url}/joint`, '2026-12-05T20:00:00.000Z', NOW, { inlineIsPrimary: false, contentHash: 'v1' })
    const src: any = { id: 'openai-news', name: 'OpenAI news', method: 'rss', url: 'https://openai.com/news/rss.xml', kind: 'blog', org: 'OpenAI' }
    const first = await ensureText(getItem('openai-news:joint')!, src, NOW)
    assert.equal(first.page_byline, 'Alice Smith and Bob Jones')
    const three = (await import('../src/fullText.ts')).ldAuthors('<script type="application/ld+json">{"author":[{"name":"A"},{"name":"B"},"C"]}</script>')
    assert.equal(three, 'A, B and C')
    // the page changes, and a later run fetches the new body
    version = 2
    db.prepare("UPDATE items SET content_hash = 'v2' WHERE id = 'openai-news:joint'").run()
    const second = await ensureText(getItem('openai-news:joint')!, src, NOW)
    assert.notEqual(second.digest, first.digest)
    assert.equal(getText('openai-news:joint')!.page_byline, 'Carol King')
    // a story still bound to the first body gets the first body's byline, never Carol's
    assert.deepEqual(textRecForDigest('openai-news:joint', first.digest), { page_byline: 'Alice Smith and Bob Jones', page_site: null })
    assert.deepEqual(textRecForDigest('openai-news:joint', second.digest), { page_byline: 'Carol King', page_site: null })
    assert.equal(textRecForDigest('openai-news:joint', 'e'.repeat(64)), undefined)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections()
    s.server.close()
    fresh()
  }
})

// ---------- P1: an RSS redirect to a post ----------

test('P1 redirect: a feed article that redirects to Alice\'s post keeps her credit and URL after an unchanged feed refresh; the run can still resume', async () => {
  const { ensureText, getText, bindingOf } = await import('../src/texts.ts')
  const { buildTexts } = await import('../src/story.ts')
  const ID = '2128932614069447101'
  const ALICE = `https://x.com/alice/status/${ID}`
  // Alice's post, already read (no request reaches X)
  storePost(ID, { post: { id: ID, headId: ID, url: ALICE, handle: 'alice', name: 'Alice', createdAt: '2026-12-05T18:00:00.000Z', posts: [{ id: ID, text: 'We measured a 40% drop in latency on the new runtime, across all three workloads we run in production. '.repeat(3) }], links: [], evidence: 'full', route: 'fxtwitter' } as any }, new Date('2026-12-06T00:00:00Z'))
  testHooks.allowLoopback = true
  let hits = 0
  const s = await serve((_q, res) => {
    hits++
    res.writeHead(302, { location: ALICE }).end()
  })
  try {
    fresh()
    const NOW = new Date('2026-12-06T01:00:00Z')
    const URL1 = `${s.url}/news/runtime`
    const feed = { inlineIsPrimary: false, contentHash: 'h-feed', meta: undefined }
    feedItem('openai-news:redir', URL1, '2026-12-05T20:00:00.000Z', NOW, feed)
    const ctx: any = makeCtx({ now: NOW, dry: false, writer: new FakeWriter(6) })
    const snap = windowItems(ctx).map(snapshotRow)
    const src = ctx.sourceById.get('openai-news')
    // the run reads the article: it is Alice's post
    const rec = await ensureText(getItem('openai-news:redir')!, src, NOW)
    assert.equal(rec.url, ALICE, 'the text is the post, at its own URL')
    assert.equal(JSON.parse(getItem('openai-news:redir')!.meta!).by, '@alice')
    assert.deepEqual(rowsChangedSinceSnapshot(snap), [], "the run's own resolution does not stop a resume")
    // the next run: the feed refreshes the unchanged entry, then the text is reused
    const LATER = new Date('2026-12-06T02:00:00Z')
    feedItem('openai-news:redir', URL1, '2026-12-05T20:00:00.000Z', LATER, feed)
    const m = JSON.parse(getItem('openai-news:redir')!.meta ?? '{}')
    assert.deepEqual([m.kind, m.by], ['post', '@alice'], 'the refresh does not make it an article of the feed again')
    const ctx2: any = makeCtx({ now: LATER, dry: false, writer: new FakeWriter(6) })
    const snap2 = windowItems(ctx2).map(snapshotRow)
    const again = await ensureText(getItem('openai-news:redir')!, src, LATER)
    assert.equal(again.digest, rec.digest)
    assert.equal(hits, 1, 'reused, not fetched again')
    assert.deepEqual(rowsChangedSinceSnapshot(snap2), [])
    // the credit the writer is given, and the published URL and credit of its trim
    const binding = bindingOf(getText('openai-news:redir'))!
    const texts = buildTexts({ storyId: 's', primary: 'openai-news:redir', members: ['openai-news:redir'], attached: [], versions: [], signals: {}, binding } as any, ctx2)
    assert.match(texts[0].credit ?? '', /alice/i, `credit: ${texts[0].credit}`)
    assert.doesNotMatch(texts[0].credit ?? '', /OpenAI/)
    feedItem('openai-news:story', 'https://openai.com/other', '2026-12-05T21:00:00.000Z', LATER)
    run(LATER, 'openai-news:story', { binding: (id) => (id === 'openai-news:redir' ? binding : undefined) })
    const { e } = live()
    const trim = e.trims.find((t: any) => t.id === 'trim-s-1' || t.url === ALICE)
    assert.equal(trim?.url, ALICE, JSON.stringify(e.trims))
    assert.match(trim.source, /alice/i)
  } finally {
    testHooks.allowLoopback = false
    s.server.closeAllConnections()
    s.server.close()
    fresh()
  }
})

// ---------- P2 ----------

test('P2 videos: forty feed entries for one uncached video and one other video: two reads, and the other video is read', async () => {
  const media = await import('../src/media.ts')
  db.exec("DELETE FROM kv WHERE key LIKE 'listing:%'")
  const FEED: any = { id: 'some-feed', name: 'Some feed', type: 'feed', method: 'rss', url: 'https://feed.example.org/rss', kind: 'blog', org: 'Example' }
  const NOW = new Date('2026-12-06T04:00:00Z')
  const entry = (id: string, v: string) => ({ id, sourceId: FEED.id, title: `Entry ${id}`, url: `https://www.youtube.com/watch?v=${v}`, canonicalUrl: `https://www.youtube.com/watch?v=${v}`, published: '2026-12-05T10:00:00.000Z', datePrecision: 'time', summaryText: 's', contentText: 's', inlineIsPrimary: true, links: [], contentHash: id })
  const items = [...Array.from({ length: 40 }, (_, i) => entry(`dup:${i}`, 'dddddddddd1')), entry('other', 'ooooooooooo')]
  let reads = 0
  const get = async (u: string) => {
    reads++
    await new Promise((r) => setTimeout(r, 5))
    const v = new URL(decodeURIComponent(new URL(u).searchParams.get('url')!)).searchParams.get('v')
    return { status: 200, body: JSON.stringify({ title: `Talk ${v}`, author_name: 'Chan' }) }
  }
  const out = await media.routeMedia(items as any, FEED, NOW, { get, budget: new media.ListingBudget(40), window: { from: new Date('2026-12-04T04:00:00Z'), to: NOW } })
  assert.equal(reads, 2)
  assert.equal(out.find((x) => x.id === 'other')!.title, 'Talk ooooooooooo')
  assert.ok(out.filter((x) => x.id.startsWith('dup:')).every((x) => x.title === 'Talk dddddddddd1'))
})

test('P2 cache: a cached answer that says post A but holds only post B is not A: A is read again', async () => {
  const { getPosts } = await import('../src/x.ts')
  const A = '2128932614069447201', B = '2128932614069447202'
  db.prepare("INSERT OR REPLACE INTO x_posts (id, ok, json, route, fetched_at) VALUES (?, 1, ?, 'fx', '2026-12-06T03:00:00.000Z')").run(A, JSON.stringify({ id: A, headId: B, handle: 'bob', url: `https://x.com/bob/status/${B}`, createdAt: '2026-12-05T02:00:00.000Z', posts: [{ id: B, text: "Bob's words, not Alice's" }], links: [], evidence: 'full', route: 'fxtwitter' }))
  let reads = 0
  const got = await getPosts([{ id: A, handle: 'alice' }], new Date('2026-12-06T04:00:00Z'), { get: async () => (reads++, { status: 200, body: fx(A, 'alice', 'Alice wrote these words herself, long enough to read.') }), session: new XSession(), pauseMs: 0 })
  assert.equal(reads, 1, 'read again')
  assert.equal(got.posts[0].handle, 'alice')
  assert.ok(!JSON.stringify(got.posts[0]).includes("Bob's words"))
})

test('rank: build metadata does not put a newer patch behind an older one', async () => {
  const { rankStage } = await import('../src/stages/rank.ts')
  fresh()
  const now = new Date('2026-12-06T01:00:00Z')
  const ctx = makeCtx({ now, dry: true, writer: new FakeWriter(6) })
  const versions = ['2.1.39', '2.1.40+build.5']
  for (const version of versions) feedItem(version, `https://news.example/log#v${version}`, '2026-12-05T10:00:00Z', now, { product: 'widget', version })
  saveStage(ctx, 'merge', { clusters: versions.map((id) => ({ members: [id], attached: [], keys: [] })) })
  const { out } = await rankStage(ctx)
  assert.equal(out.candidates[0].primary, versions[1])
  assert.deepEqual(out.candidates[0].versions, [versions[1], versions[0]])
})

test('a damaged list of item links does not block reading or comparing stories', async () => {
  const { ensureText } = await import('../src/texts.ts')
  const { sameStory } = await import('../src/stages/edit.ts')
  fresh()
  const now = new Date('2026-12-06T01:00:00Z')
  const ctx = makeCtx({ now, dry: true, writer: new FakeWriter(6) })
  const candidate = (id: string): any => ({ primary: id, members: [id], attached: [], title: id, versions: [] })
  for (const id of ['first', 'second']) feedItem(id, `https://news.example/${id}`, '2026-12-05T10:00:00Z', now)
  db.prepare("UPDATE items SET links = '{' WHERE id = 'first'").run()
  const text = await ensureText(getItem('first')!, ctx.sourceById.get('openai-news')!, now)
  assert.equal(text.ok, 1)
  assert.equal(sameStory(candidate('first'), candidate('second')), false)
})

test('P2 merge: a damaged texts.links field costs nothing to the merge stage', async () => {
  fresh()
  const { mergeStage } = await import('../src/stages/merge.ts')
  const NOW = new Date('2026-12-06T04:00:00Z')
  feedItem('openai-news:m1', 'https://openai.com/m1', '2026-12-05T20:00:00.000Z', NOW)
  feedItem('openai-news:m2', 'https://openai.com/m2', '2026-12-05T21:00:00.000Z', NOW)
  db.prepare("INSERT OR REPLACE INTO texts (item_id, url, ok, method, chars, evidence, content_hash, links, fetched_at) VALUES ('openai-news:m1', 'https://openai.com/m1', 1, 'readability', 10, 'full', 'h1', '{not json', ?)").run(NOW.toISOString())
  const changed = (db.prepare("SELECT changes() AS n").get() as any).n
  assert.equal(changed, 1, 'the damaged row is there')
  db.prepare("INSERT OR REPLACE INTO texts (item_id, url, ok, method, chars, evidence, content_hash, links, fetched_at) VALUES ('openai-news:m2', 'https://openai.com/m2', 1, 'readability', 10, 'full', 'h1', '{\"a\":1}', ?)").run(NOW.toISOString())
  const ctx: any = makeCtx({ now: NOW, dry: false, writer: new FakeWriter(6) })
  ctx.reads = {}
  saveStage(ctx, 'fetch', { sources: [], window: windowItems(ctx).map(snapshotRow), ok: 1, failed: 0, items: 2, newItems: 0, requests: 0, notModified: 0 })
  ctx.reads = {}
  saveStage(ctx, 'noise', noiseStage(ctx).out)
  ctx.reads = {}
  const { out } = await mergeStage(ctx)
  assert.equal(out.corpus, 2)
  assert.ok(out.clusters.length >= 1)
  fresh()
})

test('settings: a source whose only entry in the window is a draft shows no item in the catalog', async () => {
  fresh()
  const { buildCatalog, windowCounts } = await import('../src/catalog.ts')
  const NOW = new Date('2026-12-06T04:00:00Z')
  const ctx: any = makeCtx({ now: NOW, dry: false, writer: new FakeWriter(6) })
  db.prepare('INSERT OR IGNORE INTO sources (id) VALUES (?)').run('gh-openai-codex')
  storeSource(ctx, { id: 'gh-openai-codex', type: 'github-api', method: 'github-api', ok: true, itemCount: 1, newestDate: null, ms: 0, items: [{ id: 'gh-openai-codex:draft', sourceId: 'gh-openai-codex', title: 'secret draft', url: 'https://github.com/openai/codex/releases/tag/untagged-1', canonicalUrl: 'https://github.com/openai/codex/releases/tag/untagged-1', published: '2026-12-05T20:00:00.000Z', datePrecision: 'time', contentText: 'notes', inlineIsPrimary: true, links: [], noise: 'draft', contentHash: 'd' }], extra: { emptyOk: true } } as any)
  const window = windowItems(ctx).map(snapshotRow)
  assert.ok(window.some((w) => w.id === 'gh-openai-codex:draft'), 'the raw window holds it')
  const c = buildCatalog({ now: NOW, inWindow: windowCounts(window) })
  assert.equal(c.sources.find((s) => s.id === 'gh-openai-codex')!.itemsInWindow, 0)
  fresh()
})
