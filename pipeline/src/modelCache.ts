// Model answers keyed by a hash of everything the model saw. A re-run with the same inputs
// reuses the answer instead of asking again, so unchanged stories are not re-written.
// Only an answer that matches its schema is stored, and a stored answer is checked again before
// it is reused: a malformed answer is never replayed.
import { openDb } from './db.ts'
import { sha1 } from './util.ts'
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
): Promise<{ output: any; cached: boolean; model: string | null; key: string }> {
  const key = `${kind}:${writer.name}:${sha1([model, system, prompt, JSON.stringify(schema)].join('\u0000'))}`
  const db = openDb()
  const hit = db.prepare('SELECT output, model FROM model_cache WHERE key = ?').get(key) as any
  if (hit) {
    try {
      const output = JSON.parse(hit.output)
      if (!schemaProblems(output, schema).length) return { output, cached: true, model: hit.model, key }
    } catch {}
    db.prepare('DELETE FROM model_cache WHERE key = ?').run(key)
  }
  const output = await writer.complete(system, prompt, schema, label)
  const used = writer.calls.at(-1)?.model ?? null
  if (schemaProblems(output, schema).length) throw new Error(`model answer does not match its schema (${label})`)
  db.prepare('INSERT OR REPLACE INTO model_cache (key, kind, output, model, created_at) VALUES (?, ?, ?, ?, ?)').run(key, kind, JSON.stringify(output), used, new Date().toISOString())
  return { output, cached: false, model: used, key }
}
