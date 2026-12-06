// data/catalog.json and data/status.json (src/catalog.ts): every source with its state and health,
// the limits in plain words, the last run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const DATA = mkdtempSync(join(tmpdir(), 'stet-catalog-'))
process.env.STET_DATA_DIR = DATA
mkdirSync(join(DATA, 'reader'), { recursive: true })
const cat = await import('../src/catalog.ts')
const { openDb } = await import('../src/db.ts')
const { resetSettings } = await import('../src/config.ts')

const NOW = new Date('2026-12-06T04:00:00Z')
const DAY = 86400e3

test('health: three failed runs in a row, or quiet for seven days after publishing weekly', () => {
  const weekly = Array.from({ length: 8 }, (_, i) => NOW.getTime() - 9 * DAY - i * 7 * DAY)
  assert.equal(cat.sourceHealth({ consecutive_failures: 3 }, [], NOW), 'failing')
  assert.equal(cat.sourceHealth({ consecutive_failures: 2 }, [NOW.getTime() - DAY], NOW), null)
  assert.equal(cat.sourceHealth({ consecutive_failures: 0 }, weekly, NOW), 'quiet')
  // a source that publishes once a month is not quiet after a week
  assert.equal(cat.sourceHealth({ consecutive_failures: 0 }, [NOW.getTime() - 9 * DAY, NOW.getTime() - 40 * DAY, NOW.getTime() - 70 * DAY], NOW), null)
  // weekly and recent: fine
  assert.equal(cat.sourceHealth({ consecutive_failures: 0 }, weekly.map((t) => t + 5 * DAY), NOW), null)
})

test('the catalog: every source, on or off, added or not, its last fetch as a fixed code, items in the window, health, limits', () => {
  const db = openDb()
  writeFileSync(join(DATA, 'reader', 'settings.json'), JSON.stringify({ schemaVersion: 1, timezone: 'UTC', time: '07:00', depth: 6, topics: [{ name: 'Models', keywords: ['model'], on: true }], sourcesOff: ['openai-news'], sourcesAdded: [{ id: 'user-blog', name: 'A blog', type: 'feed', url: 'https://blog.example.org/feed.xml', addedAt: '2026-12-06T00:00:00Z' }] }))
  resetSettings()
  const up = db.prepare('INSERT OR REPLACE INTO sources (id, first_fetched_at, last_ok_at, last_error, consecutive_failures) VALUES (?, ?, ?, ?, ?)')
  up.run('deepmind-blog', '2026-12-01T00:00:00Z', '2026-12-06T03:00:00Z', null, 0)
  up.run('mistral-news', '2026-12-01T00:00:00Z', '2026-12-02T03:00:00Z', 'network error (timeout)', 3)
  up.run('x-ainews', '2026-12-01T00:00:00Z', '2026-12-06T03:00:00Z', null, 0)
  const c = cat.buildCatalog({ now: NOW, inWindow: new Map([['deepmind-blog', 4], ['x-ainews', 57]]) })
  const by = (id: string) => c.sources.find((s) => s.id === id)!
  assert.equal(by('openai-news').on, false)
  assert.equal(by('user-blog').added, true)
  assert.equal(by('user-blog').type, 'feed')
  assert.equal(by('deepmind-blog').itemsInWindow, 4)
  assert.equal(by('deepmind-blog').lastOk, '2026-12-06T03:00:00Z')
  assert.equal(by('deepmind-blog').lastError, undefined)
  assert.equal(by('mistral-news').lastError, 'timeout')
  assert.equal((by('mistral-news') as any).health, 'failing')
  assert.equal(by('x-ainews').type, 'x-links')
  assert.equal(by('yt-anthropic-ai').type, 'youtube')
  assert.equal(by('inbox').type, 'inbox')
  assert.equal(by('gh-openai-codex').type, 'github')
  assert.ok(c.limits.some((l) => /X/.test(l) && /paid API/.test(l)))
  assert.ok(c.limits.some((l) => /not transcribed/i.test(l)))
  // every value the app reads has its type
  for (const s of c.sources) {
    assert.equal(typeof s.id, 'string')
    assert.equal(typeof s.on, 'boolean')
    assert.equal(typeof s.added, 'boolean')
    assert.ok(Number.isInteger(s.itemsInWindow))
    if (s.lastError !== undefined) assert.match(s.lastError, /^[a-z0-9-]+$/)
  }
  cat.writeCatalog(c)
  assert.deepEqual(JSON.parse(readFileSync(join(DATA, 'catalog.json'), 'utf8')), c)
})

test('status: the last run, a fixed code when it failed, when the next edition is due', () => {
  cat.writeStatus({ startedAt: '2026-12-06T03:00:00.000Z', ok: false, date: '2026-12-06' })
  let s = JSON.parse(readFileSync(join(DATA, 'status.json'), 'utf8'))
  assert.equal(s.finishedAt, undefined)
  cat.writeStatus({ startedAt: '2026-12-06T03:00:00.000Z', finishedAt: '2026-12-06T03:05:00.000Z', ok: true, date: '2026-12-06', number: 2, nextDue: '2026-12-07T07:00:00.000Z' })
  s = JSON.parse(readFileSync(join(DATA, 'status.json'), 'utf8'))
  assert.equal(s.ok, true)
  assert.equal(s.number, 2)
  assert.ok(cat.statusProblems(s).length === 0)
  assert.ok(cat.statusProblems({ ok: 'yes' }).length > 0)
  assert.equal(cat.stageError('verify'), 'stage-verify')
  assert.ok(!existsSync(join(DATA, 'status.json.tmp')))
})

// review 2026-12-06 finding 18: cadence claims rest on publication dates, never on when we first saw an entry
test('quiet: undated entries discovered over five weeks never make a source "quiet"', () => {
  const db = openDb()
  const ins = db.prepare("INSERT OR REPLACE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, links, inline_is_primary, prerelease, position) VALUES (?, 'cursor-changelog', 't', ?, ?, NULL, NULL, ?, ?, '[]', 0, 0, 0)")
  for (let w = 1; w <= 6; w++) {
    const seen = new Date(NOW.getTime() - (8 + w * 7) * DAY).toISOString()
    ins.run(`cc-undated-${w}`, `https://cursor.com/changelog#${w}`, `https://cursor.com/changelog#${w}`, seen, seen)
  }
  const c = cat.buildCatalog({ now: NOW, inWindow: new Map() })
  assert.equal((c.sources.find((s) => s.id === 'cursor-changelog') as any).health, undefined)
  // the same entries with real weekly publication dates are quiet, with the reason said
  const dated = db.prepare("UPDATE items SET published = first_seen, date_precision = 'day' WHERE id LIKE 'cc-undated-%'")
  dated.run()
  const c2 = cat.buildCatalog({ now: NOW, inWindow: new Map() })
  const cc = c2.sources.find((s) => s.id === 'cursor-changelog') as any
  assert.equal(cc.health, 'quiet')
  assert.match(cc.healthWhy, /published in \d of the 8 weeks/)
})
