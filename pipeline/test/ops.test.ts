// Operations: findings 16, 17 and 19 of docs/reviews/2026-12-06-codex-pipeline-4.md, through the
// real entry points (scripts/tick.ts and src/cli.ts as separate processes) and the real writer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, cpSync, chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const DATA = mkdtempSync(join(tmpdir(), 'stet-ops-'))
process.env.STET_DATA_DIR = DATA
mkdirSync(join(DATA, 'reader'), { recursive: true })
const ROOT = join(import.meta.dirname, '..')
const TICK = join(ROOT, 'scripts', 'tick.ts')
const CLI = join(ROOT, 'src', 'cli.ts')
const settings = (time: string) =>
  writeFileSync(join(DATA, 'reader', 'settings.json'), JSON.stringify({ schemaVersion: 1, timezone: 'UTC', time, depth: 5, topics: [{ name: 'Models', keywords: ['model'], on: true }], sourcesOff: [], sourcesAdded: [] }))
// GH_TOKEN set so the run never asks `gh`; nothing here reaches the network
const run = (file: string, args: string[]) => spawnSync(process.execPath, [file, ...args], { cwd: ROOT, env: { ...process.env, STET_DATA_DIR: DATA, STET_ISOLATED: '1', GH_TOKEN: 'unused' }, encoding: 'utf8', timeout: 60000 })
const readJ = (f: string) => JSON.parse(readFileSync(join(DATA, f), 'utf8'))
// a real published edition (2026-12-06) as the fixture, when this checkout has one
const LIVE = join(ROOT, '..', 'data', 'editions')

test('finding 17: a run holding the lock: the tick is not counted, and reserves nothing', async () => {
  settings('07:00')
  const { acquireLock } = await import('../src/run.ts')
  const release = acquireLock('20261207T065000Z-aaaaaa')
  try {
    const r = run(TICK, ['--now=2026-12-07T06:50:00Z'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /another run holds the lock; not counted/)
    assert.ok(!existsSync(join(DATA, 'tick-state.json')))
  } finally {
    release()
  }
})

test('finding 17: a date published after the tick looked is rechecked under the lock: nothing runs, nothing is counted', { skip: !existsSync(join(LIVE, 'manifest.json')) && 'no live edition to copy' }, () => {
  cpSync(LIVE, join(DATA, 'editions'), { recursive: true })
  const date = JSON.parse(readFileSync(join(LIVE, 'manifest.json'), 'utf8')).date
  const r = run(CLI, ['--scheduled', `--date=${date}`, `--now=${date}T07:00:00Z`])
  assert.equal(r.status, 6, r.stdout + r.stderr)
  assert.match(r.stdout, /already published; nothing to do/)
  assert.ok(!existsSync(join(DATA, 'tick-state.json')))
})

test('finding 16 + 17: at 23:55 the tick runs the next date with its own clock; a saved count is checked; the third failure is recorded at once', () => {
  settings('00:10')
  mkdirSync(join(DATA, 'editions'), { recursive: true })
  // a run that fails fast and early: the manifest cannot be read
  writeFileSync(join(DATA, 'editions', 'manifest.json'), 'not json')
  // a count saved as text is not trusted (it would have become "11")
  writeFileSync(join(DATA, 'tick-state.json'), JSON.stringify({ date: '2026-12-08', n: '1' }))
  let r = run(TICK, ['--now=2026-12-07T23:55:00Z'])
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /: 2026-12-08 due/)
  assert.deepEqual(readJ('tick-state.json'), { date: '2026-12-08', n: 1, lastExit: 1 })
  r = run(TICK, ['--now=2026-12-07T23:56:00Z'])
  assert.equal(readJ('tick-state.json').n, 2)
  assert.equal(readJ('status.json').gaveUp, undefined)
  r = run(TICK, ['--now=2026-12-07T23:57:00Z'])
  assert.match(r.stdout, /giving up for this date, attempt 3 of 3/)
  const st = readJ('status.json')
  assert.equal(st.date, '2026-12-08', 'the edition date the tick chose, not the local date of the tick')
  assert.equal(st.error, 'recovery-failed')
  assert.equal(st.gaveUp, true)
  assert.equal(st.attempts, 3)
  // the next one is computed on the injected clock: the day after the one given up
  assert.equal(st.nextDue, '2026-12-09T00:10:00.000Z')
  // and the next tick says so without running anything
  r = run(TICK, ['--now=2026-12-08T00:20:00Z'])
  assert.equal(r.status, 0)
  assert.match(r.stdout, /gave up after 3 failed runs/)
})

test('finding 17: --now and --date are checked, and an edition date outside the clock is refused', () => {
  let r = run(CLI, ['--now=yesterday'])
  assert.equal(r.status, 2)
  r = run(CLI, ['--now=2026-12-07T12:00:00Z', '--date=2026-12-10'])
  assert.equal(r.status, 2)
  assert.match(r.stderr, /not an edition date a run at/)
})

// ---------- round two (docs/reviews/2026-12-06-codex-pipeline-5.md, P2 rows) ----------
const fresh = (tz: string, time: string) => {
  const d = mkdtempSync(join(tmpdir(), 'stet-ops2-'))
  mkdirSync(join(d, 'reader'), { recursive: true })
  const st = JSON.stringify({ schemaVersion: 1, timezone: tz, time, depth: 5, topics: [{ name: 'Models', keywords: ['model'], on: true }], sourcesOff: [], sourcesAdded: [] })
  writeFileSync(join(d, 'reader', 'settings.json'), st)
  // where an older version read it, so the same test runs against it (the fail-first check)
  writeFileSync(join(d, 'settings.json'), st)
  return d
}
const runIn = (d: string, file: string, args: string[]) => spawnSync(process.execPath, [file, ...args], { cwd: ROOT, env: { ...process.env, STET_DATA_DIR: d, STET_ISOLATED: '1', GH_TOKEN: 'unused' }, encoding: 'utf8', timeout: 60000 })
const readIn = (d: string, f: string) => JSON.parse(readFileSync(join(d, f), 'utf8'))

test('P2 date: at noon Dec 7, --date=2026-12-08 is refused for a 07:00 edition; at 23:55 it is allowed for a 00:10 one', () => {
  const d = fresh('UTC', '07:00')
  const r = runIn(d, CLI, ['--now=2026-12-07T12:00:00Z', '--date=2026-12-08', '--stage=edit'])
  assert.equal(r.status, 2)
  assert.match(r.stderr, /not an edition date/)
  const d2 = fresh('UTC', '00:10')
  const r2 = runIn(d2, CLI, ['--now=2026-12-07T23:55:00Z', '--date=2026-12-08', '--stage=edit'])
  assert.doesNotMatch(r2.stderr, /not an edition date/)
})

test('P2 resume: a 23:55 run for Dec 8 is found under Dec 8, with its saved clock and date', () => {
  const d = fresh('UTC', '00:10')
  const id = '20261207T235500Z-abcdef'
  const dir = join(d, 'runs', '2026-12-08')
  mkdirSync(join(dir, id), { recursive: true })
  writeFileSync(join(dir, 'latest-run.json'), JSON.stringify({ runId: id }))
  writeFileSync(join(dir, id, 'run.json'), JSON.stringify({ runId: id, now: '2026-12-07T23:55:00.000Z', date: '2026-12-08', dry: false }))
  const r = runIn(d, CLI, ['--now=2026-12-07T23:58:00Z', '--date=2026-12-08', '--stage=edit'])
  assert.doesNotMatch(r.stderr, /no stored run to resume/, r.stdout + r.stderr)
  // it got as far as the stored run itself (no stages were saved here)
  assert.match(r.stdout + r.stderr, new RegExp(`run ${id} cannot be resumed`))
})

test('P2 give-up: a third failure at 00:30 New York on the day the clocks go back points to Nov 2, not back to Nov 1', () => {
  const d = fresh('America/New_York', '00:30')
  mkdirSync(join(d, 'editions'), { recursive: true })
  writeFileSync(join(d, 'editions', 'manifest.json'), 'not json')
  writeFileSync(join(d, 'tick-state.json'), JSON.stringify({ date: '2026-11-01', n: 2, lastExit: 1 }))
  const r = runIn(d, TICK, ['--now=2026-11-01T04:30:00Z'])
  assert.equal(r.status, 1, r.stdout + r.stderr)
  const st = readIn(d, 'status.json')
  assert.equal(st.gaveUp, true)
  assert.equal(st.nextDue, '2026-11-02T05:30:00.000Z')
})

test('P2 give-up: a broken lock store is a counted failure, and the third is given up in status.json', () => {
  const d = fresh('UTC', '07:00')
  // the lock database cannot be opened: a directory where the file should be
  mkdirSync(join(d, 'run.lock.db'))
  for (const t of ['06:45', '06:50', '06:55']) {
    const r = runIn(d, TICK, [`--now=2026-12-07T${t}:00Z`])
    assert.equal(r.status, 1, r.stdout + r.stderr)
  }
  assert.equal(readIn(d, 'tick-state.json').n, 3)
  const st = readIn(d, 'status.json')
  assert.equal(st.gaveUp, true)
  assert.equal(st.error, 'lock-failed')
  const r = runIn(d, TICK, ['--now=2026-12-07T07:00:00Z'])
  assert.match(r.stdout, /gave up after 3 failed runs/)
})

test('P2 give-up: a third attempt killed mid-run is ended by the next tick under the lock', () => {
  const d = fresh('UTC', '07:00')
  // attempt 3 reserved, never ended; status.json still says a run is in progress
  writeFileSync(join(d, 'tick-state.json'), JSON.stringify({ date: '2026-12-07', n: 3 }))
  writeFileSync(join(d, 'status.json'), JSON.stringify({ startedAt: '2026-12-07T06:55:00.000Z', ok: false, date: '2026-12-07' }))
  const r = runIn(d, TICK, ['--now=2026-12-07T07:05:00Z'])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const st = readIn(d, 'status.json')
  assert.ok(st.finishedAt, 'no longer "running"')
  assert.equal(st.gaveUp, true)
  assert.equal(st.error, 'interrupted')
  assert.equal(readIn(d, 'tick-state.json').lastExit, 1)
})

test('P2 login: "MCP server is not logged in" is not a logout; a login line on stderr with an empty result is', async () => {
  const { interpret, ClaudeCliWriter, WriterError, writerAuthFailed, resetWriterAuth } = await import('../src/writer/claudeCli.ts')
  const mcp = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Error: MCP server "linear" is not logged in' })
  assert.deepEqual(interpret(1, mcp, {}), { ok: false, code: 'cli-error' })
  const empty = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' })
  assert.deepEqual(interpret(1, empty, {}, 'Not logged in · Please run /login'), { ok: false, code: 'writer-auth' })
  // through the writer: the MCP case is retried as an ordinary failure and does not latch
  const dir = mkdtempSync(join(tmpdir(), 'stet-fakeclaude2-'))
  const bin = join(dir, 'claude')
  writeFileSync(bin, `#!/bin/sh
cat > /dev/null
echo '${mcp}'
exit 1
`)
  chmodSync(bin, 0o755)
  resetWriterAuth()
  const w = new ClaudeCliWriter({ model: 'sonnet', timeoutSec: 10, bin })
  await assert.rejects(w.complete('s', 'p', { type: 'object' }, 'one'), (e: any) => e instanceof WriterError && e.code === 'cli-error')
  assert.equal(writerAuthFailed(), false)
  const bin2 = join(dir, 'claude2')
  writeFileSync(bin2, `#!/bin/sh
cat > /dev/null
echo 'Not logged in · Please run /login' >&2
echo '${empty}'
exit 1
`)
  chmodSync(bin2, 0o755)
  const w2 = new ClaudeCliWriter({ model: 'sonnet', timeoutSec: 10, bin: bin2 })
  await assert.rejects(w2.complete('s', 'p', { type: 'object' }, 'two'), (e: any) => e.code === 'writer-auth')
  assert.equal(writerAuthFailed(), true)
  resetWriterAuth()
})

test('finding 19: claude logged out is "writer-auth": the first call stops, no later call starts the CLI', async () => {
  const { interpret, ClaudeCliWriter, WriterError, writerAuthFailed, resetWriterAuth } = await import('../src/writer/claudeCli.ts')
  assert.deepEqual(interpret(1, JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login' }), {}), { ok: false, code: 'writer-auth' })
  assert.deepEqual(interpret(1, 'Not logged in · Please run /login', {}), { ok: false, code: 'writer-auth' })
  assert.deepEqual(interpret(1, JSON.stringify({ subtype: 'error_during_execution', is_error: true, result: 'overloaded' }), {}), { ok: false, code: 'cli-error' }, 'other failures are not auth')
  const dir = mkdtempSync(join(tmpdir(), 'stet-fakeclaude-'))
  const bin = join(dir, 'claude')
  const count = join(dir, 'count')
  writeFileSync(bin, `#!/bin/sh\necho x >> "${count}"\ncat > /dev/null\necho '{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key \\u00b7 Please run /login"}'\nexit 1\n`)
  chmodSync(bin, 0o755)
  resetWriterAuth()
  const w = new ClaudeCliWriter({ model: 'sonnet', timeoutSec: 10, bin })
  await assert.rejects(w.complete('s', 'p', { type: 'object' }, 'one'), (e: any) => e instanceof WriterError && e.code === 'writer-auth')
  assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 1, 'not retried')
  assert.equal(writerAuthFailed(), true)
  await assert.rejects(w.complete('s', 'p', { type: 'object' }, 'two'), (e: any) => e.code === 'writer-auth')
  assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 1, 'never started again')
  resetWriterAuth()
})

test('finding 19: the units: two env files, node checked for 24+, hardening, and an install that never empties an env file', () => {
  const D = join(ROOT, '..', 'deploy')
  const web = readFileSync(join(D, 'stet-web.service'), 'utf8')
  const tick = readFileSync(join(D, 'stet-tick.service'), 'utf8')
  assert.match(web, /^EnvironmentFile=%h\/\.config\/stet\/web\.env$/m)
  assert.match(tick, /^EnvironmentFile=%h\/\.config\/stet\/tick\.env$/m)
  for (const u of [web, tick]) {
    assert.match(u, /^ExecStart=%h\/work\/stet\/deploy\/node\.sh /m)
    assert.match(u, /^NoNewPrivileges=yes$/m)
    assert.doesNotMatch(u, /stet\.env|\/usr\/bin\/node/)
  }
  assert.match(web, /^ProtectSystem=strict$/m)
  // round two: the app writes data/reader only; each unit is denied the other's secrets; the
  // README restarts and verifies the web unit and changes every path for another install
  assert.match(web, /^ReadWritePaths=%h\/work\/stet\/data\/reader$/m)
  assert.match(web, /^InaccessiblePaths=-%h\/\.config\/stet\/tick\.env$/m)
  assert.match(tick, /^InaccessiblePaths=-%h\/\.config\/stet\/web\.env$/m)
  assert.doesNotMatch(tick, /OWNER_KEY/)
  const rd = readFileSync(join(D, 'README.md'), 'utf8')
  assert.match(rd, /systemctl --user restart stet-web\.service/)
  assert.match(rd, /is-active stet-web\.service/)
  assert.match(rd, /sed -i 's#%h\/work\/stet#%h\/apps\/stet#g'/)
  assert.match(rd, /mkdir -p ~\/work\/stet\/data\/reader/)
  const readme = readFileSync(join(D, 'README.md'), 'utf8')
  assert.match(readme, /\[ -e ~\/\.config\/stet\/\$f \] \|\| install -m 600 \/dev\/null/)
  assert.doesNotMatch(readme.replace(/\[ -e [^\]]+\] \|\| install -m 600 \/dev\/null/g, ''), /install -m 600 \/dev\/null/, 'no bare install that truncates')
  // the launcher refuses an old node with one clear line
  const fake = join(mkdtempSync(join(tmpdir(), 'stet-oldnode-')), 'node')
  writeFileSync(fake, '#!/bin/sh\necho 22\n')
  chmodSync(fake, 0o755)
  const r = spawnSync(join(D, 'node.sh'), ['-v'], { env: { ...process.env, STET_NODE: fake }, encoding: 'utf8' })
  assert.equal(r.status, 78)
  assert.match(r.stderr, /needs Node 24 or newer/)
  const ok = spawnSync(join(D, 'node.sh'), ['-p', '1+1'], { env: { ...process.env, STET_NODE: process.execPath }, encoding: 'utf8' })
  assert.equal(ok.stdout.trim(), '2')
})
