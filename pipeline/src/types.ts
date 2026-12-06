// Shared types, lifted from spikes/feeds/src/types.ts. The seam:
//   fetchSource(source) -> SourceResult (items[])
//   fetchFullText(item, source) -> FullText
// X links and YouTube come later as new methods behind the same seam.
import type { SourceKind } from '../../shared/edition.ts'

export type Method =
  | 'rss' // RSS or Atom feed (feedsmith auto-detects)
  | 'html-list' // server-rendered listing page, anchors matched by regex
  | 'sitemap' // sitemap.xml filtered by URL pattern (lastmod only)
  | 'md-dated' // markdown page split into dated entries
  | 'md-changelog' // markdown CHANGELOG split into versions
  | 'github-api' // GitHub REST releases (authenticated)
  | 'github-atom' // github.com/<repo>/releases.atom (no auth)
  | 'x-links' // a feed whose issues link posts on X; each post fetched by id (src/x.ts)
  | 'youtube' // a channel's long-form and live feeds, by channel id (src/youtube.ts)
  | 'inbox' // links the reader sent, data/reader/links.jsonl (src/inbox.ts)

export type SourceType = 'feed' | 'page' | 'repo-changelog' | 'github-releases' | 'github-releases-atom' | 'x-links' | 'youtube' | 'inbox'

export interface Source {
  id: string
  name: string
  type: SourceType
  method: Method
  url: string
  // why this URL and not the obvious one (redirects, hidden feeds, etc.)
  note?: string
  // 'aggregator' items link to many stories; they corroborate clusters but never bridge them
  role?: 'primary' | 'aggregator'
  // edition fields
  kind: SourceKind // how the app labels this source (blog, changelog, release, ...)
  org: string // who publishes it, e.g. "Anthropic"; a delta's subject can be the org
  productName?: string // display name of the product it covers, e.g. "Claude Code"
  weight?: number // rank weight, default 1
  noiseLabel?: string // how release noise from this source is labelled in the edition
  enabled?: boolean // default true
  // html-list / sitemap
  linkPattern?: string
  exclude?: string
  // md-dated / md-changelog
  split?: { type: 'heading'; level: number } | { type: 'regex'; pattern: string }
  htmlUrl?: string // human page to link to for md sources
  entryPage?: boolean // feed entries link to fragments of this one page (htmlUrl): the feed entry is the entry's text
  // product + version extraction for merge keys
  product?: string
  titleVersion?: string // regex with one capture group for the version, applied to titles
  // github
  repo?: string
  mainPackage?: string // monorepos tagging pkg@x.y.z: keep only this package
  rollup?: boolean // build-number repos: one daily roll-up instead of per-release items
  // youtube
  channelId?: string // UC..., stored, never a handle (handles move)
  // added by the reader in data/settings.json
  added?: boolean
}

/** What an item is beyond its source: set for posts, videos and links the reader sent. */
export interface ItemMeta {
  kind?: SourceKind // post, thread, video, or the kind of a sent article
  by?: string // "@handle" for a post
  name?: string // the account's or channel's display name
  evidence?: 'full' | 'partial' | 'listing' // what the stored text is
  route?: string // how a post was read: fxtwitter, vxtwitter, embed
  sentByYou?: boolean // the reader sent this link
  note?: string // a few plain words for the deeper layer
  quoted?: { by: string; name?: string; url: string; text?: string; evidence?: 'full' | 'partial' } // a post quoted inside a post: its author's words, kept apart
  pruned?: boolean // the text went (retention); only the facts stay
  host?: string // the page's host name
  byline?: string // the page's author line (display data)
  unread?: boolean // a post that could not be read: listed, never a text
}

export interface Item {
  id: string // stable id (see REPORT.md "Item identity")
  sourceId: string
  title: string
  url: string // always the original
  canonicalUrl: string
  published: string | null // ISO
  datePrecision?: 'time' | 'day' | 'month' | 'lastmod' | null
  summaryText?: string // feed snippet (stripped)
  contentText?: string // inline full content if the source carries it
  inlineIsPrimary?: boolean // true when the inline content IS the primary text (changelog entry, release body)
  links: string[] // outbound links found in the item content
  guid?: string
  product?: string
  version?: string
  prerelease?: boolean
  noise?: string | null // why the noise rule would drop it, null = keep
  contentHash?: string
  meta?: ItemMeta
}

export interface HttpInfo {
  status: number
  ms: number
  finalUrl: string
  bytes: number
  attempts: number
  error?: string
  notModified?: boolean // 304 served from our cache
  sentValidators?: boolean
  etag?: string | null
  lastModified?: string | null
  contentType?: string | null
  rateLimit?: { limit: number; remaining: number; used: number; resource: string } | null
}

export interface SourceResult {
  id: string
  type: SourceType
  method: Method
  ok: boolean
  error?: string
  http?: HttpInfo
  condProbe?: 'not-modified-304' | 'full-200' | 'no-validators' | 'skipped' | 'error'
  itemCount: number
  keptCount?: number // after the noise rule
  newestDate: string | null
  ms: number
  extra?: Record<string, unknown>
  items: Item[]
  /** Run inside the fetch stage's transaction after the items are written, with the ids stored. */
  commit?: (stored: Set<string>) => void
}

export interface FullText {
  itemId: string
  url: string
  ok: boolean
  method: string // 'readability' | 'markdown' | 'source-body' | 'github-api-body' | ...
  evidence?: 'full' | 'partial' | 'listing' // what this text is: the whole primary, part of it, or only the listing's words
  reason?: string // failure reason
  status?: number
  ms: number
  textLen: number
  snippetLen: number
  head?: string
  text?: string // the extracted primary text
  // metadata read from the article page itself (better than listing heuristics)
  pageTitle?: string
  pageDate?: string | null
  pageCanonical?: string
  pageSite?: string // og:site_name or Readability's site name (display data)
  pageByline?: string // the page's author line (display data)
  links?: string[] // outbound links inside the extracted article (merge key input)
  mediaUrl?: string // the URL is (or redirected to) a post on X or a video: read it with the post or listing reader
}
