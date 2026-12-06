// Stage 11, publish. Counts come from this run's snapshot of the window, never by hand.
//
// The contract with the app is shared/manifest.ts. How an edition becomes visible, so a crash at
// any point leaves the reader on a complete, valid edition:
// 1. Recovery first (recoverPublication): a damaged manifest stops everything with a clear
//    message; an old-layout manifest is migrated; the SQLite publication rows are reconciled
//    from the committed manifest.
// 2. The edition number is reserved for the date inside a SQLite write transaction. The numbers
//    already committed to files win: a date in the manifest or the archive keeps its number,
//    so rebuilding SQLite from the files never renumbers.
// 3. The edition and its provenance are written to content-addressed files that are never
//    rewritten: data/editions/archive/<date>/<sha256>.json and <sha256>.provenance.json, each
//    named by the digest of its own bytes.
// 4. data/editions/manifest.json is replaced in one rename. It names the pair and keeps earlier
//    editions in `previous` (newest first, one per date, at most 30); a republish of the same
//    date replaces that date's entry. The app reads only the manifest.
// 5. The committed manifest is read back and checked, and SQLite is reconciled from it.
// The run lock is held throughout. A run never moves the manifest back to an older date or an
// older run of the same date, and a run whose edition says exactly what the published one says
// leaves the manifest as it is.
import { readFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { paths, DATA_DIR } from '../config.ts'
import { openDb, tx } from '../db.ts'
import { getItem } from '../items.ts'
import { sha256, writeAtomic, writeDurable, syncDir } from '../util.ts'
import { publishedForEdition } from '../texts.ts'
import { loadStage, lockHeld, acquireLock, type RunCtx } from '../run.ts'
import { PROMPT_VERSION, CUT_REASONS, NEUTRAL_CUT, type CutReason } from '../prompts.ts'
import { validateEdition, deltaText, SCHEMA_VERSION, type Edition, type Trim, type SourceKind } from '../../../shared/edition.ts'
import { MANIFEST_SCHEMA, validateManifest, type Manifest, type Published } from '../../../shared/manifest.ts'
import type { NoiseOut } from './noise.ts'
import type { RankOut, Candidate } from './rank.ts'
import type { FullTextOut } from './fulltext.ts'
import type { EditOut } from './edit.ts'
import type { JudgeOut } from './judgeStage.ts'
import type { VerifyOut } from './verify.ts'
import { buildRest } from '../rest.ts'
import { itemKind, itemSourceName } from '../kinds.ts'
import { linksToPlace, applyReceipts, replayReceipts, urlIdentity, type Receipt, type SentLink } from '../inbox.ts'
import { INBOX_SOURCE } from '../config.ts'
import { sha1 } from '../util.ts'
import { isPost } from '../kinds.ts'
import { getText } from '../texts.ts'
import { postTitle, itemCredit } from '../titles.ts'
import { cleanByline } from '../story.ts'
import { metaOf, type ItemRow } from '../items.ts'
import type { Source } from '../types.ts'

export type { Manifest }

/** A state of data/editions/ that needs a person: named, never skipped. */
export class RecoveryError extends Error {}

const MAX_PREVIOUS = 30

// ---------- reading what is committed ----------

/** The bytes of a file the manifest names, checked against its digest; null when missing or different. */
function readRef(dir: string, ref: { file: string; sha256: string }): Buffer | null {
  const f = join(dir, ref.file)
  if (!existsSync(f)) return null
  const b = readFileSync(f)
  return sha256(b) === ref.sha256 ? b : null
}

/**
 * Check one published pair. `damage`: a file missing, not matching its digest, not JSON, or not
 * the edition its entry names; the manifest cannot be served. `contract`: the edition fails the
 * current validateEdition (an edition written under an earlier contract); the next publication
 * replaces it, so this is reported, not fatal.
 */
export function publishedProblems(dir: string, p: Published): { damage: string[]; contract: string[] } {
  const damage: string[] = []
  const contract: string[] = []
  const ed = readRef(dir, p.edition)
  if (!ed) damage.push(`${p.edition.file} is missing or does not match its digest`)
  if (!readRef(dir, p.provenance)) damage.push(`${p.provenance.file} is missing or does not match its digest`)
  if (ed) {
    try {
      const e = JSON.parse(ed.toString('utf8'))
      if (e?.date !== p.date || e?.number !== p.number) damage.push(`${p.edition.file} says No. ${e?.number} for ${e?.date}, the manifest says No. ${p.number} for ${p.date}`)
      const v = validateEdition(e)
      if (v.length) contract.push(`${p.edition.file} fails the current contract: ${v.slice(0, 3).join('; ')}`)
    } catch {
      damage.push(`${p.edition.file} is not JSON`)
    }
  }
  return { damage, contract }
}

type Loaded = { manifest: Manifest } | { legacy: { date: string; number: number; runId: string; generatedAt: string; edition: { file: string; sha256: string }; provenance: { file: string; sha256: string } } } | null

/** The manifest as committed. A missing manifest is null; a damaged one is a RecoveryError. */
export function loadManifest(dir = paths.editions): Loaded {
  const f = join(dir, 'manifest.json')
  if (!existsSync(f)) return null
  let m: any
  try {
    m = JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    throw new RecoveryError(`${f} is damaged (not JSON). The app cannot tell which edition is published. Restore it from a backup, or write it again from the newest archive pair under ${join(dir, 'archive')}, before running the pipeline.`)
  }
  if (m?.schema === 1) return { legacy: m }
  const problems = validateManifest(m)
  if (problems.length) throw new RecoveryError(`${f} is damaged: ${problems.slice(0, 4).join('; ')}. Repair it before running the pipeline.`)
  const cur = publishedProblems(dir, m).damage
  if (cur.length) throw new RecoveryError(`${f} names an edition that cannot be served: ${cur.join('; ')}. Repair the archive or the manifest before running the pipeline.`)
  return { manifest: m as Manifest }
}

export function readManifest(dir = paths.editions): Manifest | null {
  const l = loadManifest(dir)
  return l && 'manifest' in l ? l.manifest : null
}

// ---------- archive ----------

/** Write bytes under archive/<date>/<sha256><suffix>, unless that exact file is already there. Never rewrites good bytes. */
function archive(dir: string, date: string, body: string, suffix: '.json' | '.provenance.json'): { file: string; sha256: string } {
  const digest = sha256(body)
  const file = `archive/${date}/${digest}${suffix}`
  const f = join(dir, file)
  if (!(existsSync(f) && sha256(readFileSync(f)) === digest)) writeDurable(f, body)
  return { file, sha256: digest }
}

/** Re-read archived files and check each against its digest: run before the manifest points at them. */
export function verifyArchived(dir: string, refs: { file: string; sha256: string }[]) {
  for (const r of refs) {
    const got = existsSync(join(dir, r.file)) ? sha256(readFileSync(join(dir, r.file))) : 'missing'
    if (got !== r.sha256) throw new Error(`archived ${r.file} does not match its digest (${got.slice(0, 12)}), manifest left as it is`)
  }
}

/** Every archived edition, by its bytes. A file whose bytes do not match its name is damaged and named. */
export function archivedEditions(dir = paths.editions): { editions: { date: string; number: number; file: string }[]; damaged: string[] } {
  const editions: { date: string; number: number; file: string }[] = []
  const damaged: string[] = []
  const root = join(dir, 'archive')
  if (!existsSync(root)) return { editions, damaged }
  for (const date of readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
    for (const f of readdirSync(join(root, date)).filter((f) => /^[0-9a-f]{64}\.json$/.test(f))) {
      const rel = `archive/${date}/${f}`
      try {
        const b = readFileSync(join(dir, rel))
        if (sha256(b) !== f.slice(0, 64)) throw new Error('digest')
        const e = JSON.parse(b.toString('utf8'))
        if (e?.date !== date || !Number.isInteger(e?.number)) throw new Error('bad')
        editions.push({ date, number: e.number, file: rel })
      } catch {
        damaged.push(rel)
      }
    }
  }
  return { editions, damaged }
}

/** The numbers committed to files: the manifest first, then the archive. */
export function committedNumbers(dir = paths.editions, m: Manifest | null = readManifest(dir)): { byDate: Map<string, number>; max: number; damaged: string[] } {
  const byDate = new Map<string, number>()
  for (const p of m ? [m, ...m.previous] : []) if (!byDate.has(p.date)) byDate.set(p.date, p.number)
  const a = archivedEditions(dir)
  const inManifest = new Set(byDate.keys())
  for (const e of a.editions) if (!inManifest.has(e.date)) byDate.set(e.date, Math.max(byDate.get(e.date) ?? 0, e.number))
  const max = Math.max(0, ...byDate.values(), ...a.editions.map((e) => e.number))
  return { byDate, max, damaged: a.damaged }
}

/**
 * Reserve the edition number for a date, inside one write transaction. A number already committed
 * to files for this date is the number; otherwise the database's reservation for the date; else
 * one more than anything the database or the files know.
 */
export function reserveNumber(date: string, runId: string, files: { byDate: Map<string, number>; max: number }): number {
  const db = openDb()
  return tx(() => {
    const fromFiles = files.byDate.get(date)
    const have = db.prepare('SELECT number FROM editions WHERE date = ?').get(date) as any
    if (fromFiles !== undefined) {
      if (have?.number !== fromFiles) {
        db.prepare("DELETE FROM editions WHERE number = ? AND date != ? AND file = ''").run(fromFiles, date)
        db.prepare('DELETE FROM editions WHERE date = ?').run(date)
        db.prepare("INSERT INTO editions (date, number, generated_at, file, hash, run_id) VALUES (?, ?, ?, '', '', ?)").run(date, fromFiles, new Date().toISOString(), runId)
      }
      return fromFiles
    }
    if (have) return have.number as number
    const dbMax = (db.prepare('SELECT MAX(number) AS n FROM editions').get() as any)?.n ?? 0
    const n = Math.max(dbMax, files.max) + 1
    db.prepare("INSERT INTO editions (date, number, generated_at, file, hash, run_id) VALUES (?, ?, ?, '', '', ?)").run(date, n, new Date().toISOString(), runId)
    return n
  }, 'IMMEDIATE')
}

/** Make the SQLite publication rows say what the committed manifest says. */
export function reconcileDb(m: Manifest) {
  const db = openDb()
  tx(() => {
    for (const p of [m, ...m.previous]) {
      db.prepare('DELETE FROM editions WHERE number = ? AND date != ?').run(p.number, p.date)
      db.prepare('INSERT INTO editions (date, number, generated_at, file, hash, run_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(date) DO UPDATE SET number = excluded.number, generated_at = excluded.generated_at, file = excluded.file, hash = excluded.hash, run_id = excluded.run_id').run(
        p.date, p.number, p.generatedAt, `editions/${p.edition.file}`, p.edition.sha256, p.runId,
      )
    }
  }, 'IMMEDIATE')
}

/** Replace the manifest in one rename, after checking it. */
function switchManifest(dir: string, m: Manifest) {
  const problems = validateManifest(m)
  if (problems.length) throw new Error(`manifest would not be valid: ${problems.join('; ')}`)
  writeDurable(join(dir, 'manifest.json'), JSON.stringify(m, null, 1) + '\n')
}

// ---------- recovery and migration ----------

const OLD_COPY = /^(latest|\d{4}-\d{2}-\d{2}(\.provenance)?)\.json$/

/**
 * Before anything reads or writes editions: check the committed manifest (a damaged one is a
 * RecoveryError), move an old-layout manifest to the content-addressed layout, remove the old
 * copies the app no longer reads once their bytes are archived, remove temporary files of an
 * interrupted write, and reconcile SQLite from the manifest. Returns what it did.
 */
export function recoverPublication(dir = paths.editions): string[] {
  const did: string[] = []
  const l = loadManifest(dir)
  let m: Manifest | null = l && 'manifest' in l ? l.manifest : null
  if (l && 'legacy' in l) {
    const old = l.legacy
    const ed = readRef(dir, old.edition)
    const pv = readRef(dir, old.provenance)
    if (!ed || !pv) throw new RecoveryError(`${join(dir, 'manifest.json')} (old layout) names files that are missing or do not match their digests; repair before running the pipeline`)
    const edRef = archive(dir, old.date, ed.toString('utf8'), '.json')
    const pvRef = archive(dir, old.date, pv.toString('utf8'), '.provenance.json')
    m = { schema: MANIFEST_SCHEMA, date: old.date, number: old.number, runId: old.runId, generatedAt: old.generatedAt, edition: edRef, provenance: pvRef, previous: [] }
    const p = publishedProblems(dir, m).damage
    if (p.length) throw new RecoveryError(`migrating the old manifest failed: ${p.join('; ')}`)
    switchManifest(dir, m)
    did.push(`migrated manifest.json to schema ${MANIFEST_SCHEMA} (No. ${m.number}, ${m.edition.file})`)
    // the old run-id-named pair is superseded by the content-addressed copies
    for (const f of [old.edition.file, old.provenance.file]) {
      if (f !== edRef.file && f !== pvRef.file && existsSync(join(dir, f))) {
        unlinkSync(join(dir, f))
        did.push(`removed ${f}`)
      }
    }
  }
  if (existsSync(dir)) {
    const archived = new Set<string>()
    const root = join(dir, 'archive')
    if (existsSync(root)) for (const d of readdirSync(root)) for (const f of readdirSync(join(root, d))) if (/^[0-9a-f]{64}(\.provenance)?\.json$/.test(f)) archived.add(f.slice(0, 64))
    for (const f of readdirSync(dir)) {
      const p = join(dir, f)
      // the app reads only the manifest: its old copies go once their bytes are in the archive
      if (OLD_COPY.test(f)) {
        if (archived.has(sha256(readFileSync(p)))) {
          unlinkSync(p)
          did.push(`removed ${f} (the app reads the manifest; the bytes are archived)`)
        } else did.push(`kept ${f}: its bytes are not in the archive; move it away by hand if it is not needed`)
      }
      if (/\.tmp-\d+-[0-9a-f]+$/.test(f)) {
        unlinkSync(p)
        did.push(`removed ${f} (an interrupted write)`)
      }
    }
    syncDir(dir)
  }
  if (m) {
    reconcileDb(m)
    const c = publishedProblems(dir, m).contract
    if (c.length) did.push(`warning: the published edition No. ${m.number} (${m.date}) ${c.join('; ')}; the next publication replaces it`)
    for (const p of m.previous) {
      const bad = publishedProblems(dir, p)
      if (bad.damage.length) did.push(`warning: earlier edition No. ${p.number} (${p.date}) cannot be served: ${bad.damage.join('; ')}`)
    }
  }
  return did
}

// ---------- the stage ----------

/** A long source title shortened at a word boundary, never rewritten. */
const TAIL_WORDS = /\s+(?:the|a|an|of|to|for|with|in|on|at|by|from|and|or|but|as|via|its|their|our|your|into|about|than|vs\.?|we|are|is|was|were|be|been|that|which|who|this|these|it|you|using|leads?|says?|shows?)$/i
/**
 * A trim title (E9), by code, never rewritten: the original up to 110 characters, without a
 * leading tag ("[AINews]") or a trailing site name. Shortened only when longer: at a clause
 * boundary (":", ";", ",", " - "), else before a closing phrase ("for ...", "in ..."), keeping the
 * longest form that still names its subject; never ending on a function word or inside a name.
 */
export function shortTitle(t: string, max = 110): string {
  // never empty: when shortening leaves nothing (a title that is only a tag), the original stands
  const orig = String(t ?? '').replace(/\s+/g, ' ').trim()
  const short = shorten(orig, max)
  if (short) return short
  if (!orig) return 'Untitled'
  return orig.length <= max ? orig : orig.slice(0, max + 1).replace(/\s+\S*$/, '') || orig.slice(0, max)
}
/** A7: a trim's title names the thing: a post by its first sentence that names it, anything else by its title. */
export function trimTitleFor(r: ItemRow, c: Candidate): string {
  if (!isPost(r)) return shortTitle(c.title)
  const hints = [...new Set((c.title.match(/\b[A-Za-z][A-Za-z.]*\d[\w.]*(?:-[\w.]+)*\b/g) ?? []))]
  return postTitle(r.content_text ?? '', { max: 110, hints, linkTitle: metaOf(r).linkTitle ?? null, fallback: c.title })
}
/** A7: the credit a trim prints, from the item: the repository a release URL names, a guest author on a configured host. */
export function trimCredit(r: ItemRow, src: Source): string {
  return itemCredit(r, src, cleanByline(getText(r.id)?.page_byline), itemSourceName(r, src))
}
/** A post's trim title: its first full sentence (shortened like any title when longer). */
export function postTrimTitle(text: string, fallback: string): string {
  const plain = String(text ?? '').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim()
  const first = plain.match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? plain
  return shortTitle(first || fallback)
}
const clean = (x: string) => {
  let c = x.replace(/[\s,;:.\-–—(]+$/, '')
  for (let k = 0; k < 6; k++) {
    const before = c
    c = c.replace(TAIL_WORDS, '').replace(/[\s,;:.\-–—(]+$/, '')
    // a name cut in two ("leads the Artificial" of "the Artificial Analysis index"): drop its first half
    if (c === before) break
  }
  return c
}
function shorten(t: string, max: number): string {
  let s = t
  s = s.replace(/^(?:\[[^\]]{1,30}\]\s*)+/, '')
  s = s.replace(/\s+[|·]\s+[^|·]{2,40}$/, '')
  s = s.replace(/\s+[-–—]\s+[^\-–—]{2,40}$/, (m) => (/\b(blog|news|newsletter|weblog|substack|medium|changelog)\b|\.(com|ai|dev|io|org)\b/i.test(m) ? '' : m))
  s = s.trim()
  s = s.replace(/\.$/, '')
  if (s.length <= max) return s
  // a trailing parenthetical is an aside
  const bare = s.replace(/\s*\([^)]*\)?$/, '')
  if (bare.length <= max && bare.length >= 24) return bare
  // the longest form that ends at a clause boundary and still says something
  const clauses = [...s.matchAll(/:\s|;\s|,\s|\s[-–—|]\s/g)].map((m) => m.index!).filter((i) => i <= max && i >= 24)
  for (const i of clauses.reverse()) {
    const c = clean(s.slice(0, i))
    if (c.length >= 24 && c.includes(' ')) return c
  }
  // or before a closing phrase: "X ships Y for Z" -> "X ships Y"
  const phrases = [...s.matchAll(/\s(?:for|in|on|with|at|by|from|across|using|via|without|into|after|before|and)\s/gi)].map((m) => m.index!).filter((i) => i <= max && i >= 40)
  for (const i of phrases.reverse()) {
    const c = clean(s.slice(0, i))
    if (c.length >= 40) return c
  }
  // last: a word boundary, with a dangling function word or the first half of a name removed
  let cut = s.slice(0, max + 1).replace(/\s+\S*$/, '')
  const next = s.slice(cut.length).trim().split(' ')[0] ?? ''
  if (/^[A-Z]/.test(next)) cut = cut.replace(/(?:\s+[A-Z][\w.-]*)+$/, '')
  return clean(cut) || s.slice(0, max)
}

/** An edition with what only the run changes (its time and window) left out, to compare content. */
/** A text's stored links, or none: one damaged row never stops the edition. */
function storedLinks(itemId: string): string[] {
  const raw = getText(itemId)?.links
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    console.error(`texts.links of ${itemId} is not JSON; read as no links`)
    return []
  }
}

const SENT = 'sent by you'
const withSent = (note?: string) => (!note ? SENT : new RegExp(SENT, 'i').test(note) ? note : `${note}; ${SENT}`)

/**
 * Where each sent link is in what will be published, found by URL identity in the rendered
 * stories, trims and deeper layer. One disposition per item: every key resolved to an item (a
 * link and its aliases) gets the same place. An item found nowhere is placed where it was counted:
 * the story or trim of the candidate it alone made (`soleOf`), else (it was counted as merged into
 * another report) a trim of its own, so the reader can always find it; `added` counts those, each
 * one an item that leaves "merged" for "cut". Marks every rendered place of a sent link "sent by you".
 */
export function placeSentLinks(e: { stories: Edition['stories']; trims: Trim[]; rest: Edition['rest'] }, links: SentLink[], ctx: Pick<RunCtx, 'sourceById'>, soleOf: Map<string, { where: 'story'; storyId: string } | { where: 'cut'; trimId: string }> = new Map()): { receipts: Receipt[]; added: number } {
  // the URLs each item is known by: its own and every one sent for it
  const keysOf = new Map<string, SentLink[]>()
  for (const l of links) keysOf.set(l.itemId, [...(keysOf.get(l.itemId) ?? []), l])
  const byIdentity = new Map<string, Set<string>>()
  for (const l of links) for (const u of l.urls) {
    const k = urlIdentity(u)
    byIdentity.set(k, (byIdentity.get(k) ?? new Set()).add(l.itemId))
  }
  type Place = Omit<Receipt, 'key' | 'itemId'>
  const place = new Map<string, Place>()
  const found = (url: string) => [...(byIdentity.get(urlIdentity(url)) ?? [])]
  for (const s of e.stories) {
    for (const ref of [s.primary, ...s.alsoIn]) {
      const items = found(ref.url)
      if (!items.length) continue
      ref.note = withSent(ref.note)
      for (const id of items) if (!place.has(id)) place.set(id, { where: 'story', storyId: s.id })
    }
  }
  for (const t of e.trims) {
    const items = found(t.url)
    if (!items.length) continue
    if (!/^Sent by you/.test(t.why)) t.why = `Sent by you; ${t.why}`
    for (const id of items) if (!place.has(id)) place.set(id, { where: 'cut', trimId: t.id })
  }
  for (const sec of e.rest) {
    for (const it of sec.items) {
      const items = found(it.url)
      if (!items.length) continue
      it.note = withSent(it.note)
      for (const id of items) if (!place.has(id)) place.set(id, { where: 'rest', restId: it.id })
    }
  }
  let added = 0
  for (const [itemId, ls] of keysOf) {
    if (place.has(itemId)) continue
    const sole = soleOf.get(itemId)
    if (sole) {
      // the candidate this item alone made is rendered under another URL: that is where it is
      if (sole.where === 'cut') {
        const t = e.trims.find((x) => x.id === sole.trimId)
        if (t && !/^Sent by you/.test(t.why)) t.why = `Sent by you; ${t.why}`
      }
      place.set(itemId, sole)
      continue
    }
    const r = getItem(itemId)
    if (!r) continue
    const src = ctx.sourceById.get(r.source_id) ?? INBOX_SOURCE
    const published = publishedForEdition(r.published, r.date_precision)
    // named by the item's first key (the links come sorted by key): stable across reruns
    const id = `trim-sent-${sha1(ls[0].key).slice(0, 10)}`
    if (!e.trims.some((t) => t.id === id)) {
      e.trims.push({ id, title: isPost(r) ? postTrimTitle(r.content_text ?? '', r.title) : shortTitle(r.title), source: itemSourceName(r, src), kind: itemKind(r, src), url: r.url, ...(published ? { published } : {}), why: 'Sent by you; not among today\'s stories' })
      added++
    }
    place.set(itemId, { where: 'cut', trimId: id })
  }
  const receipts: Receipt[] = []
  for (const l of links) {
    const p = place.get(l.itemId)
    if (p) receipts.push({ key: l.key, itemId: l.itemId, ...p } as Receipt)
  }
  return { receipts: receipts.sort((a, b) => a.key.localeCompare(b.key)), added }
}

const substance = (e: Edition) => JSON.stringify({ ...e, generatedAt: '', window: null })

/** Test hook for the interrupted-publication walk: wait between the archive write and the switch. */
function pauseBeforeSwitch() {
  const f = process.env.STET_PAUSE_BEFORE_SWITCH
  if (!f) return
  writeAtomic(`${f}.ready`, String(process.pid))
  const wait = new Int32Array(new SharedArrayBuffer(4))
  while (!existsSync(`${f}.go`)) Atomics.wait(wait, 0, 0, 100)
}

export function publishStage(ctx: RunCtx) {
  // hold the run lock through publication; the CLI already holds it for the whole run
  const release = lockHeld() ? () => {} : acquireLock(ctx.runId)
  try {
    return publish(ctx)
  } finally {
    release()
  }
}

function publish(ctx: RunCtx) {
  const dir = paths.editions
  if (!ctx.dry) for (const line of recoverPublication(dir)) console.log(`         ${line}`)
  // every stage is checked against its lineage as it loads: all from one revision of this run
  const noise = loadStage<NoiseOut>(ctx, 'noise')
  const rank = loadStage<RankOut>(ctx, 'rank')
  const ft = loadStage<FullTextOut>(ctx, 'fulltext')
  const edit = loadStage<EditOut>(ctx, 'edit')
  const judged = loadStage<JudgeOut>(ctx, 'judge')
  const verified = loadStage<VerifyOut>(ctx, 'verify')
  const lineage = { ...ctx.reads }

  // the picks, the judged stories and the verified stories are the same set
  const pickIds = edit.picks.map((p) => p.id)
  const ids = (xs: { storyId: string }[]) => xs.map((x) => x.storyId).sort().join(',')
  if (ids(judged.stories) !== [...pickIds].sort().join(',') || ids(verified.stories.filter((v) => !v.refill)) !== [...pickIds].sort().join(',')) {
    throw new Error('the judged and verified stories are not the picks of this edit; rerun from "write"')
  }

  // a story is published only when it passed the code judge and the verifier
  const passed = new Map(verified.stories.filter((s) => s.pass && s.story).map((s) => [s.storyId, s.story!]))
  // a cut pick's place goes to the refill that passed for it
  const refillFor = new Map(verified.stories.filter((v) => v.refill && v.pass).map((v) => [v.refill!.replaces, v.storyId]))
  // the reading order the verify stage decided on what survived (E3); an older run's output has
  // none, and keeps the editor's order with each refill in its pick's place
  const stories = (verified.order ?? pickIds.map((id) => (passed.has(id) ? id : refillFor.get(id) ?? '')))
    .map((id) => passed.get(id))
    .filter((s): s is NonNullable<typeof s> => !!s)
  const storyNo = new Map(stories.map((s, i) => [s.id, i + 1]))

  // every candidate that is not a story is a trim, in rank order: the editor's, then the rest
  const all: Candidate[] = [...ft.candidates, ...(rank.rest ?? [])]
  const inFulltext = new Map(ft.candidates.map((c) => [c.storyId, c]))
  const written = new Map(verified.stories.map((v) => [v.storyId, v]))
  const trims: Trim[] = []
  const trimReason: Record<string, { code: CutReason; duplicateOf?: string }> = {}
  // a candidate folded into a published story whose sources list it: no trim of its own; its
  // items are that story's (A2, E1), counted as merged
  const storyById = new Map(stories.map((st) => [st.id, st]))
  const folded = new Map<string, string>()
  // F4: an origin the verify stage attached to a refill or a swap is that story's duplicate
  const late: Record<string, string> = verified.origins ?? {}
  for (const c of all) {
    if (storyNo.has(c.storyId)) continue
    const wv = written.get(c.storyId)
    const code0 = wv ? wv.cutCode : late[c.storyId] ? 'duplicate' : edit.cuts[c.storyId]
    const into = code0 === 'duplicate' ? (wv?.duplicateOf ?? late[c.storyId] ?? edit.duplicateOf?.[c.storyId]) : undefined
    const host = into ? storyById.get(into) : undefined
    const pr = getItem(c.primary)
    if (into && host && pr && [host.primary, ...host.alsoIn].some((x) => x.url === pr.url || x.url === inFulltext.get(c.storyId)?.binding?.url)) folded.set(c.storyId, into)
  }
  for (const c of all) {
    if (storyNo.has(c.storyId) || folded.has(c.storyId)) continue
    const wv = written.get(c.storyId)
    let code: CutReason = wv ? ((wv.cutCode as CutReason) ?? 'draft-invalid') : late[c.storyId] ? 'duplicate' : (edit.cuts[c.storyId] ?? NEUTRAL_CUT)
    // S1: a change the reader must act on, or in cost or access, that was never written is not "below the cut"
    if (!wv && code === NEUTRAL_CUT && (verified.outranked ?? []).includes(c.storyId)) code = 'outranked-consequence'
    let why: string = CUT_REASONS[code]
    // a duplicate or a reaction names the story it belongs to, and links there; one whose story
    // was not published is neutral
    const dup = code === 'duplicate' || code === 'reaction' ? (wv?.duplicateOf ?? late[c.storyId] ?? edit.duplicateOf?.[c.storyId]) : undefined
    if (code === 'duplicate' || code === 'reaction') {
      if (dup && storyNo.has(dup)) why = code === 'duplicate' ? `covered by story ${storyNo.get(dup)} above` : `a reaction to story ${storyNo.get(dup)} above`
      else {
        code = NEUTRAL_CUT
        why = CUT_REASONS[code]
      }
    }
    const r = getItem(c.primary)
    if (!r) throw new Error(`the primary item of ${c.storyId} is gone from the database; rerun from fetch`)
    const src = ctx.sourceById.get(r.source_id)!
    const published = publishedForEdition(r.published, r.date_precision)
    const binding = inFulltext.get(c.storyId)?.binding
    trimReason[c.storyId] = { code, ...(code === 'duplicate' || code === 'reaction' ? { duplicateOf: dup } : {}) }
    trims.push({ id: `trim-${c.storyId}`, title: trimTitleFor(r, c), source: trimCredit(r, src), kind: itemKind(r, src), url: binding?.url ?? r.url, ...(published ? { published } : {}), why })
  }

  // every item seen is accounted for: a story, a cut, routine noise, or merged into one of them
  const windowIds = new Set(noise.window.filter((w) => !w.noise).map((w) => w.id))
  const claimed = new Set<string>()
  let merged = 0
  // an item that alone makes its candidate counts as that story or trim; any other is merged
  const soleOf = new Map<string, { where: 'story'; storyId: string } | { where: 'cut'; trimId: string }>()
  const storyIds = new Set(stories.map((s) => s.id))
  const trimIds = new Set(trims.map((t) => t.id))
  for (const c of all) {
    const mine = [...c.members, ...c.attached].filter((id) => windowIds.has(id) && !claimed.has(id))
    for (const id of mine) claimed.add(id)
    // a candidate folded into a story (no trim, no story of its own): every item is merged
    merged += folded.has(c.storyId) ? mine.length : Math.max(0, mine.length - 1)
    // (only a candidate that is rendered: a story, or a trim of its own; one folded into a story
    // without a trim counts every item as merged)
    if (mine.length === 1 && storyIds.has(c.storyId)) soleOf.set(mine[0], { where: 'story', storyId: c.storyId })
    else if (mine.length === 1 && trimIds.has(`trim-${c.storyId}`)) soleOf.set(mine[0], { where: 'cut', trimId: `trim-${c.storyId}` })
  }
  const unaccounted = [...windowIds].filter((id) => !claimed.has(id))
  if (unaccounted.length) throw new Error(`${unaccounted.length} items of the window are in no story or cut (${unaccounted.slice(0, 3).join(', ')}); rerun from merge`)
  const noiseSum = noise.noise.reduce((n, x) => n + x.count, 0)
  if (noiseSum !== noise.routine) throw new Error(`noise lines add up to ${noiseSum} but routine is ${noise.routine}`)
  // the deeper layer: every post, video, product and repository of the window, by code
  const published = new Set(stories.map((s) => s.id))
  const storyOf = new Map<string, string>()
  for (const c of all) if (published.has(c.storyId)) for (const id of [...c.members, ...c.attached]) if (!storyOf.has(id)) storyOf.set(id, c.storyId)
  const windowRows = noise.window.map((w) => getItem(w.id)).filter((r): r is NonNullable<typeof r> => !!r)
  // links inside the extracted texts count as references too (the merger reads them the same way)
  const textLinks = new Map(windowRows.map((r) => [r.id, storedLinks(r.id)]))
  const rest = buildRest(windowRows, ctx.sourceById, storyOf, textLinks)
  // every link the reader sent, placed in what is rendered: a story's sources, a trim, a row of the
  // deeper layer, or a trim of its own; "sent by you" is said wherever it appears
  // only links whose item this run counted (its window snapshot): any other keeps waiting
  const placed = placeSentLinks({ stories, trims, rest }, linksToPlace(ctx.date, windowIds), ctx, soleOf)
  merged -= placed.added
  const counts = { sourcesRead: noise.sourcesRead, itemsSeen: noise.itemsSeen, routine: noise.routine, kept: stories.length, cut: trims.length + noise.routine, merged }
  if (counts.itemsSeen !== counts.kept + counts.cut + counts.merged) {
    throw new Error(`counts do not reconcile: ${counts.itemsSeen} seen, ${counts.kept} kept + ${counts.cut} cut + ${counts.merged} merged; rerun from noise`)
  }
  const inbox = placed.receipts
  const edition: Edition = {
    schemaVersion: SCHEMA_VERSION,
    number: 0,
    date: ctx.date,
    timezone: ctx.cfg.timezone,
    generatedAt: ctx.now.toISOString(),
    window: { from: ctx.window.from.toISOString(), to: ctx.window.to.toISOString() },
    counts,
    stories,
    trims,
    noise: noise.noise,
    rest,
  }
  if (!stories.length) throw new Error('no story passed the judge and the verifier; nothing published')

  // the number: committed files first, then the database; a dry run reserves nothing
  const cur = ctx.dry ? null : readManifest(dir)
  const files = committedNumbers(dir, ctx.dry ? null : cur)
  if (files.damaged.length) throw new Error(`damaged archive file${files.damaged.length > 1 ? 's' : ''} in data/editions: ${files.damaged.join(', ')}; repair or move ${files.damaged.length > 1 ? 'them' : 'it'} before publishing`)
  if (ctx.dry) edition.number = files.byDate.get(ctx.date) ?? files.max + 1
  else {
    if (cur && (cur.date > ctx.date || (cur.date === ctx.date && cur.generatedAt > edition.generatedAt))) {
      throw new Error(`a newer edition is already published (${cur.date}, run ${cur.runId}); not replacing it with this older run`)
    }
    edition.number = reserveNumber(ctx.date, ctx.runId, files)
  }
  const problems = validateEdition(edition)
  if (problems.length) throw new Error(`edition is not valid:\n  ${problems.join('\n  ')}`)

  // a run that says exactly what the published edition says leaves the manifest alone
  if (cur && cur.date === ctx.date) {
    const live = JSON.parse(readRef(dir, cur.edition)!.toString('utf8')) as Edition
    if (substance(live) === substance(edition)) {
      // the receipts are the live edition's own: replayed from its provenance, never made up here
      const replay = replayReceipts(dir, cur)
      if (replay.error) throw new Error(`the live edition's receipts cannot be read (${replay.error})`)
      return { out: { number: edition.number, unchanged: true, manifest: cur }, line: `No. ${edition.number} for ${ctx.date} is unchanged (${stories.length} stories, ${trims.length} trims, ${noise.routine} routine); manifest.json left as it is` }
    }
  }

  const models = [...new Set([...judged.stories.flatMap((s) => s.attempts.map((a) => a.model)), edit.model, ...verified.stories.flatMap((s) => [s.rewrite?.model, ...s.rounds.map((r) => r.model)])].filter(Boolean))]
  const provenance = {
    note: 'Written by pipeline/src/stages/publish.ts. Per story: the texts the writer read (data/texts/<sha256>.txt, by digest), the exact input each model saw (data/evidence/<sha256>.json, by digest: system prompt and message, the labelled texts with their headers and truncation), every sentence with its claim and the text it cites, what the code judge flagged, and every verdict of the entailment verifier. Counts come from this run\'s snapshot of the window.',
    runId: ctx.runId,
    date: ctx.date,
    number: edition.number,
    generatedAt: ctx.now.toISOString(),
    lineage, // the stage outputs this edition was built from, by digest (data/runs/<date>/<run id>/<stage>.json)
    writer: ctx.writer.name,
    verifier: { name: ctx.verifier.name, model: ctx.cfg.verifierModel },
    models,
    promptVersion: PROMPT_VERSION,
    editor: { model: edit.model, cached: edit.cached, fallback: edit.fallback ?? null, picks: edit.picks, filledFromRank: edit.filled, evidence: edit.evidence ?? null, closestCut: edit.closestCut ?? null, codesMadeNeutral: edit.unchecked ?? {} },
    counts: { ...edition.counts, distinctUrls: noise.distinctUrls, sourcesRead: 'sources fetched ok in this run (its fetch stage)', itemsSeen: 'items in the window, noise included, from the run\'s snapshot', routine: 'release noise in the window (noise rule)', merged: 'items folded into a story or cut as another report of it (cluster size minus one)' },
    stories: verified.stories.map((v) => {
      const j = judged.stories.find((s) => s.storyId === v.storyId) ?? { ...v.written!, result: null as any, error: undefined }
      const c = ft.candidates.find((x) => x.storyId === v.storyId)
      return {
        id: v.storyId,
        published: v.pass,
        verdict: v.pass ? 'pass' : v.reason,
        cutFailures: v.pass ? null : (v.failures ?? null),
        refill: v.refill ?? null,
        binding: c?.binding ?? null,
        attempts: j.attempts,
        error: j.error ?? null,
        subjects: j.subjects,
        texts: j.texts.map((t) => ({ ...t, file: `texts/${t.file}` })),
        sentences: v.result?.sentences ?? [],
        quote: v.result?.quote ?? null,
        quoteDropped: v.quoteDropped ?? v.result?.quoteDropped ?? null,
        codeFailures: v.result?.failures ?? j.result?.failures ?? ['no draft'],
        verifier: v.rounds.map((r) => ({ model: r.model, cached: r.cached, error: r.error ?? null, pass: r.pass, evidence: r.evidence ?? null, whyExplainsHeadline: r.whyExplainsHeadline, headlineReadsCleanly: r.headlineReadsCleanly ?? null, headlineConsistent: r.headlineConsistent ?? null, whyAddsToHeadline: r.whyAddsToHeadline ?? null, quote: r.quote, verdicts: r.verdicts })),
        rewriteAfterVerifier: v.rewrite,
        headlineAndWhyRewrites: v.editorial ?? [],
        // the editorial decisions and their evidence: the brief tried, the sentences cut, the form
        // published, the fold, and every editorial verdict of each round
        form: v.form ?? (v.pass ? 'full' : null),
        brief: v.brief ?? null,
        pruned: v.pruned ?? null,
        cutCode: v.pass ? null : (v.cutCode ?? null),
        duplicateOf: v.duplicateOf ?? null,
        editorialVerdicts: v.rounds.map((r) => ({ whyIsConsequence: r.whyIsConsequence ?? null, deltaStandsAlone: r.deltaStandsAlone ?? null })),
        delta: v.story ? deltaText(v.story.delta) : null,
      }
    }),
    refills: (verified.refills ?? []).map((r) => ({ ...r, why: 'a pick was cut; the next-ranked eligible candidate the editor did not pick was written in its place' })),
    folds: verified.folds ?? [],
    origins: { ...(edit.origins ?? {}), ...(verified.origins ?? {}) },
    swaps: verified.swaps ?? [],
    tiers: verified.tiers ?? {},
    secondLook: verified.secondLook ?? null,
    order: verified.order ?? null,
    foldedIntoStories: Object.fromEntries(folded),
    // a sent link's own trim has no candidate behind it: its reason is that it was sent
    trims: trims.map((t) => {
      const r = trimReason[t.id.replace(/^trim-/, '')]
      return { id: t.id, reason: r?.code ?? 'sent-by-you', duplicateOf: r?.duplicateOf ?? null, why: t.why }
    }),
    // the outcomes of the reader's links, committed with the edition and replayed after a crash
    inbox,
  }
  const edBody = JSON.stringify(edition, null, 2) + '\n'
  const pvBody = JSON.stringify(provenance, null, 1) + '\n'

  if (ctx.dry) {
    writeAtomic(join(ctx.dir, 'edition.json'), edBody)
    writeAtomic(join(ctx.dir, 'provenance.json'), pvBody)
    return { out: { number: edition.number, file: join(ctx.dir, 'edition.json'), stories: stories.length, trims: trims.length }, line: `dry: No. ${edition.number} for ${ctx.date}: ${stories.length} stories, ${trims.length} trims, ${noise.routine} routine, ${merged} merged; wrote ${relative(DATA_DIR, join(ctx.dir, 'edition.json'))} (nothing published)` }
  }

  // 3. content-addressed archive files, never rewritten
  const edRef = archive(dir, ctx.date, edBody, '.json')
  const pvRef = archive(dir, ctx.date, pvBody, '.provenance.json')
  pauseBeforeSwitch()
  // 4. the switch
  const entry: Published = { date: ctx.date, number: edition.number, runId: ctx.runId, generatedAt: edition.generatedAt, edition: edRef, provenance: pvRef }
  const older = cur ? (cur.date === ctx.date ? cur.previous : [cur, ...cur.previous]) : []
  const seenDates = new Set<string>([ctx.date])
  const previous: Published[] = []
  for (const p of [...older].sort((a, b) => b.date.localeCompare(a.date))) {
    if (seenDates.has(p.date)) continue
    seenDates.add(p.date)
    const { date, number, runId, generatedAt, edition: e, provenance: v } = p
    previous.push({ date, number, runId, generatedAt, edition: e, provenance: v })
    if (previous.length >= MAX_PREVIOUS) break
  }
  const manifest: Manifest = { schema: MANIFEST_SCHEMA, ...entry, previous }
  verifyArchived(dir, [edRef, pvRef])
  switchManifest(dir, manifest)
  // 5. read back what is committed, then make SQLite agree with it
  const back = readManifest(dir)
  if (!back || back.edition.sha256 !== edRef.sha256) throw new Error('the manifest on disk is not the one just written')
  reconcileDb(back)
  // a link the reader sent is read once it reached a published edition: recorded where it is
  applyReceipts(ctx.date, edRef.sha256, inbox, new Date(), true)
  return {
    out: { number: edition.number, file: edRef.file, stories: stories.length, trims: trims.length, manifest },
    line: `No. ${edition.number} for ${ctx.date}: ${stories.length} stories, ${trims.length} trims, ${noise.routine} routine, ${merged} merged (${counts.itemsSeen} seen); wrote editions/${edRef.file} and its provenance, switched manifest.json`,
  }
}
