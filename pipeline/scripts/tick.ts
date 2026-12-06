// The tick: run by a timer every 15 minutes (deploy/stet-tick.timer). It starts an edition when one
// is due (src/schedule.ts) and otherwise exits quietly with one line.
//   node pipeline/scripts/tick.ts                 decide on the clock
//   node pipeline/scripts/tick.ts --now=<ISO>     decide as if it were that instant (for tests and demos)
//   node pipeline/scripts/tick.ts --dry           pass --dry to the edition: no model calls, nothing published
// A failed run is tried again at the next tick, at most twice; then the tick gives up for that
// date and records it in data/status.json. A run that finds the lock held (one already running)
// does not count as an attempt.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_DIR, loadEditionConfig, settingsState } from '../src/config.ts'
import { readManifest } from '../src/stages/publish.ts'
import { decide, nextDue, MAX_ATTEMPTS, LEAD_MINUTES } from '../src/schedule.ts'
import { statusFile, writeStatus } from '../src/catalog.ts'
import { writeDurable } from '../src/util.ts'

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const dry = process.argv.includes('--dry')
const nowArg = arg('now')
const now = nowArg ? new Date(nowArg) : new Date()
if (Number.isNaN(now.getTime())) {
  console.error(`tick: --now is not a date: ${nowArg}`)
  process.exit(2)
}

const STATE = join(DATA_DIR, 'tick-state.json')
type TickState = { date: string; n: number; lastExit?: number }
const readJson = <T>(f: string): T | null => {
  try {
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : null
  } catch {
    return null
  }
}

const cfg = loadEditionConfig()
const m = readManifest()
const published = new Set(m ? [m.date, ...m.previous.map((p) => p.date)] : [])
const attempts = dry ? null : readJson<TickState>(STATE)
const d = decide({ now, time: cfg.time, timezone: cfg.timezone, published, attempts })
const tag = `tick ${now.toISOString()} ${cfg.timezone} ${cfg.time}: ${d.date}`
if (settingsState().problem) console.warn(`tick: settings ignored: ${settingsState().problem}`)

if (!d.due) {
  if (d.reason === 'gave-up') {
    // say it once in status.json, without touching a run in progress
    const s = readJson<any>(statusFile())
    if (s && s.finishedAt && s.date === d.date && !s.gaveUp) writeStatus({ ...s, gaveUp: true, attempts: attempts!.n, nextDue: nextDue(new Date(Date.parse(d.readyAt) + 86400e3), cfg.time, cfg.timezone, published) } as any)
    console.log(`${tag} gave up after ${attempts!.n} failed runs; next is tomorrow's`)
  } else if (d.reason === 'published') console.log(`${tag} already published (No. ${m!.number}); skip`)
  else console.log(`${tag} not due until ${d.readyAt} (runs from ${LEAD_MINUTES} minutes before); skip`)
  process.exit(0)
}

const n = attempts?.date === d.date ? attempts.n + 1 : 1
if (!dry) writeDurable(STATE, JSON.stringify({ date: d.date, n } satisfies TickState) + '\n')
console.log(`${tag} due (ready by ${d.readyAt}); running the edition${dry ? ' --dry' : ''}, attempt ${n} of ${MAX_ATTEMPTS}`)
const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts')
const r = spawnSync(process.execPath, [cli, ...(dry ? ['--dry'] : [])], { stdio: 'inherit', cwd: join(dirname(cli), '..'), env: process.env })
const code = r.status ?? 1
if (code === 3) {
  // the lock was held: another run is going; not an attempt
  if (!dry) writeDurable(STATE, JSON.stringify({ date: d.date, n: n - 1 } satisfies TickState) + '\n')
  console.log(`${tag} another run holds the lock; not counted`)
  process.exit(0)
}
if (!dry) writeDurable(STATE, JSON.stringify({ date: d.date, n, lastExit: code } satisfies TickState) + '\n')
console.log(`${tag} edition ${code === 0 ? 'done' : `failed (exit ${code}); ${n < MAX_ATTEMPTS ? 'tried again at the next tick' : 'giving up for today'}`}`)
process.exit(code === 0 ? 0 : 1)
