// Stage 11, publish. Counts come from this run's own fetch log and the database, never by hand.
//
// How an edition becomes visible, so a crash at any point leaves a consistent state:
// 1. The edition number is reserved for the date inside a SQLite write transaction (a retry of
//    the same date reuses it). A damaged dated edition file stops publication and is named.
// 2. The edition and its provenance are written as new files under
//    data/editions/archive/<date>/<run id>.{json,provenance.json}; they are never overwritten.
// 3. data/editions/manifest.json is written atomically. It names the pair and their digests and
//    is the single switch: the published edition is the one the manifest names.
// 4. The files the app reads, data/editions/<date>.json and latest.json (and <date>.provenance.json),
//    are copies made from the manifest. If a run stops between 3 and 4, the next run (or
//    `pnpm edition --stage=publish`) finds them out of step with the manifest and repairs them.
// A run never moves the manifest back to an older date or an older run of the same date.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { paths, DATA_DIR } from '../config.ts'
import { openDb, tx } from '../db.ts'
import { getItem } from '../items.ts'
import { sha256, writeAtomic } from '../util.ts'
import { publishedForEdition } from '../texts.ts'
import { loadStage, type RunCtx } from '../run.ts'
import { PROMPT_VERSION, CUT_REASONS, type CutReason } from '../prompts.ts'
import { validateEdition, deltaText, SCHEMA_VERSION, type Edition, type Trim, type SourceKind } from '../../../shared/edition.ts'
import type { NoiseOut } from './noise.ts'
import type { FullTextOut } from './fulltext.ts'
import type { EditOut } from './edit.ts'
import type { JudgeOut } from './judgeStage.ts'
import type { VerifyOut } from './verify.ts'

export interface Manifest {
  schema: 1
  date: string
  number: number
  runId: string
  generatedAt: string
  edition: { file: string; sha256: string } // relative to data/editions/
  provenance: { file: string; sha256: string }
}

/** Every dated edition file, and the ones that cannot be read. A damaged file is reported, never skipped. */
export function storedEditions(dir = paths.editions): { editions: { date: string; number: number }[]; damaged: string[] } {
  const editions: { date: string; number: number }[] = []
  const damaged: string[] = []
  if (!existsSync(dir)) return { editions, damaged }
  for (const f of readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))) {
    try {
      const e = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      if (e?.date !== f.slice(0, 10) || !Number.isInteger(e?.number)) throw new Error('bad')
      editions.push({ date: e.date, number: e.number })
    } catch {
      damaged.push(f)
    }
  }
  return { editions, damaged }
}

/** Reserve the edition number for a date: inside one write transaction, reused on retry. */
export function reserveNumber(date: string, runId: string, fileMax: number): number {
  const db = openDb()
  return tx(() => {
    const have = db.prepare('SELECT number FROM editions WHERE date = ?').get(date) as any
    if (have) return have.number as number
    const dbMax = (db.prepare('SELECT MAX(number) AS n FROM editions').get() as any)?.n ?? 0
    const n = Math.max(dbMax, fileMax) + 1
    db.prepare("INSERT INTO editions (date, number, generated_at, file, hash, run_id) VALUES (?, ?, ?, '', '', ?)").run(date, n, new Date().toISOString(), runId)
    return n
  }, 'IMMEDIATE')
}

export function readManifest(dir = paths.editions): Manifest | null {
  const f = join(dir, 'manifest.json')
  if (!existsSync(f)) return null
  try {
    const m = JSON.parse(readFileSync(f, 'utf8'))
    return m?.schema === 1 && m.edition?.file && m.provenance?.file ? m : null
  } catch {
    return null
  }
}

/** Make the files the app reads match the manifest. Returns what it rewrote. */
export function materialise(dir = paths.editions): string[] {
  const m = readManifest(dir)
  if (!m) return []
  const ed = readFileSync(join(dir, m.edition.file), 'utf8')
  const pv = readFileSync(join(dir, m.provenance.file), 'utf8')
  if (sha256(ed) !== m.edition.sha256 || sha256(pv) !== m.provenance.sha256) throw new Error(`the files named by ${join(dir, 'manifest.json')} do not match their digests`)
  const want: [string, string][] = [
    [`${m.date}.provenance.json`, pv],
    [`${m.date}.json`, ed],
    ['latest.json', ed],
  ]
  const wrote: string[] = []
  for (const [f, body] of want) {
    const p = join(dir, f)
    let cur = ''
    try {
      cur = readFileSync(p, 'utf8')
    } catch {}
    if (cur !== body) {
      writeAtomic(p, body)
      wrote.push(f)
    }
  }
  return wrote
}

/** A long source title shortened at a word boundary, never rewritten. */
export function shortTitle(t: string, max = 80): string {
  const s = t.replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1).replace(/\s+\S*$/, '').replace(/[\s,;:.\-–]+$/, '')
  return `${cut || s.slice(0, max - 1)}…`
}

export function publishStage(ctx: RunCtx) {
  const noise = loadStage<NoiseOut>(ctx, 'noise')
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const edit = loadStage<EditOut>(ctx, 'edit')
  const judged = loadStage<JudgeOut>(ctx, 'judge')
  const verified = loadStage<VerifyOut>(ctx, 'verify')
  const dir = paths.editions

  // a story is published only when it passed the code judge and the verifier
  const passed = verified.stories.filter((s) => s.pass && s.story)
  const stories = edit.picks.map((p) => passed.find((s) => s.storyId === p.id)?.story).filter((s): s is NonNullable<typeof s> => !!s)
  const written = new Set(judged.stories.map((s) => s.storyId))
  const trims: Trim[] = []
  const trimReason: Record<string, CutReason> = {}
  for (const c of ft.candidates) {
    if (stories.some((s) => s.id === c.storyId)) continue
    const code: CutReason | undefined = written.has(c.storyId) ? 'unverified' : edit.cuts[c.storyId]
    if (!code) continue
    const r = getItem(c.primary)!
    const src = ctx.sourceById.get(r.source_id)!
    const published = publishedForEdition(r.published, r.date_precision)
    trimReason[c.storyId] = code
    trims.push({ id: `trim-${c.storyId}`, title: shortTitle(c.title), source: src.name, kind: src.kind as SourceKind, url: c.binding?.url ?? r.url, ...(published ? { published } : {}), why: CUT_REASONS[code] })
  }
  const noiseSum = noise.noise.reduce((n, x) => n + x.count, 0)
  if (noiseSum !== noise.routine) throw new Error(`noise lines add up to ${noiseSum} but routine is ${noise.routine}`)
  const edition: Edition = {
    schemaVersion: SCHEMA_VERSION,
    number: 0,
    date: ctx.date,
    timezone: ctx.cfg.timezone,
    generatedAt: ctx.now.toISOString(),
    window: { from: ctx.window.from.toISOString(), to: ctx.window.to.toISOString() },
    counts: { sourcesRead: noise.sourcesRead, itemsSeen: noise.itemsSeen, routine: noise.routine, kept: stories.length, cut: trims.length + noise.routine },
    stories,
    trims,
    noise: noise.noise,
  }
  if (!stories.length) throw new Error('no story passed the judge and the verifier; nothing published')

  // the number: reserved in the database for a real run; a dry run only counts the files
  const stored = storedEditions(dir)
  const otherDamaged = stored.damaged.filter((f) => f !== `${ctx.date}.json`)
  if (otherDamaged.length) throw new Error(`damaged edition file${otherDamaged.length > 1 ? 's' : ''} in data/editions: ${otherDamaged.join(', ')}; repair or move ${otherDamaged.length > 1 ? 'them' : 'it'} before publishing`)
  const fileMax = Math.max(0, ...stored.editions.filter((e) => e.date !== ctx.date).map((e) => e.number))
  if (ctx.dry) edition.number = stored.editions.find((e) => e.date === ctx.date)?.number ?? fileMax + 1
  else {
    const prev = readManifest(dir)
    if (prev && (prev.date > ctx.date || (prev.date === ctx.date && prev.generatedAt > edition.generatedAt))) {
      throw new Error(`a newer edition is already published (${prev.date}, run ${prev.runId}); not replacing it with this older run`)
    }
    edition.number = reserveNumber(ctx.date, ctx.runId, fileMax)
  }
  const problems = validateEdition(edition)
  if (problems.length) throw new Error(`edition is not valid:\n  ${problems.join('\n  ')}`)

  const models = [...new Set([...judged.stories.flatMap((s) => s.attempts.map((a) => a.model)), edit.model, ...verified.stories.flatMap((s) => [s.rewrite?.model, ...s.rounds.map((r) => r.model)])].filter(Boolean))]
  const provenance = {
    note: 'Written by pipeline/src/stages/publish.ts. Per story: the texts the writer read (data/texts/<sha256>.txt, by digest), every sentence with its claim and the text it cites, what the code judge flagged, and every verdict of the entailment verifier. Counts come from this run\'s fetch log in data/stet.db.',
    runId: ctx.runId,
    date: ctx.date,
    number: edition.number,
    generatedAt: ctx.now.toISOString(),
    writer: ctx.writer.name,
    verifier: { name: ctx.verifier.name, model: ctx.cfg.verifierModel },
    models,
    promptVersion: PROMPT_VERSION,
    editor: { model: edit.model, cached: edit.cached, fallback: edit.fallback ?? null, picks: edit.picks, filledFromRank: edit.filled },
    counts: { ...edition.counts, windowItems: noise.windowItems, sourcesRead: 'sources fetched ok in this run (its fetch log)', itemsSeen: 'distinct canonical URLs of items published in the window, noise included', routine: 'release noise in the window (noise rule)' },
    stories: verified.stories.map((v) => {
      const j = judged.stories.find((s) => s.storyId === v.storyId)!
      const c = ft.candidates.find((x) => x.storyId === v.storyId)
      return {
        id: v.storyId,
        published: v.pass,
        verdict: v.pass ? 'pass' : 'could not verify',
        binding: c?.binding ?? null,
        attempts: j.attempts,
        error: j.error ?? null,
        subjects: j.subjects,
        texts: j.texts.map((t) => ({ ...t, file: `texts/${t.file}` })),
        sentences: v.result?.sentences ?? [],
        codeFailures: v.result?.failures ?? j.result?.failures ?? ['no draft'],
        verifier: v.rounds.map((r) => ({ model: r.model, cached: r.cached, error: r.error ?? null, pass: r.pass, verdicts: r.verdicts })),
        rewriteAfterVerifier: v.rewrite,
        delta: v.story ? deltaText(v.story.delta) : null,
      }
    }),
    trims: trims.map((t) => ({ id: t.id, reason: trimReason[t.id.replace(/^trim-/, '')], why: t.why })),
  }
  const edBody = JSON.stringify(edition, null, 2) + '\n'
  const pvBody = JSON.stringify(provenance, null, 1) + '\n'

  if (ctx.dry) {
    writeAtomic(join(ctx.dir, 'edition.json'), edBody)
    writeAtomic(join(ctx.dir, 'provenance.json'), pvBody)
    return { out: { number: edition.number, file: join(ctx.dir, 'edition.json'), stories: stories.length, trims: trims.length }, line: `dry: No. ${edition.number} for ${ctx.date}: ${stories.length} stories, ${trims.length} trims, ${noise.routine} routine; wrote ${relative(DATA_DIR, join(ctx.dir, 'edition.json'))} (nothing published)` }
  }

  // 2. immutable archive files for this run
  const edRel = `archive/${ctx.date}/${ctx.runId}.json`
  const pvRel = `archive/${ctx.date}/${ctx.runId}.provenance.json`
  writeAtomic(join(dir, edRel), edBody)
  writeAtomic(join(dir, pvRel), pvBody)
  // 3. the switch
  const manifest: Manifest = { schema: 1, date: ctx.date, number: edition.number, runId: ctx.runId, generatedAt: edition.generatedAt, edition: { file: edRel, sha256: sha256(edBody) }, provenance: { file: pvRel, sha256: sha256(pvBody) } }
  writeAtomic(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n')
  // 4. the copies the app reads, made from the manifest and checked
  materialise(dir)
  const onDisk = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'))
  const p2 = validateEdition(onDisk)
  if (p2.length) throw new Error(`stored edition is not valid: ${p2.join('; ')}`)
  openDb().prepare('UPDATE editions SET generated_at = ?, file = ?, hash = ?, run_id = ? WHERE date = ?').run(edition.generatedAt, `editions/${edRel}`, manifest.edition.sha256, ctx.runId, ctx.date)
  return {
    out: { number: edition.number, file: edRel, stories: stories.length, trims: trims.length, manifest },
    line: `No. ${edition.number} for ${ctx.date}: ${stories.length} stories, ${trims.length} trims, ${noise.routine} routine; wrote editions/${edRel}, switched manifest.json, copied to ${ctx.date}.json and latest.json${stored.damaged.length ? ` (replaced damaged ${stored.damaged.join(', ')})` : ''}`,
  }
}
