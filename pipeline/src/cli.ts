// pnpm edition                 the whole run
// pnpm edition --stage=<name>  one stage, reading the stored output of the stages before it
// pnpm edition --from=<name>   from that stage to the end
// pnpm edition --dry           everything except model calls (a fake writer); output under data/runs/<date>/dry/
// One line per stage with counts and time.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeCtx, saveStage, writeAtomic, fmtMs, type RunCtx } from './run.ts'
import { paths, loadEditionConfig, localDate } from './config.ts'
import { openDb } from './db.ts'
import { ClaudeCliWriter } from './writer/claudeCli.ts'
import { FakeWriter } from './writer/fake.ts'
import { sourcesStage } from './stages/sources.ts'
import { fetchStage } from './stages/fetch.ts'
import { noiseStage } from './stages/noise.ts'
import { mergeStage } from './stages/merge.ts'
import { rankStage } from './stages/rank.ts'
import { fulltextStage } from './stages/fulltext.ts'
import { editStage } from './stages/edit.ts'
import { writeStage } from './stages/write.ts'
import { judgeStage } from './stages/judgeStage.ts'
import { publishStage } from './stages/publish.ts'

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
// or written; it goes only to api.github.com (src/http.ts) and never to the writer's process.
if (!process.env.GH_TOKEN) {
  try {
    process.env.GH_TOKEN = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    console.warn('warn: no GH_TOKEN and `gh auth token` failed; GitHub releases will hit the 60/hour anonymous limit')
  }
}

// A single stage after fetch reuses the run's clock, so its window matches the stored stages.
let now = new Date()
const startIdx = only ? STAGES.findIndex(([n]) => n === only) : from ? STAGES.findIndex(([n]) => n === from) : 0
const runFile = (date: string) => join(paths.runs, date, dry ? 'dry' : '', 'run.json')
if (startIdx > 1) {
  const f = runFile(localDate(now, loadEditionConfig().timezone))
  if (existsSync(f)) now = new Date(JSON.parse(readFileSync(f, 'utf8')).now)
}
const cfg = loadEditionConfig()
const writer = dry ? new FakeWriter(cfg.depth) : new ClaudeCliWriter({ model: cfg.model, timeoutSec: cfg.writerTimeoutSec })
const ctx = makeCtx({ now, dry, writer })
if (startIdx <= 1) writeAtomic(runFile(ctx.date), JSON.stringify({ now: now.toISOString(), date: ctx.date }))

const selected = only ? STAGES.filter(([n]) => n === only) : STAGES.slice(startIdx)
console.log(`stet edition ${ctx.date}${dry ? ' (dry: no model calls)' : ''}, window ${ctx.window.from.toISOString().slice(0, 16)}Z to ${ctx.window.to.toISOString().slice(0, 16)}Z, writer ${writer.name}`)
const t0 = performance.now()
const timings: Record<string, { ms: number; line: string }> = {}
let failed = false
for (const [name, fn] of selected) {
  const ts = performance.now()
  try {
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
const calls = writer.calls
const cost = calls.reduce((a, c) => a + (c.costUsd ?? 0), 0)
console.log(`total    ${fmtMs(total).padStart(5)}  ${calls.length} model calls${calls.length ? ` (${calls.filter((c) => !c.ok).length} failed, ${(calls.reduce((a, c) => a + c.ms, 0) / 1000).toFixed(0)}s, $${cost.toFixed(2)} at list price, model ${[...new Set(calls.map((c) => c.model).filter(Boolean))].join(', ') || '-'})` : ''}`)
if (!dry) {
  openDb()
    .prepare('INSERT OR REPLACE INTO runs (id, date, started_at, finished_at, stages) VALUES (?, ?, ?, ?, ?)')
    .run(`${new Date(Date.now() - total).toISOString()}${only ? `:${only}` : ''}`, ctx.date, new Date(Date.now() - total).toISOString(), new Date().toISOString(), JSON.stringify({ timings, calls }))
}
process.exit(failed ? 1 : 0)
