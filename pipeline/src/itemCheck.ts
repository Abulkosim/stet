// What an item must be before any of its values is used: by fetchSource (the source summary is
// derived from valid items only) and by the fetch stage (only valid items reach SQLite).
import { isHttpUrl, isReleaseId } from './util.ts'
import type { Item } from './types.ts'

const PRECISIONS = new Set(['time', 'day', 'month', 'lastmod'])

/** Why an item cannot be stored, or null. Checked before any value is bound. */
export function itemProblem(it: Item): string | null {
  if (!it || typeof it !== 'object') return 'not an object'
  if (typeof it.id !== 'string' || !it.id) return 'no id'
  if (typeof it.sourceId !== 'string' || !it.sourceId) return 'no source'
  if (typeof it.title !== 'string') return 'no title'
  if (!isHttpUrl(it.url)) return 'no http(s) url'
  if (typeof it.canonicalUrl !== 'string' || !it.canonicalUrl) return 'no canonical url'
  if (it.published != null && (typeof it.published !== 'string' || Number.isNaN(Date.parse(it.published)))) return 'bad published date'
  if (it.datePrecision != null && !PRECISIONS.has(it.datePrecision)) return 'bad date precision'
  for (const k of ['summaryText', 'contentText', 'product', 'version', 'noise', 'contentHash'] as const) if (it[k] != null && typeof it[k] !== 'string') return `bad ${k}`
  if (it.version != null && !isReleaseId(it.version)) return 'bad version'
  if (it.links != null && (!Array.isArray(it.links) || !it.links.every((l) => typeof l === 'string'))) return 'bad links'
  if (it.inlineIsPrimary != null && typeof it.inlineIsPrimary !== 'boolean') return 'bad inlineIsPrimary'
  if (it.prerelease != null && typeof it.prerelease !== 'boolean') return 'bad prerelease'
  if (it.meta != null && (typeof it.meta !== 'object' || Array.isArray(it.meta))) return 'bad meta'
  return null
}
