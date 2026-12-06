// Writer backed by Claude Code run headless (`claude -p`).
//
// Neutrality, tested with scripts/probe-writer.ts:
// - runs in a new empty temp directory, so no project CLAUDE.md, settings or git context
// - --setting-sources "" loads no user, project or local settings (and no user CLAUDE.md)
// - --tools "" gives the model no tools; --strict-mcp-config with no config gives no MCP servers
// - --system-prompt replaces Claude Code's default system prompt
// - --no-session-persistence keeps nothing on disk
// - a minimal environment: no GitHub token or other keys from the pipeline's environment
// - CLAUDE_CODE_SESSION_ORIGIN=claude_ai_chat: without it the CLI adds the signed-in account's
//   email address to the context ("userEmail"). This variable is undocumented; the probe checks
//   that no email address reaches the model. Only the probe script can leave it out (its
//   negative control), through the `env` option; no environment variable turns it off.
//
// Failures are reported as fixed codes, never as the CLI's own text (which can carry home paths
// or account details). An answer is accepted only when the process exited 0, the envelope is an
// object that reports success, and structured_output matches the schema. A failed call is tried
// once more; that is the only retry for transport failures in the pipeline.
// Calls run one at a time (the machine is small).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Writer, WriterCall } from './writer.ts'
import { schemaProblems } from './schema.ts'

export interface ClaudeCliOptions {
  model: string // alias, e.g. "opus"
  timeoutSec: number
  bin?: string
  env?: () => Record<string, string> // the probe's negative control only
  name?: string
}

export const CLI_ERRORS = ['spawn-failed', 'timeout', 'exit-nonzero', 'not-json', 'bad-envelope', 'cli-error', 'no-structured-output', 'schema-invalid', 'writer-auth'] as const
export type CliError = (typeof CLI_ERRORS)[number]

export class WriterError extends Error {
  code: CliError
  constructor(code: CliError, label: string) {
    super(`writer failed (${label}): ${code}`)
    this.code = code
  }
}

const KEEP_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SHELL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'ANTHROPIC_API_KEY']

export function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of KEEP_ENV) if (process.env[k]) env[k] = process.env[k]!
  env.CLAUDE_CODE_SESSION_ORIGIN = 'claude_ai_chat'
  env.DISABLE_AUTOUPDATER = '1'
  return env
}

export function claudeArgs(system: string, schema: object, model: string): string[] {
  return [
    '-p',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
    '--tools', '',
    '--system-prompt', system,
    '--no-session-persistence',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--model', model,
  ]
}

export interface RunOut {
  ok: boolean
  json?: any
  code?: CliError
  ms: number
}

// what the CLI says when it has no login: no call can succeed until someone logs in again.
// A structured answer first (an HTTP 401 from the API, an authentication error type); else only a
// complete, known top-level diagnostic of the CLI's own: the whole text (stdout, stderr or the
// envelope's result) is that one line. A dependency's message ("MCP connection failed" followed by
// "Not logged in to Linear", or "MCP server is not logged in") is never a logout.
const LOGGED_OUT = [
  /^not logged in(?: · please run \/login)?\.?$/i,
  /^invalid api key(?: · please run \/login)?\.?$/i,
  /^please run \/login\.?$/i,
  /^oauth token (?:has )?(?:expired|been revoked)(?:[.:·][^\n]*)?$/i,
  /^failed to authenticate(?:[.:·][^\n]*)?$/i,
]
const loggedOutText = (...parts: string[]) =>
  parts.some((p) => {
    const t = p.trim()
    return t.length > 0 && t.length <= 500 && !/[\r\n]/.test(t) && LOGGED_OUT.some((re) => re.test(t))
  })
const structuredAuth = (j: Record<string, any>) => j.api_error_status === 401 || j.error?.type === 'authentication_error' || j.error === 'authentication_error'

/** Decide what one CLI run produced. Pure, so every failure shape can be tested. */
export function interpret(exitCode: number | null, stdout: string, schema: object, stderr = ''): { ok: true; json: any } | { ok: false; code: CliError } {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    if (exitCode !== 0 && loggedOutText(stdout, stderr)) return { ok: false, code: 'writer-auth' }
    return { ok: false, code: exitCode === 0 ? 'not-json' : 'exit-nonzero' }
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, code: 'bad-envelope' }
  const j = json as Record<string, any>
  if (j.is_error === true && (structuredAuth(j) || loggedOutText(typeof j.result === 'string' ? j.result : '', stderr))) return { ok: false, code: 'writer-auth' }
  if (j.is_error === true || j.subtype !== 'success') return { ok: false, code: 'cli-error' }
  if (exitCode !== 0) return { ok: false, code: 'exit-nonzero' }
  const so = j.structured_output
  if (typeof so !== 'object' || so === null || Array.isArray(so)) return { ok: false, code: 'no-structured-output' }
  if (schemaProblems(so, schema).length) return { ok: false, code: 'schema-invalid' }
  return { ok: true, json: j }
}

function runOnce(bin: string, args: string[], prompt: string, timeoutSec: number, env: Record<string, string>, schema: object): Promise<RunOut> {
  const t0 = performance.now()
  const cwd = mkdtempSync(join(tmpdir(), 'stet-writer-'))
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (r: Omit<RunOut, 'ms'>) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        rmSync(cwd, { recursive: true, force: true })
      } catch {}
      resolve({ ...r, ms: Math.round(performance.now() - t0) })
    }
    let timedOut = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      return finish({ ok: false, code: 'spawn-failed' })
    }
    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    }, timeoutSec * 1000)
    let out = ''
    let err = ''
    child.stdout!.on('data', (d) => (out += d))
    child.stderr!.on('data', (d) => (err += d))
    child.stdin!.on('error', () => {})
    child.on('error', () => finish({ ok: false, code: 'spawn-failed' }))
    child.on('close', (exit) => {
      try {
        if (timedOut) return finish({ ok: false, code: 'timeout' })
        const r = interpret(exit, out, schema, err)
        // the CLI's own text can carry home paths and account details: only its size is shown
        if (!r.ok && process.env.STET_DEBUG) console.error(`writer ${r.code} (stderr ${err.length} bytes, not shown)`)
        finish(r.ok ? { ok: true, json: r.json } : { ok: false, code: r.code })
      } catch {
        finish({ ok: false, code: 'bad-envelope' })
      }
    })
    child.stdin!.end(prompt)
  })
}

// once the CLI says it is logged out, no later call of this process spawns it again
let loggedOut = false
export const writerAuthFailed = () => loggedOut
export const resetWriterAuth = () => {
  loggedOut = false
}

export class ClaudeCliWriter implements Writer {
  name: string
  calls: WriterCall[] = []
  private opts: ClaudeCliOptions
  constructor(opts: ClaudeCliOptions) {
    this.opts = opts
    this.name = opts.name ?? 'claude-cli'
  }
  get model() {
    return this.opts.model
  }
  async complete(system: string, prompt: string, jsonSchema: object, label = 'call'): Promise<object> {
    const args = claudeArgs(system, jsonSchema, this.opts.model)
    const env = (this.opts.env ?? cleanEnv)()
    let last: RunOut | null = null
    let totalMs = 0
    if (loggedOut) {
      this.calls.push({ label, ms: 0, ok: false, attempts: 0, error: 'writer-auth' })
      throw new WriterError('writer-auth', label)
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      last = await runOnce(this.opts.bin ?? 'claude', args, prompt, this.opts.timeoutSec, env, jsonSchema)
      totalMs += last.ms
      if (last.code === 'writer-auth') {
        loggedOut = true
        break
      }
      if (last.ok) {
        const model = Object.keys(last.json.modelUsage ?? {})[0]
        this.calls.push({ label, ms: totalMs, ok: true, model, costUsd: typeof last.json.total_cost_usd === 'number' ? last.json.total_cost_usd : undefined, attempts: attempt })
        return last.json.structured_output
      }
    }
    this.calls.push({ label, ms: totalMs, ok: false, attempts: loggedOut ? 1 : 2, error: last?.code })
    throw new WriterError(last?.code ?? 'bad-envelope', label)
  }
}
