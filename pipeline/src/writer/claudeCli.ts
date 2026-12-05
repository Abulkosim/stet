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
//   that no email address reaches the model.
// Calls run one at a time (the machine is small). Each call times out and is retried once.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Writer, WriterCall } from './writer.ts'

export interface ClaudeCliOptions {
  model: string // alias, e.g. "opus"
  timeoutSec: number
  bin?: string
}

const KEEP_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SHELL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'ANTHROPIC_API_KEY']

export function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of KEEP_ENV) if (process.env[k]) env[k] = process.env[k]!
  // STET_PROBE_NEGATIVE=1 leaves it out, only so the probe can show it catches the leak
  if (process.env.STET_PROBE_NEGATIVE !== '1') env.CLAUDE_CODE_SESSION_ORIGIN = 'claude_ai_chat'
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

interface RunOut {
  ok: boolean
  json?: any
  error?: string
  ms: number
}

function runOnce(bin: string, args: string[], prompt: string, timeoutSec: number): Promise<RunOut> {
  const t0 = performance.now()
  const cwd = mkdtempSync(join(tmpdir(), 'stet-writer-'))
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    }, timeoutSec * 1000)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => {
      clearTimeout(timer)
      rmSync(cwd, { recursive: true, force: true })
      resolve({ ok: false, error: `spawn: ${e.message}`, ms: Math.round(performance.now() - t0) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      rmSync(cwd, { recursive: true, force: true })
      const ms = Math.round(performance.now() - t0)
      if (timedOut) return resolve({ ok: false, error: `timed out after ${timeoutSec}s`, ms })
      let json: any
      try {
        json = JSON.parse(out)
      } catch {
        return resolve({ ok: false, error: `exit ${code}, output is not JSON: ${(err || out).slice(0, 300)}`, ms })
      }
      if (json.is_error || json.subtype !== 'success') return resolve({ ok: false, json, error: `exit ${code}, ${json.subtype}: ${String(json.result ?? '').slice(0, 300)}`, ms })
      if (!json.structured_output || typeof json.structured_output !== 'object') return resolve({ ok: false, json, error: 'no structured_output in the result', ms })
      resolve({ ok: true, json, ms })
    })
    child.stdin.end(prompt)
  })
}

export class ClaudeCliWriter implements Writer {
  name = 'claude-cli'
  calls: WriterCall[] = []
  private opts: ClaudeCliOptions
  constructor(opts: ClaudeCliOptions) {
    this.opts = opts
  }
  async complete(system: string, prompt: string, jsonSchema: object, label = 'call'): Promise<object> {
    const args = claudeArgs(system, jsonSchema, this.opts.model)
    let last: RunOut | null = null
    let totalMs = 0
    for (let attempt = 1; attempt <= 2; attempt++) {
      last = await runOnce(this.opts.bin ?? 'claude', args, prompt, this.opts.timeoutSec)
      totalMs += last.ms
      if (last.ok) {
        const model = Object.keys(last.json.modelUsage ?? {})[0]
        this.calls.push({ label, ms: totalMs, ok: true, model, costUsd: last.json.total_cost_usd, attempts: attempt })
        return last.json.structured_output
      }
    }
    this.calls.push({ label, ms: totalMs, ok: false, attempts: 2, error: last?.error })
    throw new Error(`writer failed twice (${label}): ${last?.error}`)
  }
}
