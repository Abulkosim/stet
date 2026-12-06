// What the app shows about the sources and the runs (shared/settings.ts):
// - data/catalog.json: every source the pipeline knows, switched on or not, added by the reader or
//   not, its last good fetch, its last error as a fixed code, its items in the window, its health,
//   and the limits in plain sentences;
// - data/status.json: the last run (running, ok, or failed with a fixed code) and when the next
//   edition is due.
// Every write is atomic and durable (temp file, fsync, rename).
// Health (beyond the contract's fields, in `health`): "failing" after three failed runs in a row;
// "quiet" when a source that published weekly has published nothing for seven days.
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { DATA_DIR, allSources } from './config.ts'
import { openDb } from './db.ts'
import { errorCode } from './codes.ts'
import { writeDurable } from './util.ts'
import type { Source } from './types.ts'
import type { Catalog, RunStatus, SourceStatus } from '../../shared/settings.ts'

export const catalogFile = () => join(DATA_DIR, 'catalog.json')
export const statusFile = () => join(DATA_DIR, 'status.json')

export const LIMITS = [
  "X accounts cannot be followed without X's paid API. Posts arrive two ways: through the AI News issues that link them, and through links you send.",
  'Videos are listed with their title and description, but not transcribed: YouTube refuses transcripts to this server.',
  'A post that X only shows cut short is listed, but never becomes a story on its own.',
]

const DAY = 86400e3
export type Health = 'failing' | 'quiet'

/**
 * "failing" after three failed runs in a row; "quiet" when a weekly publisher has said nothing for
 * seven days. `dates` are publication dates the source itself gave (time or day precision), never
 * when we first saw an entry: an undated page discovered over weeks says nothing about cadence.
 */
export function sourceHealth(state: { consecutive_failures?: number | null } | undefined, dates: number[], now: Date): Health | null {
  return sourceHealthWhy(state, dates, now)?.health ?? null
}
export function sourceHealthWhy(state: { consecutive_failures?: number | null } | undefined, dates: number[], now: Date): { health: Health; why: string } | null {
  const f = state?.consecutive_failures ?? 0
  if (f >= 3) return { health: 'failing', why: `${f} failed runs in a row` }
  if (!dates.length) return null
  const newest = Math.max(...dates)
  const quietDays = Math.floor((now.getTime() - newest) / DAY)
  if (quietDays <= 7) return null
  // weekly: a dated item in at least five of the eight weeks up to its newest one
  const weeks = new Set(dates.filter((t) => t > newest - 56 * DAY).map((t) => Math.floor((newest - t) / (7 * DAY))))
  return weeks.size >= 5 ? { health: 'quiet', why: `published in ${weeks.size} of the 8 weeks before ${new Date(newest).toISOString().slice(0, 10)}, nothing dated in the ${quietDays} days since` } : null
}

export function catalogType(s: Source): string {
  switch (s.type) {
    case 'repo-changelog':
      return 'changelog'
    case 'github-releases':
    case 'github-releases-atom':
      return 'github'
    default:
      return s.type
  }
}

export type SourceEntry = SourceStatus & { health?: Health; healthWhy?: string; failures?: number }

/**
 * Items in the window per source, as the edition counts them: a draft release is never counted
 * (it is not public), so a source whose only entry is a draft has none.
 */
export function windowCounts(window: { source_id: string; noise?: string | null }[]): Map<string, number> {
  const n = new Map<string, number>()
  for (const w of window) if (w.noise !== 'draft') n.set(w.source_id, (n.get(w.source_id) ?? 0) + 1)
  return n
}

export function buildCatalog(o: { now: Date; inWindow: Map<string, number> }): Catalog & { sources: SourceEntry[] } {
  const db = openDb()
  const state = new Map((db.prepare('SELECT id, last_ok_at, last_error, consecutive_failures FROM sources').all() as any[]).map((r) => [r.id as string, r]))
  const since = new Date(o.now.getTime() - 70 * DAY).toISOString()
  const dates = new Map<string, number[]>()
  // publication dates the sources gave, to the day or better; noise (routine releases) counts too
  for (const r of db.prepare("SELECT source_id, published FROM items WHERE published >= ? AND date_precision IN ('time', 'day') AND (noise IS NULL OR noise != 'draft')").all(since) as any[]) {
    const t = Date.parse(r.published)
    if (!Number.isNaN(t) && t <= o.now.getTime()) dates.set(r.source_id, [...(dates.get(r.source_id) ?? []), t])
  }
  const sources: SourceEntry[] = allSources().map(({ source: s, on, error }) => {
    const st = state.get(s.id)
    const health = s.method === 'inbox' || !on ? null : sourceHealthWhy(st, dates.get(s.id) ?? [], o.now)
    const lastError = error ?? (st?.last_error ? errorCode(st.last_error) : undefined)
    return {
      id: s.id,
      name: s.name,
      type: catalogType(s),
      kind: s.kind,
      ...(s.org ? { org: s.org } : {}),
      on,
      added: !!s.added,
      ...(st?.last_ok_at ? { lastOk: st.last_ok_at } : {}),
      ...(lastError ? { lastError } : {}),
      itemsInWindow: on ? (o.inWindow.get(s.id) ?? 0) : 0,
      ...(health ? { health: health.health, healthWhy: health.why } : {}),
      ...(st?.consecutive_failures ? { failures: st.consecutive_failures } : {}),
    }
  })
  return { generatedAt: o.now.toISOString(), sources, limits: LIMITS }
}

export function writeCatalog(c: Catalog) {
  writeDurable(catalogFile(), JSON.stringify(c, null, 1) + '\n')
}

/** A failed stage as a fixed code. */
export const stageError = (stage: string) => `stage-${stage.replace(/[^a-z]/g, '')}`

export type StatusFile = RunStatus & { attempts?: number; lastError?: string; warnings?: string[]; runId?: string }

/** The status file as written, or null when absent or unreadable. */
export function readStatus(): StatusFile | null {
  try {
    const s = JSON.parse(readFileSync(statusFile(), 'utf8'))
    return statusProblems(s).length ? null : s
  } catch {
    return null
  }
}

export function writeStatus(s: StatusFile) {
  writeDurable(statusFile(), JSON.stringify(s, null, 1) + '\n')
}

/** The status file's problems against RunStatus; empty when it matches. */
export function statusProblems(s: any): string[] {
  const out: string[] = []
  const iso = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v))
  if (!s || typeof s !== 'object') return ['not an object']
  if (!iso(s.startedAt)) out.push('startedAt')
  if (s.finishedAt !== undefined && !iso(s.finishedAt)) out.push('finishedAt')
  if (typeof s.ok !== 'boolean') out.push('ok')
  if (typeof s.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.date)) out.push('date')
  if (s.number !== undefined && !Number.isInteger(s.number)) out.push('number')
  if (s.error !== undefined && !(typeof s.error === 'string' && /^[a-z0-9-]+$/.test(s.error))) out.push('error')
  if (s.nextDue !== undefined && !iso(s.nextDue)) out.push('nextDue')
  return out
}
