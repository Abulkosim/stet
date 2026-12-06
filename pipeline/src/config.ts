// Paths and configuration. STET_DATA_DIR moves the data folder (the live one, unless STET_ISOLATED=1
// or STET_LIVE_DATA_DIR says otherwise), STET_CONFIG_DIR the config folder (tests use both).
// The defaults are the hand-edited files in config/; the reader's data/reader/settings.json (written
// by the app, the only writer of data/reader/; the pipeline only reads there) is read over them: time zone, edition time, depth, topics on or off,
// sources off, sources added. A settings file that fails validateSettings is ignored whole, never
// half-applied, and the reason is kept for status.json and the run line.
import { readFileSync, mkdirSync, existsSync, mkdtempSync, cpSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import type { Source } from './types.ts'
import { validateSettings, isPublicHttpUrl, type Settings, type AddedSource } from '../../shared/settings.ts'

export const ROOT = resolve(import.meta.dirname, '..', '..')
export const DATA_DIR = process.env.STET_DATA_DIR ? resolve(process.env.STET_DATA_DIR) : join(ROOT, 'data')
export const CONFIG_DIR = process.env.STET_CONFIG_DIR ? resolve(process.env.STET_CONFIG_DIR) : join(ROOT, 'config')

/**
 * The folder the published edition lives in: the configured data folder (STET_DATA_DIR, else
 * data/), unless STET_LIVE_DATA_DIR names another one. A folder is isolated (a test's or a scratch
 * copy's own) only when that is said: STET_ISOLATED=1, or STET_LIVE_DATA_DIR naming another folder.
 * A dry run or an injected clock on the live folder runs on a copy of it (src/cli.ts).
 */
export const LIVE_DATA_DIR = process.env.STET_LIVE_DATA_DIR ? resolve(process.env.STET_LIVE_DATA_DIR) : DATA_DIR
export const isLiveDataDir = () => process.env.STET_ISOLATED !== '1' && DATA_DIR === LIVE_DATA_DIR

/**
 * A fresh copy of the live data folder for a dry run or an injected clock: the database through
 * SQLite's own copy (VACUUM INTO, consistent while another process writes), the rest as files.
 */
export function scratchCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'stet-scratch-'))
  cpSync(DATA_DIR, dir, { recursive: true, filter: (src) => !/(?:stet\.db(?:-wal|-shm)?|run\.lock(?:\.db)?)$/.test(src) })
  if (existsSync(join(DATA_DIR, 'stet.db'))) {
    const db = new DatabaseSync(join(DATA_DIR, 'stet.db'), { readOnly: true })
    try {
      db.exec(`VACUUM INTO '${join(dir, 'stet.db').replace(/'/g, "''")}'`)
    } finally {
      db.close()
    }
  }
  return dir
}

export const paths = {
  db: join(DATA_DIR, 'stet.db'),
  editions: join(DATA_DIR, 'editions'),
  texts: join(DATA_DIR, 'texts'),
  cache: join(DATA_DIR, 'cache'),
  runs: join(DATA_DIR, 'runs'),
  // the app's folder: the pipeline reads it and never writes there
  reader: join(DATA_DIR, 'reader'),
}
for (const p of [paths.editions, paths.texts, paths.cache, paths.runs]) mkdirSync(p, { recursive: true })

export interface Topic {
  name: string // plain words shown in the edition
  keywords: string[] // lower-case; a match in title or opening text raises the rank
}

export interface EditionConfig {
  timezone: string // the reader's time zone; the edition's date is the local date
  time: string // HH:MM local, when the edition is meant to be read (not used by the pipeline yet)
  depth: number // number of stories
  windowHours: number
  candidates: number // clusters kept after ranking
  model: string // claude CLI model alias for the editor and the writer
  verifierModel: string // claude CLI model alias for the entailment verifier; a different model from the writer's
  writerTimeoutSec: number
}

const readJson = (f: string) => JSON.parse(readFileSync(join(CONFIG_DIR, f), 'utf8'))

// ---------- the reader's settings ----------

export const settingsFile = () => join(DATA_DIR, 'reader', 'settings.json')
type SettingsState = { settings: Settings | null; problem: string | null; code: 'settings-invalid' | null }
let settingsCache: SettingsState | null = null

/**
 * The reader's settings if the file is there and valid; otherwise null and, for a bad file, why.
 * Valid means the shared contract (validateSettings) and what only the pipeline can check: every
 * added source is a source it can read (a feed, a YouTube channel, a GitHub repository at its URL)
 * and no id is taken by a built-in source. Any problem: all defaults, nothing half-applied, and the
 * fixed code "settings-invalid".
 */
export function settingsState(): SettingsState {
  if (settingsCache) return settingsCache
  const f = settingsFile()
  if (!existsSync(f)) return (settingsCache = { settings: null, problem: null, code: null })
  const bad = (why: string): SettingsState => (settingsCache = { settings: null, problem: `data/reader/settings.json ignored: ${why}`, code: 'settings-invalid' })
  let s: any
  try {
    s = JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return bad('not JSON')
  }
  const p = validateSettings(s)
  if (p.length) return bad(p.slice(0, 3).join('; '))
  const builtIn = new Set([...(readJson('sources.json') as Source[]).map((x) => x.id), INBOX_SOURCE.id])
  const sem: string[] = []
  for (const [i, a] of (s.sourcesAdded as AddedSource[]).entries()) {
    if (builtIn.has(a.id)) sem.push(`sourcesAdded[${i}].id: taken by a built-in source`)
    const r = addedSource(a)
    if ('error' in r) sem.push(`sourcesAdded[${i}].url: ${r.error}`)
  }
  if (sem.length) return bad(sem.slice(0, 3).join('; '))
  return (settingsCache = { settings: s as Settings, problem: null, code: null })
}
/** Read the settings file again on next use (tests, and the tick between runs). */
export function resetSettings() {
  settingsCache = null
}

/** The inbox: links the reader sent (src/inbox.ts). A built-in source, on unless switched off. */
export const INBOX_SOURCE: Source = { id: 'inbox', name: 'Links you sent', type: 'inbox', method: 'inbox', url: 'https://stet.invalid/inbox', kind: 'blog', org: 'You', weight: 1 }

/**
 * F4: the page a relay post links as the work it reports (a paper, a blog post, a repository).
 * Never fetched as a feed and never listed in Settings: only fulltext reads one page through it,
 * and the page's own byline or site is its speaker.
 */
export const ORIGIN_SOURCE: Source = { id: 'origin', name: 'Linked page', type: 'page', method: 'html-list', url: 'https://stet.invalid/origin', kind: 'blog', org: '', weight: 1, added: true }

/**
 * A source the reader added, as the fetchers read it, or why it cannot be read. A repository is
 * read through its public releases feed, never with the GitHub token.
 */
export function addedSource(a: AddedSource): { source: Source } | { error: string } {
  if (!isPublicHttpUrl(a.url)) return { error: 'bad-url' }
  const host = new URL(a.url).hostname.toLowerCase()
  // the reader typed the name: it is a display name, never a subject or an organisation a model
  // is told as fact; the organisation is the site's host name
  const common = { id: a.id, name: a.name, url: a.url, org: host.replace(/^www\./, ''), added: true, weight: 0.8 }
  // a media URL is classified by what it is, whatever type the reader picked
  const yt = /(^|\.)youtube\.com$/.test(host)
  if (/(^|\.)(x|twitter)\.com$/.test(host)) return { error: 'x-not-followable' }
  if (a.type === 'youtube' || (a.type === 'feed' && yt && !/^\/feeds\//.test(new URL(a.url).pathname))) {
    if (!yt) return { error: 'bad-url' }
    // a channel page only: /@handle, /channel/UC..., /c/name or /user/name (never a search, a
    // video or a playlist)
    const path = new URL(a.url).pathname
    if (!/^\/(?:@[\w.-]{1,100}|channel\/UC[\w-]{22}|c\/[\w.-]{1,100}|user\/[\w.-]{1,100})\/?(?:videos\/?)?$/.test(path)) return { error: 'bad-url' }
    return { source: { ...common, type: 'youtube', method: 'youtube', kind: 'video', org: 'YouTube', weight: 0.6 } }
  }
  if (a.type === 'feed' && yt) {
    // a YouTube feed URL names its channel: read it as a channel (listing only)
    const ch = new URL(a.url).searchParams.get('channel_id')
    if (!ch || !/^UC[\w-]{22}$/.test(ch)) return { error: 'bad-url' }
    return { source: { ...common, type: 'youtube', method: 'youtube', kind: 'video', org: 'YouTube', channelId: ch, url: `https://www.youtube.com/channel/${ch}`, weight: 0.6 } }
  }
  if (a.type === 'feed') return { source: { ...common, type: 'feed', method: 'rss', kind: 'blog' } }
  const u = new URL(a.url)
  const m = u.pathname.match(/^\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/)
  if (u.hostname.toLowerCase() !== 'github.com' || !m) return { error: 'bad-url' }
  const repo = `${m[1]}/${m[2]}`
  return { source: { ...common, type: 'github-releases-atom', method: 'github-atom', url: `https://github.com/${repo}/releases.atom`, repo, kind: 'release', org: m[1], productName: m[2] } }
}

/** Every source the pipeline knows, switched on or not: config/, the inbox, and the reader's. */
export function allSources(): { source: Source; on: boolean; error?: string }[] {
  const st = settingsState().settings
  const off = new Set(st?.sourcesOff ?? [])
  const out: { source: Source; on: boolean; error?: string }[] = []
  for (const s of [...(readJson('sources.json') as Source[]), INBOX_SOURCE]) out.push({ source: s, on: s.enabled !== false && !off.has(s.id) })
  const ids = new Set(out.map((o) => o.source.id))
  for (const a of st?.sourcesAdded ?? []) {
    if (ids.has(a.id)) continue
    ids.add(a.id)
    const r = addedSource(a)
    if ('source' in r) out.push({ source: r.source, on: !off.has(a.id) })
    else out.push({ source: { id: a.id, name: a.name, type: 'feed', method: 'rss', url: a.url, kind: 'blog', org: 'unknown', added: true }, on: false, error: r.error })
  }
  return out
}

export function loadSources(): Source[] {
  return allSources().filter((s) => s.on).map((s) => s.source)
}
export function loadTopics(): Topic[] {
  const st = settingsState().settings
  if (st) return st.topics.filter((t) => t.on).map((t) => ({ name: t.name, keywords: t.keywords }))
  return readJson('topics.json').topics
}
export function loadEditionConfig(): EditionConfig {
  const d: EditionConfig = { timezone: 'Asia/Tashkent', time: '07:00', depth: 6, windowHours: 48, candidates: 25, model: 'opus', verifierModel: 'sonnet', writerTimeoutSec: 300 }
  const st = settingsState().settings
  return { ...d, ...readJson('edition.json'), ...(st ? { timezone: st.timezone, time: st.time, depth: st.depth } : {}) }
}

/** The reader's local date (YYYY-MM-DD) in a time zone. */
export function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
