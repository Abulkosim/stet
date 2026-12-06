// Runs and publication: findings 6, 7 and 18 of docs/reviews/2026-12-05-codex-pipeline.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const DATA = mkdtempSync(join(tmpdir(), 'stet-publish-'))
process.env.STET_DATA_DIR = DATA
const { makeCtx, saveStage, loadStage, acquireLock } = await import('../src/run.ts')
const { openDb } = await import('../src/db.ts')
const { noiseStage } = await import('../src/stages/noise.ts')
const { publishStage, storedEditions, reserveNumber, materialise, readManifest, shortTitle } = await import('../src/stages/publish.ts')
const { validateEdition } = await import('../../shared/edition.ts')
const { FakeWriter } = await import('../src/writer/fake.ts')
const ED = join(DATA, 'editions')
const db = openDb()
const w = new FakeWriter(6)
const ctxAt = (iso: string, runId?: string) => makeCtx({ now: new Date(iso), dry: false, writer: w, runId })

// ---------- finding 6 ----------
test('finding 6: stage outputs live under the run id; a stage refuses another run\'s input', () => {
  const a = ctxAt('2026-12-05T10:00:00Z')
  const b = ctxAt('2026-12-05T10:00:00Z')
  assert.notEqual(a.runId, b.runId)
  assert.notEqual(a.dir, b.dir)
  saveStage(a, 'judge', { stories: ['from A'] })
  assert.throws(() => loadStage(b, 'judge'), /no output in run/)
  copyFileSync(join(a.dir, 'judge.json'), join(b.dir, 'judge.json')) // a morning file left where an afternoon run looks
  assert.throws(() => loadStage(b, 'judge'), /belongs to run .*refusing to mix runs/)
  assert.deepEqual(loadStage(a, 'judge'), { stories: ['from A'] })
})

test('finding 6: one run at a time; a lock left by a dead process is taken over', () => {
  const release = acquireLock('run-1')
  assert.throws(() => acquireLock('run-2'), /holds .*one run at a time/)
  release()
  const r2 = acquireLock('run-2')
  r2()
  // a stale lock (its process is gone) does not block
  const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)']).stdout.toString().trim()
  writeFileSync(join(DATA, 'run.lock'), JSON.stringify({ pid: Number(dead), runId: 'old' }))
  acquireLock('run-3')()
})

// ---------- finding 7 ----------
test('finding 7: a damaged dated file is reported, and numbers are reserved by date in the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stet-ed7-'))
  writeFileSync(join(dir, '2026-12-04.json'), JSON.stringify({ date: '2026-12-04', number: 7 }))
  writeFileSync(join(dir, '2026-12-05.json'), '{"date":"2026-12-05","number":8,"stor')
  const s = storedEditions(dir)
  assert.deepEqual(s.damaged, ['2026-12-05.json'])
  assert.deepEqual(s.editions, [{ date: '2026-12-04', number: 7 }])
  db.exec('DELETE FROM editions')
  db.prepare("INSERT INTO editions (date, number, generated_at, file, hash) VALUES ('2026-12-05', 8, 'x', 'f', 'h')").run()
  // the database still knows No. 8, so the next date gets 9, never 8 again
  assert.equal(reserveNumber('2026-12-06', 'r1', 7), 9)
  assert.equal(reserveNumber('2026-12-06', 'r2', 7), 9, 'a retry of the same date reuses its number')
  assert.equal(reserveNumber('2026-12-07', 'r3', 12), 13, 'a stored file numbered above the database is respected')
  db.exec('DELETE FROM editions')
})

// ---------- finding 18, and finding 8's URL count ----------
const ins = db.prepare(`INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position) VALUES (?, ?, ?, ?, ?, ?, 'time', ?, ?, 'h', NULL, ?, 1, '[]', NULL, NULL, 0, ?, 0)`)
function seed() {
  for (const s of ['openai-news', 'gh-openai-codex', 'github-changelog']) db.prepare('INSERT OR IGNORE INTO sources (id, first_fetched_at) VALUES (?, ?)').run(s, '2026-12-01T00:00:00Z')
  ins.run('openai-news:1', 'openai-news', 'Story one', 'https://openai.com/a?id=1', 'https://openai.com/a?id=1', '2026-12-05T08:00:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'Body one. '.repeat(40), null)
  ins.run('openai-news:2', 'openai-news', 'Story two', 'https://openai.com/a?id=2', 'https://openai.com/a?id=2', '2026-12-05T08:30:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'Body two. '.repeat(40), null)
  ins.run('github-changelog:1', 'github-changelog', 'Hundred', 'https://github.blog/changelog/100%', 'https://github.blog/changelog/100%', '2026-12-05T07:00:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', 'Body three. '.repeat(40), null)
  ins.run('gh:openai/codex:9', 'gh-openai-codex', 'rust-v0.175.0-alpha.1', 'https://github.com/openai/codex/releases/tag/rust-v0.175.0-alpha.1', 'https://github.com/openai/codex/releases/tag/rust-v0.175.0-alpha.1', '2026-12-05T06:00:00Z', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00Z', '', 'prerelease-flag')
}

test('finding 18: counts come from this run\'s own fetch log; finding 8: canonical URLs, no URIError', () => {
  seed()
  const a = ctxAt('2026-12-05T12:00:00Z')
  const log = db.prepare('INSERT INTO fetch_log (run_id, source_id, ok, items, capped) VALUES (?, ?, ?, ?, ?)')
  for (const s of ['openai-news', 'gh-openai-codex', 'github-changelog']) log.run(a.runId, s, 1, 2, 0)
  // a later dry fetch that failed must not change run A's numbers
  log.run('20261205T130000Z-ffffff', 'openai-news', 0, 0, 0)
  const { out } = noiseStage(a)
  assert.equal(out.sourcesRead, 3)
  assert.equal(out.itemsSeen, 4, '?id=1 and ?id=2 are two articles; /100% is counted, not thrown on')
  assert.equal(out.routine, 1)
  assert.equal(out.noise.reduce((n, x) => n + x.count, 0), out.routine, 'the noise lines add up to routine')
  const b = ctxAt('2026-12-05T12:00:00Z')
  assert.throws(() => noiseStage(b), /no fetch log/)
})

// ---------- publication through the manifest ----------
function story(id: string) {
  return {
    id, topic: 'Models', headline: 'OpenAI ships story one',
    delta: { kind: 'added', segments: [{ t: 'text', s: 'OpenAI ' }, { t: 'ins', s: 'now ships story one' }, { t: 'text', s: '.' }] },
    why: 'Why one. Why two.', whatChanged: 'What one. What two.', details: ['Detail one.', 'Detail two.'],
    primary: { name: 'OpenAI news', kind: 'blog', url: 'https://openai.com/a?id=1' }, alsoIn: [], evidence: 'full', readMinutes: 1,
  }
}
function stagesFor(ctx: any, title = 'Story two, with a title that goes on for a long while about many things that do not fit') {
  saveStage(ctx, 'noise', { windowItems: 4, itemsSeen: 4, routine: 1, noise: [{ label: 'openai/codex alpha builds', count: 1 }], sourcesRead: 3 })
  const cand = (storyId: string, primary: string, t: string) => ({ storyId, primary, title: t, members: [primary], attached: [], versions: [], binding: { itemId: primary, url: `https://openai.com/a?id=${primary.slice(-1)}`, method: 'readability', digest: 'd'.repeat(64), file: 'x.txt', evidence: 'full', chars: 400 } })
  saveStage(ctx, 'fulltext', { candidates: [cand('s-one', 'openai-news:1', 'Story one'), cand('s-two', 'openai-news:2', title), cand('s-three', 'github-changelog:1', 'Hundred')] })
  saveStage(ctx, 'edit', { picks: [{ id: 's-one', by: 'editor' }, { id: 's-three', by: 'editor' }], cuts: { 's-two': 'old-news-roundup' }, model: 'm', cached: false, filled: 0 })
  const judged = (id: string) => ({ storyId: id, codePass: true, attempts: [{ failures: [], flags: 0, cached: false, model: 'opus-x', ms: 1 }], result: null, story: story(id), draft: null, texts: [], subjects: ['OpenAI'] })
  saveStage(ctx, 'judge', { stories: [judged('s-one'), judged('s-three')] })
  saveStage(ctx, 'verify', { model: 'sonnet', calls: 2, stories: [
    { storyId: 's-one', pass: true, reason: 'verified', rounds: [{ verdicts: [{ i: 0, field: 'headline', sentence: 'x', cites: 'T1', verdict: 'supported', reason: 'ok' }], pass: true, model: 'sonnet-x', cached: false, ms: 1 }], rewrite: null, draft: null, story: story('s-one'), result: null },
    { storyId: 's-three', pass: false, reason: 'could not verify', rounds: [{ verdicts: [{ i: 0, field: 'headline', sentence: 'x', cites: 'T1', verdict: 'not_stated', reason: 'no' }], pass: false, model: 'sonnet-x', cached: false, ms: 1 }], rewrite: null, draft: null, story: story('s-three'), result: null },
  ] })
}

test('publication: number reserved, archive written, manifest switched, then the app\'s copies; provenance matches', () => {
  db.exec('DELETE FROM editions')
  const a = ctxAt('2026-12-05T12:00:00Z')
  stagesFor(a)
  const r = publishStage(a)
  const m = readManifest(ED)!
  assert.equal(m.runId, a.runId)
  assert.equal(m.number, 1)
  const latest = JSON.parse(readFileSync(join(ED, 'latest.json'), 'utf8'))
  assert.deepEqual(validateEdition(latest), [])
  assert.equal(latest.timezone, 'Asia/Tashkent')
  assert.equal(readFileSync(join(ED, 'latest.json'), 'utf8'), readFileSync(join(ED, m.edition.file), 'utf8'))
  assert.equal(readFileSync(join(ED, `${a.date}.json`), 'utf8'), readFileSync(join(ED, m.edition.file), 'utf8'))
  const prov = JSON.parse(readFileSync(join(ED, `${a.date}.provenance.json`), 'utf8'))
  assert.equal(prov.runId, a.runId)
  assert.equal(prov.generatedAt, latest.generatedAt)
  // only the verified story is published; the other is cut with a fixed reason
  assert.deepEqual(latest.stories.map((s: any) => s.id), ['s-one'])
  assert.deepEqual(latest.trims.map((t: any) => t.why).sort(), ['could not verify', 'roundup of older news'])
  assert.ok(latest.trims.every((t: any) => t.title.length <= 80))
  assert.equal(latest.counts.cut, latest.trims.length + latest.counts.routine)
  assert.ok(r.line.includes('switched manifest.json'))
})

test('publication: a same-day rerun keeps the number and switches edition and provenance together', () => {
  const b = ctxAt('2026-12-05T14:00:00Z')
  stagesFor(b)
  publishStage(b)
  const latest = JSON.parse(readFileSync(join(ED, 'latest.json'), 'utf8'))
  const prov = JSON.parse(readFileSync(join(ED, `${b.date}.provenance.json`), 'utf8'))
  assert.equal(latest.number, 1)
  assert.equal(latest.generatedAt, '2026-12-05T14:00:00.000Z')
  assert.equal(prov.runId, b.runId)
})

test('publication: an older run finishing last does not replace a newer edition', () => {
  const old = ctxAt('2026-12-05T13:00:00Z')
  stagesFor(old)
  assert.throws(() => publishStage(old), /newer edition is already published/)
  assert.equal(JSON.parse(readFileSync(join(ED, 'latest.json'), 'utf8')).generatedAt, '2026-12-05T14:00:00.000Z')
})

test('publication: a stop after the manifest switch is repaired from the manifest', () => {
  writeFileSync(join(ED, 'latest.json'), '{"truncat')
  writeFileSync(join(ED, '2026-12-05.provenance.json'), '{}')
  const fixed = materialise(ED)
  assert.deepEqual(fixed.sort(), ['2026-12-05.provenance.json', 'latest.json'])
  assert.deepEqual(validateEdition(JSON.parse(readFileSync(join(ED, 'latest.json'), 'utf8'))), [])
})

test('publication: a damaged edition of another date stops publication and is named', () => {
  writeFileSync(join(ED, '2026-12-03.json'), '{"date":"2026-12-03","num')
  const c = ctxAt('2026-12-05T15:00:00Z')
  stagesFor(c)
  assert.throws(() => publishStage(c), /damaged edition file in data\/editions: 2026-12-03\.json/)
})

test('trim titles are shortened at a word boundary, never rewritten', () => {
  assert.equal(shortTitle('Short title'), 'Short title')
  const t = shortTitle('Story two, with a title that goes on for a long while about many things that do not fit')
  assert.ok(t.length <= 80 && t.endsWith('…') && 'Story two, with a title that goes on for a long while about many things that do not fit'.startsWith(t.slice(0, -1)))
})
