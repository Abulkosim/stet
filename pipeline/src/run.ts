// What every stage gets: the run's id, date and window, config, the writer and verifier, and a
// place to keep its output so the next stage (or a later `--stage=<name>` run) can read it.
//
// Every run has a unique id. Its stage outputs live under data/runs/<date>/<run id>/ and each
// carries the run id; a stage refuses input written by another run.
//
// Lineage: each stage output records the sha256 of every predecessor output it read. Loading a
// stage checks those digests against the files on disk, all the way up: an output built from a
// predecessor that has since been rerun is refused. Rerunning a stage first removes its own
// output and every output downstream of it, so nothing can join a new edit to an old verify.
//
// One run at a time: an OS-held lock (an exclusive SQLite transaction on data/run.lock.db,
// released by the operating system when the process ends, however it ends). There is no lock
// file to half-write and no stale-lock guessing. It is held from before anything is read until
// after publication.
import { readFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { paths, DATA_DIR, ORIGIN_SOURCE, loadSources, loadTopics, loadEditionConfig, localDate, type EditionConfig, type Topic } from './config.ts'
import { writeAtomic, sha256 } from './util.ts'
import type { Source } from './types.ts'
import type { Writer } from './writer/writer.ts'

export { writeAtomic }

/** The stages in order. Rerunning one invalidates the ones after it. */
export const STAGE_ORDER = ['sources', 'fetch', 'noise', 'merge', 'rank', 'fulltext', 'edit', 'write', 'judge', 'verify', 'publish'] as const

export interface RunCtx {
  runId: string
  now: Date
  date: string // the edition's date in the reader's time zone
  window: { from: Date; to: Date }
  dry: boolean
  cfg: EditionConfig
  sources: Source[]
  sourceById: Map<string, Source>
  topics: Topic[]
  writer: Writer
  verifier: Writer // the entailment verifier: same interface, its own model
  dir: string // data/runs/<date>/<run id>/ (data/runs/<date>/dry/<run id>/ for dry runs)
  reads: Record<string, string> // stage -> sha256 of the output file read by the running stage
}

/** A new run id: sortable by start time, unique even for two runs in the same millisecond. */
export function newRunId(now: Date): string {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`
}

export function runsDir(date: string, dry: boolean): string {
  return join(paths.runs, date, dry ? 'dry' : '')
}

export function makeCtx(opts: { now?: Date; dry: boolean; writer: Writer; verifier?: Writer; runId?: string; date?: string }): RunCtx {
  const now = opts.now ?? new Date()
  const cfg = loadEditionConfig()
  const sources = loadSources()
  // the edition's date: the run's local date, or the next one for a run in that edition's lead
  const date = opts.date ?? localDate(now, cfg.timezone)
  const runId = opts.runId ?? newRunId(now)
  if (!/^[0-9TZ]+-[0-9a-f]{6}$/.test(runId)) throw new Error(`bad run id "${runId}"`)
  const dir = join(runsDir(date, opts.dry), runId)
  mkdirSync(dir, { recursive: true })
  return {
    runId,
    now,
    date,
    window: { from: new Date(now.getTime() - cfg.windowHours * 3600e3), to: now },
    dry: opts.dry,
    cfg,
    sources,
    sourceById: new Map([...sources, ORIGIN_SOURCE].map((s) => [s.id, s])),
    topics: loadTopics(),
    writer: opts.writer,
    verifier: opts.verifier ?? opts.writer,
    dir,
    reads: {},
  }
}

interface Saved<T> {
  runId: string
  stage: string
  savedAt: string
  inputs: Record<string, string> // predecessor stage -> sha256 of the output it was built from
  data: T
}

const stageFile = (ctx: Pick<RunCtx, 'dir'>, stage: string) => join(ctx.dir, `${stage}.json`)

/** Before a stage runs: its old output and everything downstream of it are no longer valid. */
export function beginStage(ctx: RunCtx, stage: string) {
  const at = STAGE_ORDER.indexOf(stage as any)
  const gone = at < 0 ? [stage] : STAGE_ORDER.slice(at)
  for (const s of gone) {
    try {
      unlinkSync(stageFile(ctx, s))
    } catch {}
  }
  ctx.reads = {}
}

export function saveStage(ctx: RunCtx, stage: string, data: unknown) {
  const s: Saved<unknown> = { runId: ctx.runId, stage, savedAt: new Date().toISOString(), inputs: { ...ctx.reads }, data }
  ctx.reads = {}
  writeAtomic(stageFile(ctx, stage), JSON.stringify(s, null, 1))
}

/** Read and check one stage output and, recursively, the outputs it was built from. */
function readChecked(ctx: RunCtx, stage: string, seen: Map<string, { digest: string; saved: Saved<unknown> }>): { digest: string; saved: Saved<unknown> } {
  const have = seen.get(stage)
  if (have) return have
  const f = stageFile(ctx, stage)
  if (!existsSync(f)) throw new Error(`stage "${stage}" has no output in run ${ctx.runId} yet; run it first`)
  const raw = readFileSync(f)
  let s: Saved<unknown>
  try {
    s = JSON.parse(raw.toString('utf8'))
  } catch {
    throw new Error(`stage "${stage}" output of run ${ctx.runId} is damaged`)
  }
  if (!s || s.runId !== ctx.runId || s.stage !== stage) throw new Error(`stage "${stage}" output belongs to run ${s?.runId ?? 'unknown'}, not to this run ${ctx.runId}; refusing to mix runs`)
  if (!s.inputs || typeof s.inputs !== 'object') throw new Error(`stage "${stage}" output of run ${ctx.runId} records no lineage (written before lineage existed); rerun it`)
  const r = { digest: sha256(raw), saved: s }
  seen.set(stage, r)
  for (const [pred, digest] of Object.entries(s.inputs)) {
    const p = stageFile(ctx, pred)
    const cur = existsSync(p) ? sha256(readFileSync(p)) : null
    if (cur !== digest) throw new Error(`stage "${stage}" was built from an earlier "${pred}" output than the one on disk; rerun "${stage}" and what follows it`)
    readChecked(ctx, pred, seen)
  }
  return r
}

export function loadStage<T>(ctx: RunCtx, stage: string): T {
  const r = readChecked(ctx, stage, new Map())
  ctx.reads[stage] = r.digest
  return r.saved.data as T
}

/** Record a run so a later `--stage` or `--from` can resume it. */
export function recordRun(ctx: RunCtx) {
  writeAtomic(join(ctx.dir, 'run.json'), JSON.stringify({ runId: ctx.runId, now: ctx.now.toISOString(), date: ctx.date, dry: ctx.dry }))
  writeAtomic(join(runsDir(ctx.date, ctx.dry), 'latest-run.json'), JSON.stringify({ runId: ctx.runId }))
}

/** The run to resume: the one named, else the newest run of that date. */
export function findRun(date: string, dry: boolean, runId?: string): { runId: string; now: Date; date: string } | null {
  const id = runId ?? (() => {
    try {
      return JSON.parse(readFileSync(join(runsDir(date, dry), 'latest-run.json'), 'utf8')).runId as string
    } catch {
      return null
    }
  })()
  if (!id || !/^[0-9TZ]+-[0-9a-f]{6}$/.test(id)) return null
  try {
    const r = JSON.parse(readFileSync(join(runsDir(date, dry), id, 'run.json'), 'utf8'))
    // the saved clock and the saved edition date, both: a 23:55 run for the next date resumes as one
    return { runId: r.runId, now: new Date(r.now), date: typeof r.date === 'string' ? r.date : date }
  } catch {
    return null
  }
}

// ---------- one run at a time ----------
export const LOCK_DB = () => join(DATA_DIR, 'run.lock.db')
const INFO = () => join(DATA_DIR, 'run.lock')
let lockDb: DatabaseSync | null = null

export function lockHeld(): boolean {
  return lockDb !== null
}

/**
 * Take the run lock or throw. The lock is an exclusive transaction on data/run.lock.db: the
 * operating system holds it for this process and drops it when the process ends, so a crashed
 * run never leaves a lock behind and a second process can never see a half-taken one.
 * data/run.lock only says who holds it, for the error message; nothing decides on it.
 */
export function acquireLock(runId: string): () => void {
  if (lockDb) throw new Error('this process already holds the run lock')
  mkdirSync(DATA_DIR, { recursive: true })
  const db = new DatabaseSync(LOCK_DB())
  try {
    db.exec('PRAGMA busy_timeout = 0')
    db.exec('BEGIN EXCLUSIVE')
  } catch (e: any) {
    db.close()
    let who = ''
    try {
      const cur = JSON.parse(readFileSync(INFO(), 'utf8'))
      who = ` (${cur.runId}, pid ${cur.pid})`
    } catch {}
    if (e?.errcode === 5 || /locked|busy/i.test(String(e?.message))) throw new Error(`another run${who} holds ${LOCK_DB()}; one run at a time`)
    throw e
  }
  lockDb = db
  writeAtomic(INFO(), JSON.stringify({ pid: process.pid, runId, at: new Date().toISOString() }))
  let held = true
  return () => {
    if (!held) return
    held = false
    try {
      db.exec('ROLLBACK')
    } catch {}
    try {
      db.close()
    } catch {}
    lockDb = null
  }
}

/**
 * Is an item in the window? A time is compared as an instant, midnight included. A day-precision
 * date covers its whole day. Month, lastmod and missing dates are in the window only when the
 * item was first seen in the window on a later fetch of a source we already knew, i.e. it is new
 * to us; on a source's first fetch nothing undated counts.
 */
export function inWindow(
  it: { published: string | null; date_precision: string | null; first_seen: string },
  sourceFirstFetched: string | null,
  w: { from: Date; to: Date },
): boolean {
  const from = w.from.getTime()
  const to = w.to.getTime()
  const p = it.published ? Date.parse(it.published) : NaN
  const prec = it.date_precision
  if (!Number.isNaN(p) && (prec === 'time' || prec === 'day' || prec === null)) {
    // legacy rows without a precision: a bare midnight was a date
    const dayOnly = prec === 'day' || (prec === null && /T00:00:00(\.000)?Z$/.test(it.published!))
    if (dayOnly) {
      const start = Date.parse(it.published!.slice(0, 10) + 'T00:00:00Z')
      return start + 86400e3 > from && start <= to
    }
    return p >= from && p <= to
  }
  const seen = Date.parse(it.first_seen)
  return !!sourceFirstFetched && Date.parse(sourceFirstFetched) < seen - 1000 && seen >= from && seen <= to
}

export const fmtMs = (ms: number) => (ms >= 10000 ? `${(ms / 1000).toFixed(0)}s` : `${(ms / 1000).toFixed(1)}s`)
