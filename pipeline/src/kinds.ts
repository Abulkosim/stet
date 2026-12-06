// What an item is when it is not what its source usually carries: a post on X (with its author),
// a video (listed, not transcribed), a link the reader sent. Read from the item's meta.
import { metaOf, type ItemRow } from './items.ts'
import type { Source } from './types.ts'
import type { SourceKind } from '../../shared/edition.ts'

export function itemKind(r: Pick<ItemRow, 'meta'>, src: Source): SourceKind {
  return (metaOf(r).kind as SourceKind | undefined) ?? src.kind
}
export const isPost = (r: Pick<ItemRow, 'meta'>) => ['post', 'thread'].includes(metaOf(r).kind ?? '')
export const isVideo = (r: Pick<ItemRow, 'meta'>) => metaOf(r).kind === 'video'
/** Only the listing was read (a video): it may attach to a story, never be one. */
export const isListingOnly = (r: Pick<ItemRow, 'meta'>) => metaOf(r).evidence === 'listing'
export const sentByYou = (r: Pick<ItemRow, 'meta'>) => !!metaOf(r).sentByYou

/** Who published the item, as the edition names it: the account, the channel, the site, or the source. */
export function itemSourceName(r: Pick<ItemRow, 'meta'>, src: Source): string {
  const m = metaOf(r)
  if (m.by && m.name) return `${m.name} (${m.by})`
  if (m.by) return m.by
  if (m.name) return m.name
  return src.name
}

/** The header line that names the source for a model: a post's author and the place. */
export function sourceLine(r: Pick<ItemRow, 'meta'>, src: Source): string {
  const m = metaOf(r)
  if (m.by) return `${m.name ? `${m.name} (${m.by})` : m.by}, a ${m.kind === 'thread' ? 'thread' : 'post'} on X`
  if (m.kind === 'video') return `${m.name ?? src.name} on YouTube (title and description only; not transcribed)`
  if (m.sentByYou && m.name) return m.name
  return src.name
}

/**
 * The source as a model may see it outside an untrusted field: never free text an outsider chose.
 * A post is named by its handle (letters, digits and _ only); a sent article by its host name; a
 * sent video as YouTube. Display names stay inside untrusted text.
 */
export function promptSourceName(r: Pick<ItemRow, 'meta' | 'url'>, src: Source): string {
  const m = metaOf(r)
  if (m.by && /^@[A-Za-z0-9_]{1,15}$/.test(m.by)) return `${m.by} on X`
  if (m.sentByYou) {
    if (m.kind === 'video') return 'YouTube, sent by you'
    try {
      return `${new URL(r.url).hostname.replace(/^www\./, '')}, sent by you`
    } catch {
      return 'a link you sent'
    }
  }
  return src.name
}
