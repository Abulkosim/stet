// The tick: run by a timer every 15 minutes (deploy/stet-tick.timer). It starts an edition when one
// is due (src/schedule.ts) and otherwise exits quietly with one line.
//   node pipeline/scripts/tick.ts                 decide on the clock
//   node pipeline/scripts/tick.ts --now=<ISO>     decide as if it were that instant (for tests and demos)
//   node pipeline/scripts/tick.ts --dry           pass --dry to the edition: no model calls, nothing published
// A failed run is tried again at the next tick, at most twice; the run that fails the third time
// records it in data/status.json at once. A run that finds the lock held (one already running)
// does not count as an attempt. The edition date is the one the schedule is about (an edition at
// 00:10 runs from 23:50 for the next date), and --now is passed on: one clock for the whole run.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_DIR, loadEditionConfig, settingsState, paths, isLiveDataDir } from '../src/config.ts'
import { writeStatus, readStatus } from '../src/catalog.ts'
import { writeDurable } from '../src/util.ts'
import { acquireLock } from '../src/run.ts'
import { replayReceipts, writeInboxState } from '../src/inbox.ts'
import { readManifest } from '../src/stages/publish.ts'
import { decide, parseTickState, nextDue, MAX_ATTEMPTS, LEAD_MINUTES, type TickState } from '../src/schedule.ts'

// Node 24 or newer (node:sqlite, type stripping, the test runner this code was checked with)
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`stet needs Node 24 or newer; this is ${process.version} (${process.execPath})`)
  process.exit(78)
}
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const dry = process.argv.includes('--dry')
const nowArg = arg('now')
const now = nowArg ? new Date(nowArg) : new Date()
if (Number.isNaN(now.getTime())) {
  console.error(`tick: --now is not a date: ${nowArg}`)
  process.exit(2)
}

const STATE = join(DATA_DIR, 'tick-state.json')
const readJson = (f: string): unknown => {
  try {
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null
  } catch {
    return null
  }
}

// a first look, without the lock, only to stay quiet when nothing can be due; the run itself
// decides again under the lock (src/cli.ts --scheduled) and reserves the attempt there
const cfg = loadEditionConfig()
let m: ReturnType<typeof readManifest> = null
try {
  m = readManifest()
} catch (e: any) {
  console.error(`tick: ${e?.message ?? e}`)
}
const published = new Set(m ? [m.date, ...m.previous.map((p) => p.date)] : [])
const attempts = dry ? null : parseTickState(readJson(STATE))
const d = decide({ now, time: cfg.time, timezone: cfg.timezone, published, attempts })
const tag = `tick ${now.toISOString()} ${cfg.timezone} ${cfg.time}: ${d.date}`
if (settingsState().problem) console.warn(`tick: settings ignored (${settingsState().code})`)

// Not due: under the run lock, the live edition's sent-link receipts are replayed (a run that died
// after its switch), an attempt killed mid-run is ended, and the inbox state is written. Never with
// --dry, nor with an injected clock on the live data folder.
if (!d.due && !dry && (!nowArg || !isLiveDataDir())) settle()
function settle() {
  pauseBeforeLock()
  let release: () => void
  try {
    release = acquireLock(`tick-${now.toISOString().replace(/[-:.]/g, '')}`)
  } catch (e: any) {
    console.log(`tick: receipts not replayed now (${/one run at a time/.test(String(e?.message)) ? 'a run holds the lock' : 'the lock could not be taken'})`)
    return
  }
  try {
    // a reserved attempt that never ended (its process was killed): with the lock free, no run is
    // making it, so it is a failed attempt, and the last one is said in status.json now
    // the live manifest read again under the lock: a run may have replaced the edition since the
    // first look, and only the live revision's receipts are replayed
    let live: ReturnType<typeof readManifest> = null
    try {
      live = readManifest()
    } catch (e: any) {
      console.error(`tick: ${e?.message ?? e}`)
      return
    }
    const nowPublished = new Set(live ? [live.date, ...live.previous.map((p) => p.date)] : [])
    const saved = parseTickState(readJson(STATE))
    if (saved && saved.lastExit === undefined && !nowPublished.has(saved.date)) endAttempt(saved, 'interrupted')
    const r = replayReceipts(paths.editions, live)
    if (r.error) console.error(`tick: the live edition's sent-link receipts: ${r.error}`)
    const st = writeInboxState()
    if (st) console.error(`tick: ${st}`)
  } finally {
    release()
  }
}

/** Test hook: wait between the first look and taking the lock (a run may switch the manifest then). */
function pauseBeforeLock() {
  const f = process.env.STET_PAUSE_BEFORE_TICK_LOCK
  if (!f) return
  writeFileSync(`${f}.ready`, String(process.pid))
  const wait = new Int32Array(new SharedArrayBuffer(4))
  while (!existsSync(`${f}.go`)) Atomics.wait(wait, 0, 0, 50)
}

/** A failed attempt the run itself could not record: counted, and the last one given up in status.json. */
function endAttempt(t: TickState, error: string) {
  writeDurable(STATE, JSON.stringify({ ...t, lastExit: 1 }) + '\n')
  if (t.n < MAX_ATTEMPTS) return
  const prev = readStatus()
  writeStatus({ startedAt: prev?.startedAt ?? now.toISOString(), finishedAt: now.toISOString(), ok: false, date: t.date, error, gaveUp: true, attempts: t.n, nextDue: nextDue(now, cfg.time, cfg.timezone, published, t.date) } as any)
  console.log(`tick: ${t.date} gave up after ${t.n} attempts (${error})`)
}

if (!d.due) {
  if (d.reason === 'gave-up') console.log(`${tag} gave up after ${attempts!.n} failed runs (recorded in status.json); next is tomorrow's`)
  else if (d.reason === 'published') console.log(`${tag} already published (No. ${m!.number}); skip`)
  else console.log(`${tag} not due until ${d.readyAt} (runs from ${LEAD_MINUTES} minutes before); skip`)
  process.exit(0)
}

console.log(`${tag} due (ready by ${d.readyAt}); running the edition${dry ? ' --dry' : ''}`)
const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts')
// the child runs on the same clock and for the same date the tick decided on
const args = [cli, '--scheduled', `--date=${d.date}`, ...(nowArg ? [`--now=${now.toISOString()}`] : []), ...(dry ? ['--dry'] : [])]
const r = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: join(dirname(cli), '..'), env: process.env })
const code = r.status ?? 1
if (code === 3) {
  console.log(`${tag} another run holds the lock; not counted`)
  process.exit(0)
}
if (code === 6) {
  console.log(`${tag} nothing to do once the lock was held (published meanwhile, or given up)`)
  process.exit(0)
}
if (code === 7 && !dry && !(nowArg && isLiveDataDir())) {
  // the lock storage itself failed: the run never reserved its attempt, so the tick counts it
  const saved = parseTickState(readJson(STATE))
  const n = (saved?.date === d.date ? saved.n : 0) + 1
  endAttempt({ date: d.date, n }, 'lock-failed')
}
const after = dry || (nowArg && isLiveDataDir()) ? null : parseTickState(readJson(STATE))
const n = after?.date === d.date ? after.n : 0
console.log(`${tag} edition ${code === 0 ? 'done' : `failed (exit ${code}); ${n && n < MAX_ATTEMPTS ? 'tried again at the next tick' : 'giving up for this date'}`}${n ? `, attempt ${n} of ${MAX_ATTEMPTS}` : ''}`)
process.exit(code === 0 ? 0 : 1)
