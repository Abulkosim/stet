// Model answers keyed by a hash of everything the model saw. A re-run with the same inputs
// reuses the answer instead of asking again, so unchanged stories are not re-written.
import { openDb } from './db.ts'
import { sha1 } from './util.ts'
import type { Writer } from './writer/writer.ts'

export async function cachedComplete(
  writer: Writer,
  kind: 'edit' | 'write',
  system: string,
  prompt: string,
  schema: object,
  label: string,
  model: string,
): Promise<{ output: any; cached: boolean; model: string | null; key: string }> {
  const key = `${kind}:${writer.name}:${sha1([model, system, prompt, JSON.stringify(schema)].join('\u0000'))}`
  const db = openDb()
  const hit = db.prepare('SELECT output, model FROM model_cache WHERE key = ?').get(key) as any
  if (hit) return { output: JSON.parse(hit.output), cached: true, model: hit.model, key }
  const output = await writer.complete(system, prompt, schema, label)
  const used = writer.calls.at(-1)?.model ?? null
  db.prepare('INSERT OR REPLACE INTO model_cache (key, kind, output, model, created_at) VALUES (?, ?, ?, ?, ?)').run(key, kind, JSON.stringify(output), used, new Date().toISOString())
  return { output, cached: false, model: used, key }
}
