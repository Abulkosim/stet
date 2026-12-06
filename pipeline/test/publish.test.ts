// Runs and publication: findings 6, 7 and 18 of docs/reviews/2026-12-05-codex-pipeline.md, and
// defects 1 and 2 of docs/reviews/2026-12-06-codex-pipeline-2.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const DATA = mkdtempSync(join(tmpdir(), 'stet-publish-'))
process.env.STET_DATA_DIR = DATA
const { makeCtx, saveStage, loadStage, beginStage, acquireLock } = await import('../src/run.ts')
const { openDb } = await import('../src/db.ts')
const { noiseStage } = await import('../src/stages/noise.ts')
const { publishStage, reserveNumber, readManifest, loadManifest, recoverPublication, committedNumbers, shortTitle, postTrimTitle, RecoveryError } = await import('../src/stages/publish.ts')
const { validateEdition } = await import('../../shared/edition.ts')
const { validateManifest } = await import('../../shared/manifest.ts')
const { FakeWriter } = await import('../src/writer/fake.ts')
const ED = join(DATA, 'editions')
const db = openDb()
const w = new FakeWriter(6)
const ctxAt = (iso: string, runId?: string) => makeCtx({ now: new Date(iso), dry: false, writer: w, runId })
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

/** What the app does (shared/manifest.ts): read the manifest, check the digest, validate. */
function readerView(dir = ED): { number: number; date: string; headlines: string[] } | { error: string } {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    if (validateManifest(m).length) return { error: 'manifest invalid' }
    const b = readFileSync(join(dir, m.edition.file))
    if (sha(b) !== m.edition.sha256) return { error: 'digest' }
    const e = JSON.parse(b.toString('utf8'))
    if (validateEdition(e).length) return { error: validateEdition(e).join('; ') }
    return { number: e.number, date: e.date, headlines: e.stories.map((s: any) => s.headline) }
  } catch (err: any) {
    return { error: String(err?.message ?? err) }
  }
}

// ---------- stage lineage (defect 2) ----------
test('defect 2: a stage records the digests of its inputs; a stage built from an older predecessor is refused', () => {
  const c = ctxAt('2026-12-05T10:00:00Z')
  saveStage(c, 'fulltext', { v: 1 })
  loadStage(c, 'fulltext')
  saveStage(c, 'edit', { picks: ['a'] })
  loadStage(c, 'fulltext')
  loadStage(c, 'edit')
  saveStage(c, 'write', { from: 'edit 1' })
  loadStage(c, 'edit')
  loadStage(c, 'write')
  saveStage(c, 'judge', { j: 1 })
  assert.deepEqual(loadStage(c, 'judge'), { j: 1 })
  // edit is rerun by hand without the stages after it: judge (through write) is now refused
  c.reads = {}
  saveStage(c, 'edit', { picks: ['b'] })
  assert.throws(() => loadStage(c, 'judge'), /built from an earlier "edit" output/)
  assert.throws(() => loadStage(c, 'write'), /built from an earlier "edit" output/)
})

test('defect 2: rerunning a stage removes its output and everything downstream', () => {
  const c = ctxAt('2026-12-05T10:00:00Z')
  for (const s of ['fulltext', 'edit', 'write', 'judge', 'verify']) saveStage(c, s, { s })
  beginStage(c, 'edit')
  assert.ok(existsSync(join(c.dir, 'fulltext.json')))
  for (const s of ['edit', 'write', 'judge', 'verify']) assert.ok(!existsSync(join(c.dir, `${s}.json`)), s)
})

test('finding 6: stage outputs live under the run id; a stage refuses another run\'s input', () => {
  const a = ctxAt('2026-12-05T10:00:00Z')
  const b = ctxAt('2026-12-05T10:00:00Z')
  assert.notEqual(a.runId, b.runId)
  saveStage(a, 'judge', { stories: ['from A'] })
  assert.throws(() => loadStage(b, 'judge'), /no output in run/)
  copyFileSync(join(a.dir, 'judge.json'), join(b.dir, 'judge.json'))
  assert.throws(() => loadStage(b, 'judge'), /belongs to run .*refusing to mix runs/)
  assert.deepEqual(loadStage(a, 'judge'), { stories: ['from A'] })
})

// ---------- the lock (defect 2) ----------
const LOCKER = `
process.env.STET_DATA_DIR = ${JSON.stringify(DATA)}
const { acquireLock } = await import(${JSON.stringify(new URL('../src/run.ts', import.meta.url).href)})
try { acquireLock(process.argv[1]); console.log('got'); } catch (e) { console.log('refused: ' + e.message); process.exit(0) }
setInterval(() => {}, 1000)
`
function locker(id: string): Promise<{ child: ReturnType<typeof spawn>; first: string }> {
  const child = spawn(process.execPath, ['--input-type=module', '-e', LOCKER, id], { stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((r) => child.stdout!.once('data', (d) => r({ child, first: d.toString().trim() })))
}

test('defect 2: one run at a time across two real processes; a killed holder leaves no lock behind', async () => {
  const a = await locker('run-a')
  assert.equal(a.first, 'got')
  const b = await locker('run-b')
  assert.match(b.first, /^refused: another run \(run-a, pid \d+\) holds/)
  assert.throws(() => acquireLock('run-c'), /another run .*one run at a time/)
  a.child.kill('SIGKILL')
  await new Promise((r) => a.child.once('exit', r))
  // no stale-lock guessing: the operating system dropped the lock with the process
  const c = await locker('run-c')
  assert.equal(c.first, 'got')
  c.child.kill('SIGKILL')
  await new Promise((r) => c.child.once('exit', r))
  const release = acquireLock('run-d')
  release()
})

test('defect 2: twenty processes racing for the lock: exactly one gets it', async () => {
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => locker(`race-${i}`)))
  try {
    assert.equal(all.filter((x) => x.first === 'got').length, 1, all.map((x) => x.first).join('\n'))
  } finally {
    for (const x of all) x.child.kill('SIGKILL')
    await Promise.all(all.map((x) => (x.child.exitCode === null ? new Promise((r) => x.child.once('exit', r)) : null)))
  }
})

// ---------- finding 18: counts from the run's snapshot ----------
const ins = db.prepare(`INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position) VALUES (?, ?, ?, ?, ?, ?, 'time', ?, ?, 'h', NULL, ?, 1, '[]', NULL, NULL, 0, ?, 0)`)
function seed() {
  for (const s of ['openai-news', 'gh-openai-codex', 'github-changelog']) db.prepare('INSERT OR IGNORE INTO sources (id, first_fetched_at) VALUES (?, ?)').run(s, '2026-12-01T00:00:00Z')
  ins.run('openai-news:1', 'openai-news', 'Story one', 'https://openai.com/a?id=1', 'https://openai.com/a?id=1', '2026-12-05T08:00:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'Body one. '.repeat(40), null)
  ins.run('openai-news:2', 'openai-news', 'Story two', 'https://openai.com/a?id=2', 'https://openai.com/a?id=2', '2026-12-05T08:30:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'Body two. '.repeat(40), null)
  ins.run('github-changelog:1', 'github-changelog', 'Hundred', 'https://github.blog/changelog/100%', 'https://github.blog/changelog/100%', '2026-12-05T07:00:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'Body three. '.repeat(40), null)
  ins.run('gh:openai/codex:9', 'gh-openai-codex', 'rust-v0.175.0-alpha.1', 'https://github.com/openai/codex/releases/tag/rust-v0.175.0-alpha.1', 'https://github.com/openai/codex/releases/tag/rust-v0.175.0-alpha.1', '2026-12-05T06:00:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', '', 'prerelease-flag')
}
const WINDOW = [
  { id: 'openai-news:1', source_id: 'openai-news', canonical_url: 'https://openai.com/a?id=1', noise: null },
  { id: 'openai-news:2', source_id: 'openai-news', canonical_url: 'https://openai.com/a?id=2', noise: null },
  { id: 'github-changelog:1', source_id: 'github-changelog', canonical_url: 'https://github.blog/changelog/100%', noise: null },
  { id: 'gh:openai/codex:9', source_id: 'gh-openai-codex', canonical_url: 'https://github.com/openai/codex/releases/tag/rust-v0.175.0-alpha.1', noise: 'prerelease-flag' },
]
const fetchOut = (window = WINDOW) => ({ sources: ['openai-news', 'gh-openai-codex', 'github-changelog'].map((id) => ({ id, ok: true, items: 2, newItems: 0, invalid: 0, ms: 1, capped: false })), window, ok: 3, failed: 0, items: 6, newItems: 0, requests: 3, notModified: 0 })

test('finding 18: counts come from the run\'s own snapshot; a later fetch cannot change them', () => {
  seed()
  const a = ctxAt('2026-12-05T12:00:00Z')
  saveStage(a, 'fetch', fetchOut())
  const first = noiseStage(a).out
  assert.equal(first.sourcesRead, 3)
  assert.equal(first.itemsSeen, 4)
  assert.equal(first.distinctUrls, 4, '?id=1 and ?id=2 are two articles; /100% is counted, not thrown on')
  assert.equal(first.routine, 1)
  // a later fetch reclassifies an item and adds one to the window: run A's counts do not move
  db.prepare("UPDATE items SET noise = 'prerelease-tag' WHERE id = 'openai-news:1'").run()
  ins.run('openai-news:3', 'openai-news', 'Story three', 'https://openai.com/a?id=3', 'https://openai.com/a?id=3', '2026-12-05T09:00:00Z', '2026-12-05T13:00:00Z', '2026-12-05T13:00:00Z', 'Body. '.repeat(40), null)
  a.reads = {}
  const again = noiseStage(a).out
  assert.deepEqual({ ...again }, { ...first })
  db.prepare("UPDATE items SET noise = NULL WHERE id = 'openai-news:1'").run()
  db.prepare("DELETE FROM items WHERE id = 'openai-news:3'").run()
  const b = ctxAt('2026-12-05T12:00:00Z')
  assert.throws(() => noiseStage(b), /no output in run/)
})

// ---------- publication through the manifest ----------
function story(id: string, headline = 'OpenAI ships story one') {
  return {
    id, topic: 'Models', headline,
    delta: { kind: 'added', segments: [{ t: 'text', s: 'OpenAI ' }, { t: 'ins', s: 'now ships story one' }, { t: 'text', s: '.' }] },
    why: 'Why one. Why two.', whatChanged: 'What one. What two.', details: ['Detail one.', 'Detail two.'],
    primary: { name: 'OpenAI news', kind: 'blog', url: 'https://openai.com/a?id=1' }, alsoIn: [], evidence: 'full', readMinutes: 1,
  }
}
const cand = (storyId: string, primary: string, t: string, extra: string[] = []) => ({ storyId, primary, title: t, members: [primary, ...extra], attached: [], versions: [], keys: [], score: 1, signals: {}, key: primary, eligible: true, binding: { itemId: primary, url: `https://openai.com/a?id=${primary.slice(-1)}`, method: 'readability', digest: 'd'.repeat(64), file: 'x.txt', evidence: 'full', chars: 400 } })
/** Every stage publish reads, saved in order with lineage, as the CLI would. */
function stagesFor(ctx: any, o: { headline?: string; title?: string; refill?: boolean; cutTitle?: string } = {}) {
  ctx.reads = {}
  saveStage(ctx, 'fetch', fetchOut())
  loadStage(ctx, 'fetch')
  saveStage(ctx, 'noise', { windowItems: 4, itemsSeen: 4, distinctUrls: 4, routine: 1, noise: [{ label: 'openai/codex alpha builds', count: 1 }], sourcesRead: 3, window: WINDOW })
  loadStage(ctx, 'noise')
  // story two and story three merged into one cluster would be one candidate; here they are two,
  // and a fourth cluster ranked below the editor's list becomes a code-assigned trim
  saveStage(ctx, 'rank', { clusters: 3, trains: 0, candidates: [cand('s-one', 'openai-news:1', 'Story one'), cand('s-two', 'openai-news:2', o.title ?? 'Story two, with a title that goes on for a long while about many things that do not fit')], rest: [cand('s-three', 'github-changelog:1', 'Hundred')], hnLookups: 0 })
  loadStage(ctx, 'rank')
  saveStage(ctx, 'fulltext', { candidates: [cand('s-one', 'openai-news:1', 'Story one'), cand('s-two', 'openai-news:2', o.cutTitle ?? 'Story two, with a title that goes on for a long while about many things that do not fit')], fetched: 2, failed: 0 })
  loadStage(ctx, 'fulltext')
  saveStage(ctx, 'edit', { picks: [{ id: 's-one', by: 'editor' }], cuts: { 's-two': 'roundup' }, duplicateOf: {}, model: 'm', cached: false, filled: 0 })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'edit')
  saveStage(ctx, 'write', { stories: [], calls: 0, cachedCalls: 0 })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'write')
  const judged = (id: string) => ({ storyId: id, codePass: true, attempts: [{ failures: [], flags: 0, cached: false, model: 'opus-x', ms: 1 }], result: null, story: story(id, o.headline), draft: null, texts: [], subjects: ['OpenAI'] })
  saveStage(ctx, 'judge', { stories: [judged('s-one')] })
  loadStage(ctx, 'fulltext')
  loadStage(ctx, 'judge')
  const round = { verdicts: [{ i: 0, field: 'headline', sentence: 'x', cites: 'T1', verdict: 'supported', reason: 'ok' }], quote: null, whyExplainsHeadline: { verdict: 'yes', reason: 'ok' }, pass: true, model: 'sonnet-x', cached: false, ms: 1 }
  saveStage(ctx, 'verify', { model: 'sonnet', calls: 1, stories: o.refill
    ? [
        { storyId: 's-one', pass: false, reason: 'failed the writing check', cutCode: 'writing-check', rounds: [{ ...round, whyExplainsHeadline: { verdict: 'no', reason: 'restates' }, pass: false }], editorial: [], rewrite: null, draft: null, story: null, result: null },
        { storyId: 's-two', pass: true, reason: 'verified', refill: { replaces: 's-one' }, written: { attempts: [], texts: [], subjects: ['OpenAI'] }, rounds: [round], rewrite: null, draft: null, story: story('s-two', 'OpenAI ships story two'), result: null },
      ]
    : [{ storyId: 's-one', pass: true, reason: 'verified', rounds: [round], rewrite: null, draft: null, story: story('s-one', o.headline), result: null }],
    refills: o.refill ? [{ storyId: 's-two', replaces: 's-one', published: true }] : [] })
  ctx.reads = {}
}

test('defect 1: publication writes content-addressed files and switches one manifest; no app copies', () => {
  db.exec('DELETE FROM editions')
  const a = ctxAt('2026-12-05T12:00:00Z')
  stagesFor(a)
  const r = publishStage(a)
  const m = readManifest(ED)!
  assert.deepEqual(validateManifest(m), [])
  assert.equal(m.runId, a.runId)
  assert.equal(m.number, 1)
  assert.deepEqual(m.previous, [])
  const edBytes = readFileSync(join(ED, m.edition.file))
  const pvBytes = readFileSync(join(ED, m.provenance.file))
  assert.equal(m.edition.file, `archive/2026-12-05/${sha(edBytes)}.json`, 'named by its own digest')
  assert.equal(m.provenance.file, `archive/2026-12-05/${sha(pvBytes)}.provenance.json`)
  for (const f of ['latest.json', '2026-12-05.json', '2026-12-05.provenance.json']) assert.ok(!existsSync(join(ED, f)), `${f} is not written`)
  const e = JSON.parse(edBytes.toString())
  assert.deepEqual(validateEdition(e), [])
  // every cluster is a story or a trim; the one the editor never saw has the code-assigned reason
  assert.deepEqual(e.stories.map((s: any) => s.id), ['s-one'])
  assert.deepEqual(e.trims.map((t: any) => [t.id, t.why]), [['trim-s-two', 'roundup of other items'], ['trim-s-three', 'below the cut on substance']])
  assert.equal(e.counts.itemsSeen, e.counts.kept + e.counts.cut + e.counts.merged)
  const prov = JSON.parse(pvBytes.toString())
  assert.equal(prov.runId, a.runId)
  assert.ok(prov.lineage.verify && prov.lineage.edit, 'provenance names the stage outputs by digest')
  assert.ok(r.line.includes('switched manifest.json'))
  assert.deepEqual(readerView(), { number: 1, date: '2026-12-05', headlines: ['OpenAI ships story one'] })
})

test('defect 1: a same-day republish keeps the number and replaces the date\'s entry; nothing earlier is rewritten', () => {
  const first = readManifest(ED)!
  const firstBytes = readFileSync(join(ED, first.edition.file))
  const b = ctxAt('2026-12-05T14:00:00Z')
  stagesFor(b, { headline: 'OpenAI ships story one, revised' })
  publishStage(b)
  const m = readManifest(ED)!
  assert.equal(m.number, 1)
  assert.equal(m.runId, b.runId)
  assert.deepEqual(m.previous, [], 'a republish of the same date does not add itself to previous')
  assert.notEqual(m.edition.file, first.edition.file)
  assert.deepEqual(readFileSync(join(ED, first.edition.file)), firstBytes, 'the earlier pair is still on disk, unchanged')
  const prov = JSON.parse(readFileSync(join(ED, m.provenance.file), 'utf8'))
  assert.equal(prov.runId, b.runId)
})

test('defect 1: a run that says what the published edition says leaves the manifest unchanged', () => {
  const before = readFileSync(join(ED, 'manifest.json'))
  const c = ctxAt('2026-12-05T15:00:00Z')
  stagesFor(c, { headline: 'OpenAI ships story one, revised' })
  const r = publishStage(c)
  assert.match(r.line, /unchanged/)
  assert.deepEqual(readFileSync(join(ED, 'manifest.json')), before)
})

test('publication: an older run finishing last does not replace a newer edition', () => {
  const old = ctxAt('2026-12-05T13:00:00Z')
  stagesFor(old, { headline: 'Older' })
  assert.throws(() => publishStage(old), /newer edition is already published/)
})

test('defect 1: a new date moves the current entry to previous: newest first, one per date, at most 30', () => {
  for (let d = 6; d <= 40; d++) {
    const date = new Date(Date.UTC(2026, 11, 5) + (d - 5) * 86400e3)
    const c = ctxAt(date.toISOString().slice(0, 10) + 'T08:00:00Z')
    stagesFor(c, { headline: `Story of ${c.date}` })
    publishStage(c)
  }
  const m = readManifest(ED)!
  assert.equal(m.previous.length, 30)
  assert.equal(new Set(m.previous.map((p) => p.date)).size, 30)
  assert.ok(m.previous.every((p, i) => i === 0 || m.previous[i - 1].date > p.date), 'newest first')
  assert.ok(!m.previous.some((p) => p.date === m.date))
  assert.equal(m.number, 36)
  assert.equal(m.previous[0].number, 35)
})

test('defect 1 and finding 7: rebuilding SQLite from the files never renumbers', () => {
  const m = readManifest(ED)!
  db.exec('DELETE FROM editions') // the database is lost and rebuilt
  const files = committedNumbers(ED)
  // the current date keeps its number, an earlier date keeps its number, a new date gets the next
  assert.equal(reserveNumber(m.date, 'r', files), m.number)
  assert.equal(reserveNumber(m.previous[3].date, 'r', files), m.previous[3].number)
  assert.equal(reserveNumber('2027-02-01', 'r', files), m.number + 1)
  // recovery puts the committed rows back
  db.exec('DELETE FROM editions')
  recoverPublication(ED)
  const row = db.prepare('SELECT number, hash FROM editions WHERE date = ?').get(m.date) as any
  assert.equal(row.number, m.number)
  assert.equal(row.hash, m.edition.sha256)
})

test('defect 1: an interrupted publication (killed between the archive write and the switch) leaves the reader where it was', async () => {
  const before = readerView()
  const manifestBefore = readFileSync(join(ED, 'manifest.json'))
  const c = ctxAt('2027-01-15T08:00:00Z')
  stagesFor(c, { headline: 'Never switched' })
  const pause = join(DATA, 'pause')
  const script = `
process.env.STET_DATA_DIR = ${JSON.stringify(DATA)}
const { makeCtx } = await import(${JSON.stringify(new URL('../src/run.ts', import.meta.url).href)})
const { publishStage } = await import(${JSON.stringify(new URL('../src/stages/publish.ts', import.meta.url).href)})
const { FakeWriter } = await import(${JSON.stringify(new URL('../src/writer/fake.ts', import.meta.url).href)})
publishStage(makeCtx({ now: new Date('2027-01-15T08:00:00Z'), dry: false, writer: new FakeWriter(6), runId: ${JSON.stringify(c.runId)} }))
`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, STET_PAUSE_BEFORE_SWITCH: pause }, stdio: 'inherit' })
  while (!existsSync(`${pause}.ready`)) await new Promise((r) => setTimeout(r, 50))
  const archived = readdirSync(join(ED, 'archive', '2027-01-15'))
  assert.equal(archived.length, 2, 'both archive files were written')
  child.kill('SIGKILL')
  await new Promise((r) => child.once('exit', r))
  assert.deepEqual(readFileSync(join(ED, 'manifest.json')), manifestBefore, 'the manifest was not switched')
  assert.deepEqual(readerView(), before, 'the reader sees exactly what it saw before')
  // the next run recovers and publishes; the orphan pair is simply reused
  recoverPublication(ED)
  publishStage(c)
  assert.deepEqual((readerView() as any).headlines, ['Never switched'])
  assert.equal(readFileSync(join(ED, readManifest(ED)!.edition.file)).length > 0, true)
})

test('defect 1: a damaged manifest is a recovery error with a clear message, never skipped', () => {
  const good = readFileSync(join(ED, 'manifest.json'))
  writeFileSync(join(ED, 'manifest.json'), '{"schema": 2, "date": "2027-01-15", "num')
  assert.throws(() => recoverPublication(ED), (e: any) => e instanceof RecoveryError && /manifest\.json is damaged \(not JSON\)/.test(e.message))
  const m = JSON.parse(good.toString())
  m.edition.sha256 = 'f'.repeat(64)
  writeFileSync(join(ED, 'manifest.json'), JSON.stringify(m))
  assert.throws(() => loadManifest(ED), (e: any) => e instanceof RecoveryError && /does not match its digest/.test(e.message))
  const c = ctxAt('2027-01-16T08:00:00Z')
  stagesFor(c)
  assert.throws(() => publishStage(c), RecoveryError, 'publication stops too')
  writeFileSync(join(ED, 'manifest.json'), good)
})

test('defect 1: an old-layout manifest is migrated; the old app copies are removed once archived', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stet-migrate-'))
  const ed = readFileSync(join(ED, readManifest(ED)!.edition.file), 'utf8')
  const d2 = join(dir, 'archive', JSON.parse(ed).date)
  mkdirSync(d2, { recursive: true })
  const pv = '{"runId":"r"}\n'
  writeFileSync(join(d2, 'r.json'), ed)
  writeFileSync(join(d2, 'r.provenance.json'), pv)
  for (const f of ['latest.json', '2026-12-06.json']) writeFileSync(join(dir, f), ed)
  writeFileSync(join(dir, '2026-12-06.provenance.json'), pv)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ schema: 1, date: JSON.parse(ed).date, number: JSON.parse(ed).number, runId: 'r', generatedAt: JSON.parse(ed).generatedAt, edition: { file: `archive/${JSON.parse(ed).date}/r.json`, sha256: sha(ed) }, provenance: { file: `archive/${JSON.parse(ed).date}/r.provenance.json`, sha256: sha(pv) } }))
  writeFileSync(join(dir, 'manifest.json.tmp-123-abcd'), 'half')
  const did = recoverPublication(dir)
  const m = readManifest(dir)!
  assert.deepEqual(validateManifest(m), [])
  assert.equal(m.edition.file, `archive/${JSON.parse(ed).date}/${sha(ed)}.json`)
  assert.deepEqual(readerView(dir).hasOwnProperty('error'), false)
  assert.deepEqual(readdirSync(dir).sort(), ['archive', 'manifest.json'])
  assert.ok(did.some((l) => l.startsWith('migrated')))
  rmSync(dir, { recursive: true })
})

test('defect 2: publication refuses picks that are not the judged and verified set', () => {
  const c = ctxAt('2027-01-17T08:00:00Z')
  stagesFor(c)
  // a second pick added to edit after write/judge/verify (by hand, without the lineage):
  const f = join(c.dir, 'edit.json')
  const s = JSON.parse(readFileSync(f, 'utf8'))
  s.data.picks.push({ id: 's-two', by: 'editor' })
  writeFileSync(f, JSON.stringify(s))
  assert.throws(() => publishStage(c), /built from an earlier "edit" output|not the picks of this edit/)
})

test('refill: a cut pick keeps its own true reason; the refill takes its place and leaves the trims', () => {
  const c = ctxAt('2027-01-20T08:00:00Z')
  stagesFor(c, { refill: true })
  publishStage(c)
  const m = readManifest(ED)!
  const e = JSON.parse(readFileSync(join(ED, m.edition.file), 'utf8'))
  assert.deepEqual(e.stories.map((s: any) => s.id), ['s-two'])
  assert.deepEqual(e.trims.map((t: any) => [t.id, t.why]), [['trim-s-one', 'Stet could not finish its summary; tried again next run'], ['trim-s-three', 'below the cut on substance']])
  assert.equal(e.counts.itemsSeen, e.counts.kept + e.counts.cut + e.counts.merged)
  const p = JSON.parse(readFileSync(join(ED, m.provenance.file), 'utf8'))
  assert.deepEqual(p.refills.map((r: any) => [r.storyId, r.replaces, r.published]), [['s-two', 's-one', true]])
  assert.equal(p.stories.find((s: any) => s.id === 's-one').verdict, 'failed the writing check')
})

test('E9 trim titles: the original up to 110 characters; shortened only at a clause boundary or before a closing phrase; never on a function word or inside a name', () => {
  assert.equal(shortTitle('Short title'), 'Short title')
  assert.equal(shortTitle('[AINews] Anthropic joins OpenAI and MAI to show its pretraining curve'), 'Anthropic joins OpenAI and MAI to show its pretraining curve')
  assert.equal(shortTitle('Notes on prompt caching | Simon Willison’s Weblog'), 'Notes on prompt caching')
  assert.equal(shortTitle('Claude Code 2.1 - faster hooks'), 'Claude Code 2.1 - faster hooks', 'a dash before real words is kept')
  // titles that fit stay whole: the distinguishing noun is never cut away
  assert.equal(shortTitle('Joint statement from Anthropic and OpenAI on recent advances in cryptography'), 'Joint statement from Anthropic and OpenAI on recent advances in cryptography')
  assert.equal(shortTitle('Commitment tuning: Training reasoning models without annotated rationales'), 'Commitment tuning: Training reasoning models without annotated rationales')
  assert.equal(shortTitle('Use an Admin API key to read usage and cost reports for your organization'), 'Use an Admin API key to read usage and cost reports for your organization')
  // the review's broken endings, from long titles: impossible now
  const long = [
    'Use an Admin API key to read usage and cost reports for every workspace, project and member of your organization in one call',
    'Qwen4 leads the Artificial Analysis Intelligence Index among open-weight models of its size class and beats several larger dense models',
    'We are excited to announce that our newest model is now available to everyone who builds with our platform across every region today',
  ]
  for (const t of long) {
    const s = shortTitle(t)
    assert.ok(s.length <= 110, s)
    assert.ok(t.startsWith(s), s)
    assert.doesNotMatch(s, /(to read|leads the Artificial|^We are)$/, s)
    assert.doesNotMatch(s, /\s(a|an|the|to|of|for|and|or|in|on|we|are|is)$/i, s)
  }
  assert.equal(shortTitle(long[0]), 'Use an Admin API key to read usage and cost reports for every workspace')
  // a post's trim title is its first full sentence
  assert.equal(postTrimTitle('GLM-5.4 scores 42 on the index. More soon https://t.co/x', 'GLM-5.4 scores'), 'GLM-5.4 scores 42 on the index.'.replace(/\.$/, ''))
})

// ---------- review 3, defect 1: durable writes ----------
test('review 3 #1: a short write never reaches the rename; the old file stays whole', async () => {
  const { writeDurable } = await import('../src/util.ts')
  const dir = mkdtempSync(join(tmpdir(), 'stet-durable-'))
  const f = join(dir, 'manifest.json')
  writeFileSync(f, '{"old":1}\n')
  // a filesystem that writes at most 4 bytes per call: the loop must finish the file
  const fs = await import('node:fs')
  const short = { writeSync: (fd: number, b: Buffer, off: number, len: number) => fs.writeSync(fd, b, off, Math.min(4, len)), fsyncSync: fs.fsyncSync }
  writeDurable(f, '{"new":123456}\n', short)
  assert.equal(readFileSync(f, 'utf8'), '{"new":123456}\n')
  // a filesystem that stops writing: the call throws and the old file is untouched, no temp file left
  const stuck = { writeSync: (fd: number, b: Buffer, off: number, len: number) => (off === 0 ? fs.writeSync(fd, b, off, Math.min(4, len)) : 0), fsyncSync: fs.fsyncSync }
  assert.throws(() => writeDurable(f, '{"newer":1}\n', stuck), /short write/)
  assert.equal(readFileSync(f, 'utf8'), '{"new":123456}\n')
  assert.deepEqual(readdirSync(dir), ['manifest.json'])
  // a failed fsync is an error, not a shrug
  const badSync = { writeSync: fs.writeSync as any, fsyncSync: () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) } }
  assert.throws(() => writeDurable(f, '{"x":1}\n', badSync), /EIO/)
  assert.equal(readFileSync(f, 'utf8'), '{"new":123456}\n')
  // a new directory is synced into its parent: every directory created is fsynced via its parent
  const synced: string[] = []
  const watch = { writeSync: fs.writeSync as any, fsyncSync: fs.fsyncSync, syncDir: (d: string) => synced.push(d) }
  writeDurable(join(dir, 'archive', '2026-12-06', 'a.json'), '{}', watch)
  assert.ok(synced.includes(dir) && synced.includes(join(dir, 'archive')) && synced.includes(join(dir, 'archive', '2026-12-06')), synced.join(', '))
})

test('review 3 #1: the archived pair is re-read and checked against its digests before the manifest switches', async () => {
  const { verifyArchived } = await import('../src/stages/publish.ts')
  const dir = mkdtempSync(join(tmpdir(), 'stet-verify-'))
  mkdirSync(join(dir, 'archive', '2026-12-06'), { recursive: true })
  const body = '{"a":1}'
  const ref = { file: `archive/2026-12-06/${sha(body)}.json`, sha256: sha(body) }
  writeFileSync(join(dir, ref.file), body)
  verifyArchived(dir, [ref])
  writeFileSync(join(dir, ref.file), '{"a":')
  assert.throws(() => verifyArchived(dir, [ref]), /does not match/)
})

test('review 3 #5: a resumed run refuses to go on when an item row it snapshotted has changed', async () => {
  const { rowsChangedSinceSnapshot, snapshotRow } = await import('../src/stages/fetch.ts')
  db.prepare(`INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position) VALUES ('snap:1', 's', 'Old title', 'https://s.example/1', 'https://s.example/1', '2026-12-05T00:00:00Z', 'time', 'x', 'x', NULL, 'old body', NULL, 1, '[]', NULL, NULL, 0, NULL, 0)`).run()
  const row: any = db.prepare("SELECT * FROM items WHERE id = 'snap:1'").get()
  const snap = [snapshotRow(row)]
  assert.deepEqual(rowsChangedSinceSnapshot(snap), [])
  db.prepare("UPDATE items SET title = 'Corrected title' WHERE id = 'snap:1'").run()
  assert.deepEqual(rowsChangedSinceSnapshot(snap), ['snap:1'])
  assert.deepEqual(rowsChangedSinceSnapshot([{ id: 'snap:1', source_id: 's', canonical_url: 'x', noise: null }] as any), ['snap:1'], 'a snapshot without row digests cannot vouch for the rows')
})

// review 2026-12-06 finding 8: one post whose whole text is a tag never stops the edition
test('finding 8 (2026-12-06): a cut post titled "[Update]" keeps a title, and the healthy story still publishes', () => {
  assert.equal(shortTitle('[Update]'), '[Update]')
  assert.equal(shortTitle('[AINews] [Update]'), '[AINews] [Update]')
  assert.equal(shortTitle('   '), 'Untitled')
  seed()
  const ctx = ctxAt('2027-02-01T05:00:00Z')
  stagesFor(ctx, { cutTitle: '[Update]' })
  const r = publishStage(ctx)
  assert.ok(!('unchanged' in r.out && r.out.unchanged))
  const e = JSON.parse(readFileSync(join(ED, readManifest(ED)!.edition.file), 'utf8'))
  assert.deepEqual(validateEdition(e), [])
  assert.ok(e.trims.some((t: any) => t.title === '[Update]'))
  assert.equal(e.stories.length, 1)
})
