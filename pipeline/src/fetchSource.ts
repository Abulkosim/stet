import type { Item, Source, SourceResult } from './types.ts'
import { blockedReason, fetchText, githubCredentials, latestReleaseUrl, probeConditional, SOURCE_MAX_BYTES } from './http.ts'
import { parseFeedItems } from './fetchers/feed.ts'
import { parseHtmlList, parseSitemap } from './fetchers/htmlList.ts'
import { parseMarkdown } from './fetchers/markdown.ts'
import { annotateAtomItems, parseGithubApi, cacheableReleases } from './fetchers/github.ts'
import { classifyNoise } from './stages/noise.ts'
import { itemProblem } from './itemCheck.ts'
import { fetchXLinks } from './x.ts'
import { fetchYoutube } from './youtube.ts'
import { routeMedia } from './media.ts'
import { fetchInbox } from './inbox.ts'

// Lifted from spikes/feeds/src/fetchSource.ts. Changes: the noise rule runs on every item,
// and a GitHub repo whose first page has no stable release also asks /releases/latest.

const ACCEPT: Record<string, string> = {
  rss: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5',
  'github-atom': 'application/atom+xml, application/xml;q=0.9, */*;q=0.5',
  sitemap: 'application/xml, text/xml;q=0.9, */*;q=0.5',
  'md-dated': 'text/markdown, text/plain;q=0.9, */*;q=0.5',
  'md-changelog': 'text/markdown, text/plain;q=0.9, */*;q=0.5',
  'github-api': 'application/vnd.github+json',
}

/**
 * One source, contained: whatever its fetcher or parser throws becomes a failed result for that
 * source alone, so one malformed answer never rejects the stage's Promise.all.
 */
export async function fetchContained(source: Source, opts: Parameters<typeof fetchSource>[1] = {}, impl: typeof fetchSource = fetchSource): Promise<SourceResult> {
  const t0 = performance.now()
  try {
    return await impl(source, opts)
  } catch (e: any) {
    const why = String(e?.code ?? e?.name ?? 'error').replace(/[^\w-]/g, '').slice(0, 40)
    return { id: source.id, type: source.type, method: source.method, ok: false, itemCount: 0, newestDate: null, ms: Math.round(performance.now() - t0), items: [], error: `fetcher error: ${why}` }
  }
}

// The seam: one source config in, normalised items out. Never throws.
// X links, YouTube and the inbox need the run's window and time; the other methods do not.
export async function fetchSource(source: Source, opts: { probe?: boolean; window?: { from: Date; to: Date }; now?: Date } = {}): Promise<SourceResult> {
  const now = opts.now ?? new Date()
  const window = opts.window ?? { from: new Date(now.getTime() - 48 * 3600e3), to: now }
  if (source.method === 'x-links') return fetchXLinks(source, { window, now })
  if (source.method === 'youtube') return fetchYoutube(source, { now })
  if (source.method === 'inbox') return fetchInbox(source, { window, now })
  const t0 = performance.now()
  const base: SourceResult = { id: source.id, type: source.type, method: source.method, ok: false, itemCount: 0, newestDate: null, ms: 0, items: [] }
  // GitHub credentials go only with a configured GitHub releases source, never with anything else
  const gh = source.method === 'github-api'
  const auth = gh ? githubCredentials(source.url) : undefined
  // an authenticated releases answer can hold drafts: only their metadata may reach the cache
  const http = await fetchText(source.url, { conditional: true, accept: ACCEPT[source.method], maxBytes: SOURCE_MAX_BYTES, auth, cacheBody: gh ? cacheableReleases : undefined })
  const { body, ...info } = http
  base.http = info
  const blocked = info.status === 304 && !info.notModified ? null : blockedReason(info.status, body, info.error)
  if (info.status !== 304 && (blocked || !(info.status >= 200 && info.status < 300))) {
    return { ...base, error: blocked ?? `HTTP ${info.status}`, ms: Math.round(performance.now() - t0) }
  }
  let items: Item[] = []
  let extra: Record<string, unknown> = {}
  try {
    switch (source.method) {
      case 'rss':
      case 'github-atom': {
        const r = parseFeedItems(body, source, info.finalUrl)
        items = source.method === 'github-atom' ? annotateAtomItems(r.items, source) : r.items
        extra.format = r.format
        break
      }
      case 'html-list':
        items = parseHtmlList(body, source, info.finalUrl)
        break
      case 'sitemap':
        items = parseSitemap(body, source)
        break
      case 'md-dated':
      case 'md-changelog':
        if (/<html[\s>]/i.test(body.slice(0, 2000))) throw new Error('expected markdown, got HTML')
        items = parseMarkdown(body, source)
        break
      case 'github-api': {
        const parsed = parseGithubApi(body, source)
        items = parsed
        if (parsed.invalid) extra.invalid = parsed.invalid
        extra.movedTo = info.finalUrl.includes('/repositories/') ? info.finalUrl : undefined
        if (items.length && !items.some((i) => !i.noise)) {
          const latestUrl = latestReleaseUrl(source.url)
          const r = await fetchText(latestUrl, { conditional: true, accept: ACCEPT['github-api'], auth: githubCredentials(latestUrl), cacheBody: cacheableReleases })
          if (r.status === 200 || r.notModified) {
            const extraItems = parseGithubApi(`[${r.body}]`, source).filter((x) => !items.some((i) => i.id === x.id))
            items.push(...extraItems)
            extra.latestAdded = extraItems.length
          }
        }
        break
      }
    }
  } catch (e: any) {
    return { ...base, error: 'parse: ' + String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 120), ms: Math.round(performance.now() - t0) }
  }
  // every value below is derived from valid items only: a malformed one is dropped and counted
  const parsedCount = items.length
  items = items.filter((it) => !itemProblem(it))
  const invalid = parsedCount - items.length
  if (invalid) extra.invalid = ((extra.invalid as number) ?? 0) + invalid
  for (const it of items) it.noise = classifyNoise(it, source)
  // an entry that is a post on X or a video is read by its own reader, never from the feed's copy
  if (source.method === 'rss' || source.method === 'html-list' || source.method === 'sitemap') items = await routeMedia(items, source, now, { window })
  // newest first; stable for equal dates so file order wins
  items = items.map((it, i) => [it, i] as const).sort((a, b) => (b[0].published ?? '').localeCompare(a[0].published ?? '') || a[1] - b[1]).map(([it]) => it)
  const condProbe = opts.probe ? await probeConditional(source.url, info, ACCEPT[source.method], auth) : 'skipped'
  const dated = items.map((i) => i.published).filter(Boolean) as string[]
  return {
    ...base,
    ok: items.length > 0,
    error: items.length ? undefined : parsedCount ? `no valid items (${invalid} invalid)` : 'parsed 0 items',
    condProbe,
    itemCount: items.length,
    keptCount: items.filter((i) => !i.noise).length,
    newestDate: dated.sort().at(-1) ?? null,
    ms: Math.round(performance.now() - t0),
    extra,
    items,
  }
}
