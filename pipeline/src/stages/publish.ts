// Stage 10, publish. Counts come from the database, never by hand. The edition is assembled,
// validated, written to data/editions/<date>.json with its provenance, then copied to latest.json.
// Edition numbers count up from the stored editions; a second run on the same day keeps the number.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { paths } from '../config.ts'
import { openDb } from '../db.ts'
import { getItem } from '../items.ts'
import { sha1 } from '../util.ts'
import { loadStage, writeAtomic, type RunCtx } from '../run.ts'
import { PROMPT_VERSION } from '../prompts.ts'
import { validateEdition, deltaText, SCHEMA_VERSION, type Edition, type Trim, type SourceKind } from '../../../shared/edition.ts'
import type { NoiseOut } from './noise.ts'
import type { FullTextOut } from './fulltext.ts'
import type { EditOut } from './edit.ts'
import type { JudgeOut } from './judgeStage.ts'

export function storedEditions(dir = paths.editions): { date: string; number: number }[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .map((f) => {
      try {
        const e = JSON.parse(readFileSync(join(dir, f), 'utf8'))
        return { date: e.date as string, number: e.number as number }
      } catch {
        return null
      }
    })
    .filter((x): x is { date: string; number: number } => !!x && Number.isInteger(x.number))
}

export function editionNumber(date: string, stored: { date: string; number: number }[]): number {
  const same = stored.find((e) => e.date === date)
  if (same) return same.number
  return Math.max(0, ...stored.map((e) => e.number)) + 1
}

export function publishStage(ctx: RunCtx) {
  const noise = loadStage<NoiseOut>(ctx, 'noise')
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const edit = loadStage<EditOut>(ctx, 'edit')
  const judged = loadStage<JudgeOut>(ctx, 'judge')
  const dir = ctx.dry ? join(ctx.dir) : paths.editions

  const stories = judged.stories.filter((s) => s.pass && s.story).map((s) => s.story!)
  const failed = new Map(judged.stories.filter((s) => !s.pass).map((s) => [s.storyId, s]))
  const trims: Trim[] = []
  for (const c of ft.candidates) {
    if (stories.some((s) => s.id === c.storyId)) continue
    const why = failed.has(c.storyId) ? 'could not verify' : edit.cuts[c.storyId]
    if (!why) continue
    const r = getItem(c.primary)!
    const src = ctx.sourceById.get(r.source_id)!
    trims.push({ id: `trim-${c.storyId}`, title: c.title, source: src.name, kind: src.kind as SourceKind, url: r.url, ...(r.published ? { published: r.published } : {}), why })
  }
  const stored = storedEditions(dir)
  const number = editionNumber(ctx.date, stored)
  const edition: Edition = {
    schemaVersion: SCHEMA_VERSION,
    number,
    date: ctx.date,
    generatedAt: ctx.now.toISOString(),
    window: { from: ctx.window.from.toISOString(), to: ctx.window.to.toISOString() },
    counts: { sourcesRead: noise.sourcesRead, itemsSeen: noise.itemsSeen, routine: noise.routine, kept: stories.length, cut: trims.length + noise.routine },
    stories,
    trims,
    noise: noise.noise,
  }
  const problems = validateEdition(edition)
  if (problems.length) throw new Error(`edition is not valid:\n  ${problems.join('\n  ')}`)
  if (!stories.length) throw new Error('no story passed the judge; nothing published')

  const file = join(dir, `${ctx.date}.json`)
  // Same content as the stored edition apart from its timestamp: leave the file alone.
  const body = (e: Edition) => JSON.stringify({ ...e, generatedAt: null, window: null })
  let unchanged = false
  if (existsSync(file)) {
    try {
      unchanged = body(JSON.parse(readFileSync(file, 'utf8'))) === body(edition)
    } catch {}
  }
  const models = [...new Set(judged.stories.flatMap((s) => s.attempts.map((a) => a.model)).concat(edit.model).filter(Boolean))]
  const provenance = {
    note: 'Written by pipeline/src/stages/publish.ts. Per story: the texts the writer read (files under data/texts/), every claim with the snippet and the text it was found in, and the judge result for each attempt. Counts come from data/stet.db.',
    date: ctx.date,
    number,
    generatedAt: ctx.now.toISOString(),
    writer: ctx.writer.name,
    models,
    promptVersion: PROMPT_VERSION,
    editor: { model: edit.model, cached: edit.cached, fallback: edit.fallback ?? null, picks: edit.picks },
    counts: { ...edition.counts, windowItems: noise.windowItems, sourcesRead: 'sources fetched ok in this run', itemsSeen: 'distinct URLs of items published in the window, noise included', routine: 'release noise in the window (noise rule)' },
    stories: judged.stories.map((s) => ({
      id: s.storyId,
      published: s.pass,
      verdict: s.pass ? 'pass' : 'could not verify',
      attempts: s.attempts,
      subjects: s.subjects,
      texts: s.texts.map((t) => ({ ...t, file: t.itemId })),
      claims: s.result?.matched ?? [],
      stats: s.result?.stats ?? null,
      finalFailures: s.result?.failures ?? ['no draft'],
      delta: s.story ? deltaText(s.story.delta) : null,
    })),
    trims: trims.map((t) => ({ id: t.id, why: t.why })),
  }
  if (!unchanged) writeAtomic(file, JSON.stringify(edition, null, 2) + '\n')
  writeAtomic(join(dir, `${ctx.date}.provenance.json`), JSON.stringify(provenance, null, 1) + '\n')
  // validate what is on disk, then point latest at it
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  const p2 = validateEdition(onDisk)
  if (p2.length) throw new Error(`stored edition is not valid: ${p2.join('; ')}`)
  writeAtomic(join(dir, 'latest.json'), readFileSync(file, 'utf8'))
  if (!ctx.dry) {
    const hash = sha1(readFileSync(file, 'utf8'))
    openDb().prepare('INSERT INTO editions (date, number, generated_at, file, hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT(date) DO UPDATE SET generated_at = excluded.generated_at, file = excluded.file, hash = excluded.hash').run(ctx.date, number, onDisk.generatedAt, file, hash)
  }
  return {
    out: { number, file, unchanged, stories: stories.length, trims: trims.length },
    line: `No. ${number} for ${ctx.date}: ${stories.length} stories, ${trims.length} trims, ${noise.routine} routine; ${unchanged ? 'same content as the stored edition, file left as it was' : `wrote ${file.replace(paths.editions, 'data/editions')}`} and latest.json`,
  }
}
