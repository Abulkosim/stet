// pnpm edition                     the whole run (a new run id)
// pnpm edition --stage=<name>      one stage; after fetch it resumes the newest run of today (or --run=<id>)
// pnpm edition --from=<name>       from that stage to the end, same rule
// pnpm edition --dry               everything except model calls (a fake writer and verifier);
//                                  output under data/runs/<date>/dry/<run id>/, nothing published
// One run at a time (an OS-held lock on data/run.lock.db), held until after publication.
// One line per stage with counts and time. Running a stage first removes its old output and
// every output downstream of it.
import { execFileSync } from 'node:child_process'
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
import { settingsState } from './config.ts'
import { buildCatalog, writeCatalog, writeStatus, stageError, type StatusFile } from './catalog.ts'
import { writeInboxState } from './inbox.ts'
import { nextDue } from './schedule.ts'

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

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const dry = process.argv.includes('--dry')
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
let now = new Date()
let runId: string | undefined
if (startIdx > 1) {
  const found = findRun(localDate(now, cfg.timezone), dry, arg('run'))
  if (!found) {
    console.error(`no stored run to resume for ${localDate(now, cfg.timezone)}${arg('run') ? ` with id ${arg('run')}` : ''}; run the whole edition first`)
    process.exit(2)
  }
  now = found.now
  runId = found.runId
} else runId = newRunId(now)

let release: () => void
try {
  release = acquireLock(runId)
} catch (e: any) {
  console.error(e.message)
  process.exit(3)
}

// the reader's settings: an invalid file is ignored whole, and the reason is said here and in status.json
const settingsProblem = settingsState().problem
if (settingsProblem) console.warn(`warn: ${settingsProblem}`)
const startedAt = new Date().toISOString()
const status = (o: Partial<StatusFile>): StatusFile => ({ startedAt, ok: false, date: localDate(now, cfg.timezone), runId, ...(settingsProblem ? { warnings: [settingsProblem] } : {}), ...o })
// the app sees a run in progress (no finishedAt); a dry run publishes nothing and says nothing
if (!dry) writeStatus(status({}))

const writer = dry ? new FakeWriter(cfg.depth) : new ClaudeCliWriter({ model: cfg.model, timeoutSec: cfg.writerTimeoutSec })
const verifier = dry ? new FakeWriter(cfg.depth) : new ClaudeCliWriter({ model: cfg.verifierModel, timeoutSec: cfg.writerTimeoutSec, name: 'claude-cli-verifier' })
const ctx = makeCtx({ now, dry, writer, verifier, runId })
if (startIdx <= 1) recordRun(ctx)
// Recovery before anything else: a damaged manifest stops the run with its message; an old
// layout is migrated; SQLite is reconciled from the committed manifest. A dry run only checks.
try {
  if (dry) loadManifest()
  else for (const line of recoverPublication()) console.log(`recovery ${line}`)
} catch (e: any) {
  console.error(`recovery failed: ${e.message}`)
  if (!dry) writeStatus(status({ finishedAt: new Date().toISOString(), error: 'recovery-failed' }))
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
// what the app shows about sources, links and the run: written after every run, failed ones too
try {
  let inWin = new Map<string, number>()
  try {
    for (const w of loadStage<FetchOut>(ctx, 'fetch').window) inWin.set(w.source_id, (inWin.get(w.source_id) ?? 0) + 1)
  } catch {}
  writeCatalog(buildCatalog({ now: ctx.now, inWindow: inWin }))
  writeInboxState()
  if (!dry) {
    const failedStage = Object.entries(timings).find(([, t]) => t.line.startsWith('FAILED'))?.[0]
    const m = readManifest()
    const dates = new Set(m ? [m.date, ...m.previous.map((p) => p.date)] : [])
    const pub = timings.publish && !failedStage ? (m?.date === ctx.date ? m.number : undefined) : undefined
    writeStatus(status({ finishedAt: new Date().toISOString(), ok: !failed, ...(pub ? { number: pub } : {}), ...(failedStage ? { error: stageError(failedStage) } : {}), nextDue: nextDue(new Date(), cfg.time, cfg.timezone, dates) }))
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
