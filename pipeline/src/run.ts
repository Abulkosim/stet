// What every stage gets: the run's date and window, config, the writer, and a place to keep
// its output so the next stage (or a later `--stage=<name>` run) can read it.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { paths, loadSources, loadTopics, loadEditionConfig, localDate, type EditionConfig, type Topic } from './config.ts'
import type { Source } from './types.ts'
import type { Writer } from './writer/writer.ts'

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
  dir: string // data/runs/<date>/ (data/runs/<date>/dry/ for dry runs)
}

export function makeCtx(opts: { now?: Date; dry: boolean; writer: Writer }): RunCtx {
  const now = opts.now ?? new Date()
  const cfg = loadEditionConfig()
  const sources = loadSources()
  const date = localDate(now, cfg.timezone)
  const dir = join(paths.runs, date, opts.dry ? 'dry' : '')
  mkdirSync(dir, { recursive: true })
  return {
    runId: now.toISOString(),
    now,
    date,
    window: { from: new Date(now.getTime() - cfg.windowHours * 3600e3), to: now },
    dry: opts.dry,
    cfg,
    sources,
    sourceById: new Map(sources.map((s) => [s.id, s])),
    topics: loadTopics(),
    writer: opts.writer,
    dir,
  }
}

export function saveStage(ctx: RunCtx, stage: string, data: unknown) {
  writeAtomic(join(ctx.dir, `${stage}.json`), JSON.stringify(data, null, 1))
}

export function loadStage<T>(ctx: RunCtx, stage: string): T {
  const f = join(ctx.dir, `${stage}.json`)
  if (!existsSync(f)) throw new Error(`stage "${stage}" has no output for ${ctx.date} yet (${f}); run it first`)
  return JSON.parse(readFileSync(f, 'utf8'))
}

export function writeAtomic(file: string, content: string) {
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, content)
  renameSync(tmp, file)
}

/**
 * Is an item in the window? A time is compared as is. A day-precision date (or a bare UTC
 * midnight) covers its whole day. Month, lastmod and missing dates are in the window only when
 * the item was first seen in the window on a later fetch of a source we already knew, i.e. it
 * is new to us; on a source's first fetch nothing undated counts.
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
    const dayOnly = prec === 'day' || /T00:00:00(\.000)?Z$/.test(it.published!)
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
