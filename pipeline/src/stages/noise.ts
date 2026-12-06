// Stage 3, noise. Release noise is counted, never listed: drafts, prereleases,
// alpha/beta/rc/nightly/preview/canary tags, per-package releases of a monorepo and
// build-number tags. Rule from spikes/feeds/REPORT.md ("GitHub releases").
import type { Item, Source } from '../types.ts'

// Tags that are not stable releases even when the repo does not set the prerelease flag.
export const PRE_TAG = /(alpha|beta|\brc\d*|-rc|nightly|preview|canary|snapshot|-pre\b|-dev|\.dev\d)/i

export type NoiseReason = 'draft' | 'prerelease-flag' | 'prerelease-tag' | 'non-main-package' | 'rolled-up-build'

// Returns why a release is noise, or null to keep it.
export function noiseRule(it: { draft?: boolean; prerelease?: boolean; title: string; tag: string; pkg?: string }, source: Source): NoiseReason | null {
  if (it.draft) return 'draft'
  if (it.prerelease) return 'prerelease-flag'
  if (PRE_TAG.test(it.tag)) return 'prerelease-tag'
  if (source.mainPackage && it.pkg !== source.mainPackage) return 'non-main-package'
  if (source.rollup && /^b\d+$/.test(it.tag)) return 'rolled-up-build' // count per day, do not list
  return null
}

// Any item, any source: GitHub releases carry the rule's verdict from the parser; versioned
// changelog entries and version titles in feeds are checked against the same tag rule.
export function classifyNoise(item: Item, source: Source): NoiseReason | null {
  if (item.noise) return item.noise as NoiseReason
  if (item.version && PRE_TAG.test(item.version)) return 'prerelease-tag'
  return null
}

const REASON_WORDS: Record<NoiseReason, string> = {
  draft: 'drafts',
  'prerelease-flag': 'prereleases',
  'prerelease-tag': 'alpha, beta and nightly builds',
  'non-main-package': 'per-package releases',
  'rolled-up-build': 'build releases',
}

/** The label the edition shows for a group of noise items from one source. */
export function noiseLabel(source: Source, reasons: NoiseReason[]): string {
  if (source.noiseLabel) return source.noiseLabel
  const what = [...new Set(reasons.map((r) => REASON_WORDS[r]))].join(' and ')
  return `${source.repo ?? source.productName ?? source.name} ${what}`
}

// ---------- the stage: count noise in the window, from the database ----------
import { openDb } from '../db.ts'
import { windowItems } from '../items.ts'
import type { RunCtx } from '../run.ts'

export interface NoiseOut {
  windowItems: number // every item any source carried in the window, noise included
  itemsSeen: number // distinct URLs among them
  routine: number // noise items in the window
  noise: { label: string; count: number; atLeast?: boolean }[]
  sourcesRead: number
}

export function noiseStage(ctx: RunCtx) {
  const db = openDb()
  // this run's own fetch log: counts and floors describe the fetch this edition was made from
  const log = db.prepare('SELECT source_id, ok, capped FROM fetch_log WHERE run_id = ?').all(ctx.runId) as any[]
  if (!log.length) throw new Error(`run ${ctx.runId} has no fetch log; run the fetch stage in this run first`)
  const capped = new Map(log.map((r) => [r.source_id as string, !!r.capped]))
  const items = windowItems(ctx)
  const groups = new Map<string, { reasons: NoiseReason[]; count: number }>()
  for (const it of items) {
    if (!it.noise) continue
    const g = groups.get(it.source_id) ?? { reasons: [], count: 0 }
    g.count++
    g.reasons.push(it.noise as NoiseReason)
    groups.set(it.source_id, g)
  }
  // A source that returned a full page (GitHub: 30) with every item in the window was cut by the
  // page size: its count is a floor.
  const inWindowBySource = new Map<string, number>()
  for (const it of items) inWindowBySource.set(it.source_id, (inWindowBySource.get(it.source_id) ?? 0) + 1)
  const total = (sid: string) => (db.prepare('SELECT items FROM fetch_log WHERE run_id = ? AND source_id = ?').get(ctx.runId, sid) as any)?.items ?? 0
  // one line per label: two sources may share a label, their counts add up
  const byLabel = new Map<string, { count: number; atLeast: boolean }>()
  for (const [sid, g] of groups) {
    const src = ctx.sourceById.get(sid)!
    const atLeast = !!capped.get(sid) && inWindowBySource.get(sid)! >= total(sid)
    const label = noiseLabel(src, g.reasons)
    const cur = byLabel.get(label) ?? { count: 0, atLeast: false }
    byLabel.set(label, { count: cur.count + g.count, atLeast: cur.atLeast || atLeast })
  }
  const noise = [...byLabel].map(([label, v]) => ({ label, count: v.count, ...(v.atLeast ? { atLeast: true } : {}) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  const routine = items.filter((i) => i.noise).length
  const sum = noise.reduce((n, x) => n + x.count, 0)
  if (sum !== routine) throw new Error(`noise lines add up to ${sum}, routine is ${routine}`)
  const out: NoiseOut = {
    windowItems: items.length,
    // the stored canonical URL keeps an entry's #fragment and its identity query, so two entries
    // of one changelog page or ?id=1 and ?id=2 are two items
    itemsSeen: new Set(items.map((i) => i.canonical_url)).size,
    routine,
    noise,
    sourcesRead: log.filter((r) => r.ok).length,
  }
  return { out, line: `${out.windowItems} items in the window (${out.itemsSeen} distinct URLs), ${out.routine} routine releases in ${noise.length} groups; ${out.sourcesRead} sources read in this run` }
}
