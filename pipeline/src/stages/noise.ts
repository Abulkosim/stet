// Stage 3, noise. Release noise is counted, never listed: drafts, prereleases,
// alpha/beta/rc/nightly/preview/canary tags, per-package releases of a monorepo and
// build-number tags. Rule from spikes/feeds/REPORT.md ("GitHub releases").
import type { Item, Source } from '../types.ts'

// Tags that are not stable releases even when the repo does not set the prerelease flag.
export const PRE_TAG = /(alpha|beta|\brc\d*|-rc|nightly|preview|canary|snapshot|-pre\b|-dev|\.dev\d)/i

/**
 * A prerelease by structure (SemVer): a dotted version followed by "-" and an identifier, as in
 * 1.2.3-rc.1 or 0.9.0-experimental.1. Build metadata ("+build.5") is not a prerelease, and a
 * date such as 2026-12-04 is not a dotted version.
 */
export function isPrereleaseVersion(v: string | null | undefined): boolean {
  return typeof v === 'string' && /^v?\d+\.\d+(?:\.\d+)*-[0-9A-Za-z]/.test(v)
}

export type NoiseReason = 'draft' | 'prerelease-flag' | 'prerelease-tag' | 'non-main-package' | 'rolled-up-build'

// Returns why a release is noise, or null to keep it.
export function noiseRule(it: { draft?: boolean; prerelease?: boolean; title: string; tag: string; version?: string; pkg?: string }, source: Source): NoiseReason | null {
  if (it.draft) return 'draft'
  if (it.prerelease) return 'prerelease-flag'
  if (PRE_TAG.test(it.tag) || isPrereleaseVersion(it.version)) return 'prerelease-tag'
  if (source.mainPackage && it.pkg !== source.mainPackage) return 'non-main-package'
  if (source.rollup && /^b\d+$/.test(it.tag)) return 'rolled-up-build' // count per day, do not list
  return null
}

// Any item, any source: GitHub releases carry the rule's verdict from the parser; versioned
// changelog entries and version titles in feeds are checked against the same tag rule.
export function classifyNoise(item: Item, source: Source): NoiseReason | null {
  if (item.noise) return item.noise as NoiseReason
  if (item.version && (PRE_TAG.test(item.version) || isPrereleaseVersion(item.version))) return 'prerelease-tag'
  return null
}

const REASON_WORDS: Record<NoiseReason, string> = {
  draft: 'drafts',
  'prerelease-flag': 'prereleases',
  'prerelease-tag': 'alpha, beta and nightly builds',
  'non-main-package': 'per-package releases',
  'rolled-up-build': 'build releases',
}

// What a configured label may name: its words must describe the item's actual noise reason.
const LABEL_COVERS: [RegExp, NoiseReason[]][] = [
  [/\b(alpha|alphas|beta|betas|rc|release candidates?|nightl(y|ies)|previews?|prereleases?|canary|canaries)\b/i, ['prerelease-flag', 'prerelease-tag']],
  [/\bpackages?\b/i, ['non-main-package']],
  [/\bbuilds?\b/i, ['rolled-up-build']],
  [/\bdrafts?\b/i, ['draft']],
]

/** The label for one noise item: the configured one when its words describe the item's reason, else the rule's words. */
export function noiseLabelFor(source: Source, reason: NoiseReason): string {
  if (source.noiseLabel && LABEL_COVERS.some(([re, rs]) => re.test(source.noiseLabel!) && rs.includes(reason))) return source.noiseLabel
  return `${source.repo ?? source.productName ?? source.name} ${REASON_WORDS[reason]}`
}

/** The label the edition shows for a group of noise items from one source (all of one reason class). */
export function noiseLabel(source: Source, reasons: NoiseReason[]): string {
  const labels = [...new Set(reasons.map((r) => noiseLabelFor(source, r)))]
  if (labels.length === 1) return labels[0]
  const what = [...new Set(reasons.map((r) => REASON_WORDS[r]))].join(' and ')
  return `${source.repo ?? source.productName ?? source.name} ${what}`
}

// ---------- the stage: count noise in the window, from the run's snapshot ----------
// The fetch stage snapshotted the window (ids, sources, canonical URLs, noise classes) and its
// per-source results; this stage counts from that snapshot only, so a later fetch cannot change
// an earlier run's numbers.
import { loadStage, type RunCtx } from '../run.ts'
import type { FetchOut, WindowSnap } from './fetch.ts'

export interface NoiseOut {
  windowItems: number // every item any source carried in the window, noise included
  itemsSeen: number // the same: every item seen is a story, a cut, routine noise or merged into one of them
  distinctUrls: number // distinct canonical URLs among them (provenance only)
  routine: number // noise items in the window
  noise: { label: string; count: number; atLeast?: boolean }[]
  sourcesRead: number
  window: WindowSnap[] // the snapshot the counts were made from, carried for merge and publish
}

export function noiseStage(ctx: RunCtx) {
  const fetched = loadStage<FetchOut>(ctx, 'fetch')
  if (!Array.isArray(fetched.window)) throw new Error(`run ${ctx.runId} has no window snapshot; rerun the fetch stage`)
  // a draft release (an authenticated GitHub answer can hold one) is never public: not counted,
  // not labelled, not in the window at all
  const items = fetched.window.filter((it) => ctx.sourceById.has(it.source_id) && it.noise !== 'draft')
  const bySource = new Map(fetched.sources.map((s) => [s.id, s]))
  // grouped by source and label: a configured label covers only the items whose reason it names
  const groups = new Map<string, { sid: string; label: string; count: number }>()
  for (const it of items) {
    if (!it.noise) continue
    const label = noiseLabelFor(ctx.sourceById.get(it.source_id)!, it.noise as NoiseReason)
    const key = `${it.source_id}\u0000${label}`
    const g = groups.get(key) ?? { sid: it.source_id, label, count: 0 }
    g.count++
    groups.set(key, g)
  }
  // A source that returned a full page (GitHub: 30) with every item in the window was cut by the
  // page size: its count is a floor.
  const inWindowBySource = new Map<string, number>()
  for (const it of items) inWindowBySource.set(it.source_id, (inWindowBySource.get(it.source_id) ?? 0) + 1)
  // one line per label: two sources may share a label, their counts add up
  const byLabel = new Map<string, { count: number; atLeast: boolean }>()
  for (const { sid, label, ...g } of groups.values()) {
    const log = bySource.get(sid)
    const atLeast = !!log?.capped && inWindowBySource.get(sid)! >= (log?.items ?? 0)
    const cur = byLabel.get(label) ?? { count: 0, atLeast: false }
    byLabel.set(label, { count: cur.count + g.count, atLeast: cur.atLeast || atLeast })
  }
  const noise = [...byLabel].map(([label, v]) => ({ label, count: v.count, ...(v.atLeast ? { atLeast: true } : {}) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  const routine = items.filter((i) => i.noise).length
  const sum = noise.reduce((n, x) => n + x.count, 0)
  if (sum !== routine) throw new Error(`noise lines add up to ${sum}, routine is ${routine}`)
  const out: NoiseOut = {
    windowItems: items.length,
    itemsSeen: items.length,
    // the stored canonical URL keeps an entry's #fragment and its identity query, so two entries
    // of one changelog page or ?id=1 and ?id=2 are two items
    distinctUrls: new Set(items.map((i) => i.canonical_url)).size,
    routine,
    noise,
    sourcesRead: fetched.sources.filter((s) => s.ok).length,
    window: items,
  }
  return { out, line: `${out.windowItems} items in the window (${out.distinctUrls} distinct URLs), ${out.routine} routine releases in ${noise.length} groups; ${out.sourcesRead} sources read in this run` }
}
