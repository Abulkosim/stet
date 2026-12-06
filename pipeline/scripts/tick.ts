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
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_DIR, loadEditionConfig, settingsState } from '../src/config.ts'
import { readManifest } from '../src/stages/publish.ts'
import { decide, parseTickState, MAX_ATTEMPTS, LEAD_MINUTES } from '../src/schedule.ts'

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
const after = dry ? null : parseTickState(readJson(STATE))
const n = after?.date === d.date ? after.n : 0
console.log(`${tag} edition ${code === 0 ? 'done' : `failed (exit ${code}); ${n && n < MAX_ATTEMPTS ? 'tried again at the next tick' : 'giving up for this date'}`}${n ? `, attempt ${n} of ${MAX_ATTEMPTS}` : ''}`)
process.exit(code === 0 ? 0 : 1)
