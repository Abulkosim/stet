// pnpm edition                     the whole run (a new run id)
// pnpm edition --stage=<name>      one stage; after fetch it resumes the newest run of today (or --run=<id>)
// pnpm edition --from=<name>       from that stage to the end, same rule
// pnpm edition --dry               everything except model calls (a fake writer and verifier);
//                                  output under data/runs/<date>/dry/<run id>/, nothing published
// pnpm edition --now=<ISO>         run as if it were that instant: the one clock of the whole run
// pnpm edition --date=<YYYY-MM-DD> the edition's date: the run's local date or the next one
// --scheduled                      (the tick) under the run lock: skip a date already published or
//                                  given up, reserve the attempt, record a third failure at once
// Exit codes: 0 done, 1 failed, 2 bad arguments, 3 another run holds the lock, 4 recovery failed,
// 5 resume refused, 6 nothing to do (scheduled), 7 the lock could not be taken for another reason.
// One run at a time (an OS-held lock on data/run.lock.db), held until after publication.
// One line per stage with counts and time. Running a stage first removes its old output and
// every output downstream of it.
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeCtx, saveStage, loadStage, beginStage, fmtMs, acquireLock, recordRun, findRun, newRunId, type RunCtx } from './run.ts'
import { loadEditionConfig, localDate } from './config.ts'
import { openDb } from './db.ts'
import { ClaudeCliWriter } from './writer/claudeCli.ts'
import { FakeWriter } from './writer/fake.ts'
import { sourcesStage } from './stages/sources.ts'
import { fetchStage, rowsChangedSinceSnapshot, type FetchOut } from './stages/fetch.ts'
import { noiseStage } from './stages/noise.ts'
import { mergeStage } from './stages/merge.ts'
import { rankStage } from './stages/rank.ts'
import { fulltextStage } from './stages/fulltext.ts'
import { editStage } from './stages/edit.ts'
import { writeStage } from './stages/write.ts'
import { judgeStage } from './stages/judgeStage.ts'
import { verifyStage } from './stages/verify.ts'
import { publishStage, recoverPublication, loadManifest, readManifest } from './stages/publish.ts'
import { paths, isLiveDataDir, scratchCopy } from './config.ts'
import { settingsState } from './config.ts'
import { buildCatalog, writeCatalog, writeStatus, stageError, windowCounts, type StatusFile } from './catalog.ts'
import { writeInboxState, replayReceipts } from './inbox.ts'
import { nextDue, allowedDates, parseTickState, MAX_ATTEMPTS, type TickState } from './schedule.ts'
import { writerAuthFailed } from './writer/claudeCli.ts'
import { DATA_DIR } from './config.ts'
import { writeDurable } from './util.ts'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Node 24 or newer (node:sqlite, type stripping, the test runner this code was checked with)
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`stet needs Node 24 or newer; this is ${process.version} (${process.execPath})`)
  process.exit(78)
}
type StageFn = (ctx: RunCtx) => Promise<{ out: unknown; line: string }> | { out: unknown; line: string }
const STAGES: [string, StageFn][] = [
  ['sources', sourcesStage],
  ['fetch', fetchStage],
  ['noise', noiseStage],
  ['merge', mergeStage],
  ['rank', rankStage],
  ['fulltext', fulltextStage],
  ['edit', editStage],
  ['write', writeStage],
  ['judge', judgeStage],
  ['verify', verifyStage],
  ['publish', publishStage],
]

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const dry = process.argv.includes('--dry')

// A dry run, or a run on an injected clock, never changes the live data folder (pruning, receipts,
// state files, the database): run against the live folder, it runs on a fresh copy of it instead
// and says where. The live folder is the configured data folder (STET_DATA_DIR, else data/); only a
// folder said to be isolated (STET_ISOLATED=1, or STET_LIVE_DATA_DIR naming another) is used as it is.
if ((dry || arg('now')) && isLiveDataDir() && !process.env.STET_SCRATCH) {
  const scratch = scratchCopy()
  console.log(`${dry ? '--dry' : '--now'}: running on a copy of the data folder at ${scratch}; the live data folder is not changed`)
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, STET_DATA_DIR: scratch, STET_SCRATCH: '1', STET_ISOLATED: '1' } })
  process.exit(r.status ?? 1)
}
const scheduled = process.argv.includes('--scheduled')
const only = arg('stage')
const from = arg('from')
for (const s of [only, from]) if (s && !STAGES.some(([n]) => n === s)) {
  console.error(`unknown stage "${s}"; stages: ${STAGES.map(([n]) => n).join(', ')}`)
  process.exit(2)
}

// GitHub token: from the environment, else from `gh auth token`. Kept in memory, never printed
// or written; it goes only with configured GitHub releases requests (src/http.ts) and never to
// the writer's process.
if (!process.env.GH_TOKEN) {
  try {
    process.env.GH_TOKEN = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    console.warn('warn: no GH_TOKEN and `gh auth token` failed; GitHub releases will hit the 60/hour anonymous limit')
  }
}

const cfg = loadEditionConfig()
const startIdx = only ? STAGES.findIndex(([n]) => n === only) : from ? STAGES.findIndex(([n]) => n === from) : 0
// a run that starts at sources or fetch is a new run; a later stage resumes a stored run
// one clock for the whole run: --now sets it, and every stage reads ctx.now
let now = arg('now') ? new Date(arg('now')!) : new Date()
if (Number.isNaN(now.getTime())) {
  console.error(`--now is not a date: ${arg('now')}`)
  process.exit(2)
}
let date = arg('date')
if (date && !allowedDates(now, cfg.timezone, cfg.time).includes(date)) {
  console.error(`--date=${date} is not an edition date a run at ${now.toISOString()} may make: the local date, or the next one once its edition's lead (${cfg.time} ${cfg.timezone}) has begun`)
  process.exit(2)
}
let runId: string | undefined
if (startIdx > 1) {
  // a resumed run is found under its target edition date, and keeps its own clock and date
  const target = date ?? localDate(now, cfg.timezone)
  const found = findRun(target, dry, arg('run'))
  if (!found) {
    console.error(`no stored run to resume for ${target}${arg('run') ? ` with id ${arg('run')}` : ''}; run the whole edition first`)
    process.exit(2)
  }
  now = found.now
  date = found.date
  runId = found.runId
} else runId = newRunId(now)

let release: () => void
try {
  release = acquireLock(runId)
} catch (e: any) {
  console.error(e.message)
  // another run holds it (not an attempt; exit 3), or the lock itself is broken (exit 7): the tick
  // counts that as a failed attempt, so a broken lock is given up like any other failure
  process.exit(/one run at a time/.test(String(e?.message)) ? 3 : 7)
}

// the tick's decision, made again under the lock: a run that published meanwhile wins, and the
// attempt is reserved before anything else happens
const TICK_STATE = join(DATA_DIR, 'tick-state.json')
let attempt: TickState | null = null
if (scheduled && !dry) {
  const target = date ?? localDate(now, cfg.timezone)
  let m: ReturnType<typeof readManifest> = null
  try {
    m = readManifest()
  } catch {}
  const published = new Set(m ? [m.date, ...m.previous.map((p) => p.date)] : [])
  let saved: TickState | null = null
  try {
    saved = existsSync(TICK_STATE) ? parseTickState(JSON.parse(readFileSync(TICK_STATE, 'utf8'))) : null
  } catch {}
  const n = saved?.date === target ? saved.n : 0
  if (published.has(target) || n >= MAX_ATTEMPTS) {
    console.log(`scheduled ${target}: ${published.has(target) ? 'already published' : `given up after ${n} failed runs`}; nothing to do`)
    release!()
    process.exit(6)
  }
  attempt = { date: target, n: n + 1 }
  writeDurable(TICK_STATE, JSON.stringify(attempt) + '\n')
}
/** A scheduled run's end, whatever path it took: its exit kept, and a last failure said at once. */
const attemptEnd = (failedRun: boolean) => {
  if (attempt) writeDurable(TICK_STATE, JSON.stringify({ ...attempt, lastExit: failedRun ? 1 : 0 }) + '\n')
  return attempt && failedRun && attempt.n >= MAX_ATTEMPTS ? { gaveUp: true, attempts: attempt.n } : {}
}

// the reader's settings: an invalid file is ignored whole, and the reason is said here and in status.json
const settingsProblem = settingsState().problem
if (settingsProblem) console.warn(`warn: ${settingsProblem}`)
const startedAt = new Date().toISOString()
const status = (o: Partial<StatusFile>): StatusFile => ({ startedAt, ok: false, date: date ?? localDate(now, cfg.timezone), runId, ...(settingsProblem ? { warnings: [settingsState().code ?? 'settings-invalid'] } : {}), ...o })
// the app sees a run in progress (no finishedAt); a dry run publishes nothing and says nothing
if (!dry) writeStatus(status({}))

const writer = dry ? new FakeWriter(cfg.depth) : new ClaudeCliWriter({ model: cfg.model, timeoutSec: cfg.writerTimeoutSec })
const verifier = dry ? new FakeWriter(cfg.depth) : new ClaudeCliWriter({ model: cfg.verifierModel, timeoutSec: cfg.writerTimeoutSec, name: 'claude-cli-verifier' })
const ctx = makeCtx({ now, dry, writer, verifier, runId, ...(date ? { date } : {}) })
if (startIdx <= 1) recordRun(ctx)
// Recovery before anything else: a damaged manifest stops the run with its message; an old
// layout is migrated; SQLite is reconciled from the committed manifest. A dry run only checks.
try {
  if (dry) loadManifest()
  else {
    for (const line of recoverPublication()) console.log(`recovery ${line}`)
    // the receipts of sent links the live edition committed, in case a run died after its switch
    const replayed = replayReceipts(paths.editions, readManifest())
    if (replayed.error) throw new Error(`the live edition's sent-link receipts: ${replayed.error}`)
    if (replayed.applied) console.log(`recovery ${replayed.applied} sent-link receipts from the live edition applied (idempotent)`)
  }
} catch (e: any) {
  console.error(`recovery failed: ${e.message}`)
  const end = attemptEnd(true)
  if (!dry) writeStatus(status({ finishedAt: new Date().toISOString(), error: 'recovery-failed', ...end, nextDue: nextDue(now, cfg.time, cfg.timezone, new Set(), 'gaveUp' in end ? attempt!.date : undefined) } as any))
  release!()
  process.exit(4)
}

// A resumed run reads item rows its fetch stage snapshotted: if a later fetch changed one, the run's
// texts, titles and dates no longer belong together, so it stops instead of mixing them.
if (startIdx > 1) {
  let changed: string[] = []
  try {
    changed = rowsChangedSinceSnapshot(loadStage<FetchOut>(ctx, 'fetch').window)
  } catch (e: any) {
    changed = [`(fetch stage unreadable: ${e?.message ?? e})`]
  }
  if (changed.length) {
    console.error(`run ${ctx.runId} cannot be resumed: ${changed.length} item rows changed since its fetch (${changed.slice(0, 3).join(', ')}); run the whole edition`)
    if (!dry) writeStatus(status({ finishedAt: new Date().toISOString(), error: 'resume-refused' }))
    release!()
    process.exit(5)
  }
}

const selected = only ? STAGES.filter(([n]) => n === only) : STAGES.slice(startIdx)
console.log(`stet edition ${ctx.date}, run ${ctx.runId}${dry ? ' (dry: no model calls)' : ''}, window ${ctx.window.from.toISOString().slice(0, 16)}Z to ${ctx.window.to.toISOString().slice(0, 16)}Z, writer ${writer.name} (${dry ? 'dry' : cfg.model}), verifier ${dry ? 'dry' : cfg.verifierModel}`)
const t0 = performance.now()
const timings: Record<string, { ms: number; line: string }> = {}
let failed = false
for (const [name, fn] of selected) {
  const ts = performance.now()
  try {
    beginStage(ctx, name)
    const { out, line } = await fn(ctx)
    saveStage(ctx, name, out)
    const ms = Math.round(performance.now() - ts)
    timings[name] = { ms, line }
    console.log(`${name.padEnd(9)}${fmtMs(ms).padStart(5)}  ${line}`)
    // claude is logged out: no later call can succeed; stop here, the published edition stays
    if (writerAuthFailed()) {
      timings[name] = { ms, line: 'FAILED: the writer is logged out (writer-auth)' }
      console.log(`stop     the writer is logged out: run \`claude\` and log in, then run again; the published edition stays`)
      failed = true
      break
    }
  } catch (e: any) {
    const ms = Math.round(performance.now() - ts)
    timings[name] = { ms, line: `FAILED: ${e?.message ?? e}` }
    console.log(`${name.padEnd(9)}${fmtMs(ms).padStart(5)}  FAILED: ${e?.message ?? e}`)
    if (process.env.STET_DEBUG) console.error(e)
    failed = true
    break
  }
}
const total = Math.round(performance.now() - t0)
// a scheduled run's attempt is recorded first, whatever fails after
const end = dry ? {} : attemptEnd(failed)
// what the app shows about sources, links and the run: written after every run, failed ones too
try {
  let inWin = new Map<string, number>()
  try {
    inWin = windowCounts(loadStage<FetchOut>(ctx, 'fetch').window)
  } catch {}
  writeCatalog(buildCatalog({ now: ctx.now, inWindow: inWin }))
  const stateError = writeInboxState()
  if (!dry) {
    const failedStage = Object.entries(timings).find(([, t]) => t.line.startsWith('FAILED'))?.[0]
    const m = readManifest()
    const dates = new Set(m ? [m.date, ...m.previous.map((p) => p.date)] : [])
    const pub = timings.publish && !failedStage ? (m?.date === ctx.date ? m.number : undefined) : undefined
    const error = writerAuthFailed() ? 'writer-auth' : failedStage ? stageError(failedStage) : undefined
    // a scheduled run that failed its last attempt says so now, not at some later tick
    const gaveUp = 'gaveUp' in end
    const warnings = [...(settingsProblem ? [settingsState().code ?? 'settings-invalid'] : []), ...(stateError ? [stateError] : [])]
    writeStatus(status({ finishedAt: new Date().toISOString(), ok: !failed, ...(pub ? { number: pub } : {}), ...(error ? { error } : {}), ...(warnings.length ? { warnings } : {}), ...end, nextDue: nextDue(now, cfg.time, cfg.timezone, dates, gaveUp ? attempt!.date : undefined) } as any))
  }
} catch (e: any) {
  console.error(`could not write catalog, status or inbox state: ${e?.code ?? e?.message ?? e}`)
}
const calls = [...writer.calls, ...verifier.calls]
const cost = calls.reduce((a, c) => a + (c.costUsd ?? 0), 0)
const per = (w: { calls: { ms: number; costUsd?: number; ok: boolean; model?: string }[] }, n: string) =>
  w.calls.length ? `${n} ${w.calls.length} (${w.calls.filter((c) => !c.ok).length} failed, ${(w.calls.reduce((a, c) => a + c.ms, 0) / 1000).toFixed(0)}s, $${w.calls.reduce((a, c) => a + (c.costUsd ?? 0), 0).toFixed(2)}, ${[...new Set(w.calls.map((c) => c.model).filter(Boolean))].join(', ') || '-'})` : `${n} 0`
console.log(`total    ${fmtMs(total).padStart(5)}  ${calls.length} model calls: ${per(writer, 'writer')}; ${per(verifier, 'verifier')}; $${cost.toFixed(2)} at list price`)
if (!dry) {
  openDb()
    .prepare('INSERT OR REPLACE INTO runs (id, date, started_at, finished_at, stages) VALUES (?, ?, ?, ?, ?)')
    .run(`${ctx.runId}${only ? `:${only}` : from ? `:from-${from}` : ''}:${Date.now()}`, ctx.date, new Date(Date.now() - total).toISOString(), new Date().toISOString(), JSON.stringify({ runId: ctx.runId, timings, calls }))
}
release()
process.exit(failed ? 1 : 0)
