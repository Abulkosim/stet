// data/settings.json over the defaults in config/ (src/config.ts): depth, time zone, topics on or
// off, sources off, sources added. An invalid file is ignored whole, with a recorded reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const DATA = mkdtempSync(join(tmpdir(), 'stet-settings-'))
process.env.STET_DATA_DIR = DATA
mkdirSync(join(DATA, 'reader'), { recursive: true })
const cfg = await import('../src/config.ts')
const { checkSources } = await import('../src/stages/sources.ts')

const base = {
  schemaVersion: 1,
  timezone: 'Europe/Berlin',
  time: '06:30',
  depth: 5,
  topics: [
    { name: 'Agents & coding tools', keywords: ['agent', 'codex'], on: true },
    { name: 'Models', keywords: ['model'], on: true },
    { name: 'Research', keywords: ['paper'], on: false },
  ],
  sourcesOff: ['openai-news', 'yt-fireship'],
  sourcesAdded: [
    { id: 'user-example-blog', name: 'Example blog', type: 'feed', url: 'https://blog.example.org/feed.xml', addedAt: '2026-12-06T00:00:00Z' },
    { id: 'user-some-repo', name: 'some/repo', type: 'github', url: 'https://github.com/some/repo', addedAt: '2026-12-06T00:00:00Z' },
    { id: 'user-a-channel', name: 'A channel', type: 'youtube', url: 'https://www.youtube.com/@achannel', addedAt: '2026-12-06T00:00:00Z' },
  ],
}
const put = (s: unknown) => {
  writeFileSync(join(DATA, 'reader', 'settings.json'), typeof s === 'string' ? s : JSON.stringify(s))
  cfg.resetSettings()
}

test('no settings file: the defaults in config/, and the inbox as a source', () => {
  rmSync(join(DATA, 'reader', 'settings.json'), { force: true })
  cfg.resetSettings()
  const ec = cfg.loadEditionConfig()
  assert.equal(ec.depth, 6)
  assert.equal(ec.timezone, 'Asia/Tashkent')
  assert.equal(cfg.loadTopics().length, 5)
  const ids = cfg.loadSources().map((s) => s.id)
  assert.ok(ids.includes('openai-news') && ids.includes('inbox') && ids.includes('x-ainews'))
  assert.equal(cfg.settingsState().problem, null)
})

test('settings are honoured: depth, time, time zone, topics on, sources off, sources added', () => {
  put(base)
  const ec = cfg.loadEditionConfig()
  assert.equal(ec.depth, 5)
  assert.equal(ec.time, '06:30')
  assert.equal(ec.timezone, 'Europe/Berlin')
  assert.deepEqual(cfg.loadTopics().map((t) => t.name), ['Agents & coding tools', 'Models'])
  const src = cfg.loadSources()
  const ids = src.map((s) => s.id)
  assert.ok(!ids.includes('openai-news') && !ids.includes('yt-fireship'))
  const blog = src.find((s) => s.id === 'user-example-blog')!
  assert.equal(blog.method, 'rss')
  assert.equal(blog.added, true)
  const repo = src.find((s) => s.id === 'user-some-repo')!
  assert.equal(repo.method, 'github-atom', 'an added repository is read without the GitHub token')
  assert.equal(repo.url, 'https://github.com/some/repo/releases.atom')
  assert.equal(repo.repo, 'some/repo')
  assert.equal(src.find((s) => s.id === 'user-a-channel')!.method, 'youtube')
  assert.deepEqual(checkSources(src), [])
  // the catalog sees every source, the ones switched off too
  const all = cfg.allSources()
  assert.equal(all.find((s) => s.source.id === 'openai-news')!.on, false)
  assert.equal(all.find((s) => s.source.id === 'user-example-blog')!.on, true)
})

test('an invalid settings file is ignored whole, with a recorded reason', () => {
  put({ ...base, depth: 12 })
  assert.equal(cfg.loadEditionConfig().depth, 6)
  assert.ok(cfg.loadSources().some((s) => s.id === 'openai-news'))
  assert.match(cfg.settingsState().problem!, /depth/)
  put('{ not json')
  assert.equal(cfg.loadEditionConfig().depth, 6)
  assert.match(cfg.settingsState().problem!, /not JSON/)
})

// review 2026-12-06 finding 13: nothing is half-applied
test('an added source that cannot be read (a GitHub URL that is not a repository) makes the whole file invalid: all defaults, a fixed code', () => {
  put({ ...base, depth: 4, sourcesAdded: [{ id: 'user-bad', name: 'Bad', type: 'github', url: 'https://github.com/only-owner', addedAt: '2026-12-06T00:00:00Z' }] })
  assert.equal(cfg.loadEditionConfig().depth, 6, 'the valid depth change is not applied either')
  assert.ok(!cfg.allSources().some((x) => x.source.id === 'user-bad'))
  assert.ok(cfg.loadSources().some((x) => x.id === 'openai-news'), 'sourcesOff not applied')
  assert.equal(cfg.settingsState().code, 'settings-invalid')
  assert.match(cfg.settingsState().problem!, /sourcesAdded\[0\]\.url: (cannot be followed \()?bad-url/)
  // an X account is not something the pipeline can follow
  put({ ...base, sourcesAdded: [{ id: 'user-x', name: 'X', type: 'feed', url: 'https://x.com/someone', addedAt: '2026-12-06T00:00:00Z' }] })
  assert.match(cfg.settingsState().problem!, /x-not-followable/)
  // a YouTube channel added as a feed is read as a channel: listing only
  put({ ...base, sourcesAdded: [{ id: 'user-yt', name: 'Chan', type: 'feed', url: 'https://www.youtube.com/@achannel', addedAt: '2026-12-06T00:00:00Z' }] })
  assert.equal(cfg.loadSources().find((x) => x.id === 'user-yt')!.method, 'youtube')
  // the name the reader typed is a display name, never the organisation a model is told
  put(base)
  assert.equal(cfg.loadSources().find((x) => x.id === 'user-example-blog')!.org, 'blog.example.org')
  // isPublicHttpUrl refuses an internal name, so validateSettings fails the whole file
  put({ ...base, sourcesAdded: [{ id: 'user-int', name: 'Int', type: 'feed', url: 'http://intranet.local/feed', addedAt: '2026-12-06T00:00:00Z' }] })
  assert.ok(!cfg.loadSources().some((x) => x.id === 'user-int'))
  assert.match(cfg.settingsState().problem!, /sourcesAdded/)
  rmSync(join(DATA, 'reader', 'settings.json'), { force: true })
  cfg.resetSettings()
})
