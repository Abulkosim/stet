// What every stage gets: the run's id, date and window, config, the writer and verifier, and a
// place to keep its output so the next stage (or a later `--stage=<name>` run) can read it.
//
// Every run has a unique id. Its stage outputs live under data/runs/<date>/<run id>/ and each
// carries the run id; a stage refuses input written by another run. One run at a time: a lock
// file in the data folder, taken before anything is read or written.
import { readFileSync, existsSync, mkdirSync, openSync, writeSync, closeSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { paths, DATA_DIR, loadSources, loadTopics, loadEditionConfig, localDate, type EditionConfig, type Topic } from './config.ts'
import { writeAtomic } from './util.ts'
import type { Source } from './types.ts'
import type { Writer } from './writer/writer.ts'

export { writeAtomic }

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
}

/** A new run id: sortable by start time, unique even for two runs in the same millisecond. */
export function newRunId(now: Date): string {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`
}

export function runsDir(date: string, dry: boolean): string {
  return join(paths.runs, date, dry ? 'dry' : '')
}

export function makeCtx(opts: { now?: Date; dry: boolean; writer: Writer; verifier?: Writer; runId?: string }): RunCtx {
  const now = opts.now ?? new Date()
  const cfg = loadEditionConfig()
  const sources = loadSources()
  const date = localDate(now, cfg.timezone)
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
    sourceById: new Map(sources.map((s) => [s.id, s])),
    topics: loadTopics(),
    writer: opts.writer,
    verifier: opts.verifier ?? opts.writer,
    dir,
  }
}

interface Saved<T> {
  runId: string
  stage: string
  savedAt: string
  data: T
}

export function saveStage(ctx: RunCtx, stage: string, data: unknown) {
  const s: Saved<unknown> = { runId: ctx.runId, stage, savedAt: new Date().toISOString(), data }
  writeAtomic(join(ctx.dir, `${stage}.json`), JSON.stringify(s, null, 1))
}

export function loadStage<T>(ctx: RunCtx, stage: string): T {
  const f = join(ctx.dir, `${stage}.json`)
  if (!existsSync(f)) throw new Error(`stage "${stage}" has no output in run ${ctx.runId} yet; run it first`)
  let s: Saved<T>
  try {
    s = JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    throw new Error(`stage "${stage}" output of run ${ctx.runId} is damaged`)
  }
  if (!s || s.runId !== ctx.runId || s.stage !== stage) throw new Error(`stage "${stage}" output belongs to run ${s?.runId ?? 'unknown'}, not to this run ${ctx.runId}; refusing to mix runs`)
  return s.data
}

/** Record a run so a later `--stage` or `--from` can resume it. */
export function recordRun(ctx: RunCtx) {
  writeAtomic(join(ctx.dir, 'run.json'), JSON.stringify({ runId: ctx.runId, now: ctx.now.toISOString(), date: ctx.date, dry: ctx.dry }))
  writeAtomic(join(runsDir(ctx.date, ctx.dry), 'latest-run.json'), JSON.stringify({ runId: ctx.runId }))
}

/** The run to resume: the one named, else the newest run of that date. */
export function findRun(date: string, dry: boolean, runId?: string): { runId: string; now: Date } | null {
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
    return { runId: r.runId, now: new Date(r.now) }
  } catch {
    return null
  }
}

// ---------- one run at a time ----------
const LOCK = () => join(DATA_DIR, 'run.lock')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

/** Take the run lock or throw. A lock left by a process that no longer exists is taken over. */
export function acquireLock(runId: string): () => void {
  mkdirSync(DATA_DIR, { recursive: true })
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(LOCK(), 'wx')
      writeSync(fd, JSON.stringify({ pid: process.pid, runId, at: new Date().toISOString() }))
      closeSync(fd)
      let held = true
      const release = () => {
        if (!held) return
        held = false
        try {
          const cur = JSON.parse(readFileSync(LOCK(), 'utf8'))
          if (cur.pid === process.pid && cur.runId === runId) unlinkSync(LOCK())
        } catch {}
      }
      process.on('exit', release)
      return release
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e
      let cur: any = null
      try {
        cur = JSON.parse(readFileSync(LOCK(), 'utf8'))
      } catch {}
      if (cur && Number.isInteger(cur.pid) && alive(cur.pid)) throw new Error(`another run (${cur.runId}, pid ${cur.pid}) holds ${LOCK()}; one run at a time`)
      try {
        unlinkSync(LOCK())
      } catch {}
    }
  }
  throw new Error(`could not take ${LOCK()}`)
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
