// Paths and hand-edited configuration (config/*.json). STET_DATA_DIR moves the data folder,
// STET_CONFIG_DIR the config folder (tests use both).
import { readFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Source } from './types.ts'

export const ROOT = resolve(import.meta.dirname, '..', '..')
export const DATA_DIR = process.env.STET_DATA_DIR ? resolve(process.env.STET_DATA_DIR) : join(ROOT, 'data')
export const CONFIG_DIR = process.env.STET_CONFIG_DIR ? resolve(process.env.STET_CONFIG_DIR) : join(ROOT, 'config')

export const paths = {
  db: join(DATA_DIR, 'stet.db'),
  editions: join(DATA_DIR, 'editions'),
  texts: join(DATA_DIR, 'texts'),
  cache: join(DATA_DIR, 'cache'),
  runs: join(DATA_DIR, 'runs'),
}
for (const p of [paths.editions, paths.texts, paths.cache, paths.runs]) mkdirSync(p, { recursive: true })

export interface Topic {
  name: string // plain words shown in the edition
  keywords: string[] // lower-case; a match in title or opening text raises the rank
}

export interface EditionConfig {
  timezone: string // the reader's time zone; the edition's date is the local date
  time: string // HH:MM local, when the edition is meant to be read (not used by the pipeline yet)
  depth: number // number of stories
  windowHours: number
  candidates: number // clusters kept after ranking
  model: string // claude CLI model alias for the editor and the writer
  verifierModel: string // claude CLI model alias for the entailment verifier; a different model from the writer's
  writerTimeoutSec: number
}

const readJson = (f: string) => JSON.parse(readFileSync(join(CONFIG_DIR, f), 'utf8'))

export function loadSources(): Source[] {
  return (readJson('sources.json') as Source[]).filter((s) => s.enabled !== false)
}
export function loadTopics(): Topic[] {
  return readJson('topics.json').topics
}
export function loadEditionConfig(): EditionConfig {
  const d: EditionConfig = { timezone: 'Asia/Tashkent', time: '07:00', depth: 6, windowHours: 48, candidates: 25, model: 'opus', verifierModel: 'sonnet', writerTimeoutSec: 300 }
  return { ...d, ...readJson('edition.json') }
}

/** The reader's local date (YYYY-MM-DD) in a time zone. */
export function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
