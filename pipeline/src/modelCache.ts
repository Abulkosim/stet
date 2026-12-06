// Model answers keyed by a hash of everything the model saw. A re-run with the same inputs
// reuses the answer instead of asking again, so unchanged stories are not re-written.
// Only an answer that matches its schema is stored, and a stored answer is checked again before
// it is reused: a malformed answer is never replayed. A caller can add its own check (the
// verifier's exact index set): an answer that fails it is not stored either.
//
// Evidence: the exact system prompt and message a model saw (labelled texts with their headers
// and truncation) are kept under data/evidence/<sha256>.json, by digest, so provenance can point
// at what was shown, round by round.
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { openDb } from './db.ts'
import { sha1, sha256, writeAtomic } from './util.ts'
import { DATA_DIR } from './config.ts'
import { schemaProblems } from './writer/schema.ts'
import type { Writer } from './writer/writer.ts'

export async function cachedComplete(
  writer: Writer,
  kind: 'edit' | 'write' | 'verify',
  system: string,
  prompt: string,
  schema: object,
  label: string,
  model: string,
  validate?: (output: any) => string[],
  earlier: string[] = [],
): Promise<{ output: any; cached: boolean; model: string | null; key: string; evidence: Evidence }> {
  const key = `${kind}:${writer.name}:${sha1([model, system, prompt, JSON.stringify(schema)].join('\u0000'))}`
  const evidence = () => saveEvidence(system, prompt)
  const db = openDb()
  const ok = (o: unknown) => !schemaProblems(o, schema).length && !(validate?.(o).length)
  const hit = db.prepare('SELECT output, model FROM model_cache WHERE key = ?').get(key) as any
  if (hit) {
    try {
      const output = JSON.parse(hit.output)
      if (ok(output)) return { output, cached: true, model: hit.model, key, evidence: evidence() }
    } catch {}
    db.prepare('DELETE FROM model_cache WHERE key = ?').run(key)
  }
  // an answer made under an earlier system prompt (rules appended since) is carried over: it is
  // still judged by every check, and its evidence names the prompt it was really made under
  for (const old of earlier) {
    const k = `${kind}:${writer.name}:${sha1([model, old, prompt, JSON.stringify(schema)].join('\u0000'))}`
    const prev = db.prepare('SELECT output, model FROM model_cache WHERE key = ?').get(k) as any
    if (!prev) continue
    try {
      const output = JSON.parse(prev.output)
      if (ok(output)) return { output, cached: true, model: prev.model, key: k, evidence: saveEvidence(old, prompt) }
    } catch {}
  }
  const output = await writer.complete(system, prompt, schema, label)
  const used = writer.calls.at(-1)?.model ?? null
  if (schemaProblems(output, schema).length) throw Object.assign(new Error(`model answer does not match its schema (${label})`), { code: 'schema-invalid' })
  if (validate?.(output).length) throw Object.assign(new Error(`model answer breaks its contract (${label})`), { code: 'bad-answer' })
  db.prepare('INSERT OR REPLACE INTO model_cache (key, kind, output, model, created_at) VALUES (?, ?, ?, ?, ?)').run(key, kind, JSON.stringify(output), used, new Date().toISOString())
  return { output, cached: false, model: used, key, evidence: evidence() }
}

/** Where the exact input of a model call is kept: files under data/evidence/, by digest. */
export interface Evidence {
  system: string // evidence/<sha256>.json
  prompt: string // evidence/<sha256>.json
}

export function saveEvidence(system: string, prompt: string): Evidence {
  const put = (body: string) => {
    const digest = sha256(body)
    const rel = `evidence/${digest}.json`
    const f = join(DATA_DIR, rel)
    if (!existsSync(f)) writeAtomic(f, body)
    return rel
  }
  return { system: put(JSON.stringify({ system })), prompt: put(prompt) }
}
