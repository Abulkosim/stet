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
  const items = windowItems(ctx)
  const groups = new Map<string, { reasons: NoiseReason[]; count: number }>()
  for (const it of items) {
    if (!it.noise) continue
    const g = groups.get(it.source_id) ?? { reasons: [], count: 0 }
    g.count++
    g.reasons.push(it.noise as NoiseReason)
    groups.set(it.source_id, g)
  }
  // A source that returned a full page with every item in the window was cut by the page size:
  // its count is a floor.
  const lastFetch = new Map((db.prepare('SELECT source_id, capped FROM fetch_log WHERE run_id = (SELECT MAX(run_id) FROM fetch_log)').all() as any[]).map((r) => [r.source_id, !!r.capped]))
  const inWindowBySource = new Map<string, number>()
  for (const it of items) inWindowBySource.set(it.source_id, (inWindowBySource.get(it.source_id) ?? 0) + 1)
  const noise = [...groups]
    .map(([sid, g]) => {
      const src = ctx.sourceById.get(sid)!
      const total = (db.prepare('SELECT COUNT(*) AS n FROM items WHERE source_id = ? AND last_seen = (SELECT MAX(last_seen) FROM items WHERE source_id = ?)').get(sid, sid) as any).n
      const atLeast = lastFetch.get(sid) && inWindowBySource.get(sid)! >= total
      return { label: noiseLabel(src, g.reasons), count: g.count, ...(atLeast ? { atLeast: true } : {}) }
    })
    .sort((a, b) => b.count - a.count)
  const urlKey = (u: string) => decodeURIComponent(u).split('?')[0].replace(/\/$/, '')
  const sourcesRead = (db.prepare('SELECT COUNT(*) AS n FROM fetch_log WHERE run_id = (SELECT MAX(run_id) FROM fetch_log) AND ok = 1').get() as any).n
  const out: NoiseOut = {
    windowItems: items.length,
    itemsSeen: new Set(items.map((i) => urlKey(i.url))).size,
    routine: items.filter((i) => i.noise).length,
    noise,
    sourcesRead,
  }
  return { out, line: `${out.windowItems} items in the window (${out.itemsSeen} distinct URLs), ${out.routine} routine releases in ${noise.length} groups` }
}
