// One run: fetch every source, full text for the 3 newest items, HN lookups, changelog diff demo.
// Appends the run to results.json. Usage: GH_TOKEN=$(gh auth token) node src/run.ts
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { FullText, Item, Source, SourceResult } from './types.ts'
import { fetchSource } from './fetchSource.ts'
import { fetchFullText } from './fullText.ts'
import { fetchText, saveMeta } from './http.ts'
import { parseMarkdown } from './fetchers/markdown.ts'
import { canonicalUrl } from './util.ts'

const DIR = join(import.meta.dirname, '..')
const sources: Source[] = JSON.parse(readFileSync(join(DIR, 'sources.json'), 'utf8'))
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7) || undefined
const selected = only ? sources.filter((s) => s.id.includes(only)) : sources
const STATE = join(DIR, 'cache', 'state.json')
const state: Record<string, string[]> = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {}
const RESULTS = only ? join(DIR, 'cache', 'test-results.json') : join(DIR, 'results.json')

const ghRate = async () => {
  if (!process.env.GH_TOKEN) return null
  const r = await fetchText('https://api.github.com/rate_limit', { accept: 'application/vnd.github+json' })
  try {
    return JSON.parse(r.body).resources.core
  } catch {
    return null
  }
}

const trimItem = (it: Item) => ({
  id: it.id,
  title: it.title,
  url: it.url,
  canonicalUrl: it.canonicalUrl,
  published: it.published,
  datePrecision: it.datePrecision,
  product: it.product,
  version: it.version,
  prerelease: it.prerelease,
  noise: it.noise,
  snippetLen: it.summaryText?.length ?? 0,
  contentLen: it.contentText?.length ?? 0,
  contentHash: it.contentHash,
  links: it.links.slice(0, 40),
  text: (it.contentText ?? it.summaryText ?? '').slice(0, 400), // for title/entity matching in analysis
})

async function main() {
  const startedAt = new Date().toISOString()
  const t0 = performance.now()
  const rateBefore = await ghRate()
  console.log(`run ${startedAt}: ${selected.length} sources`)

  const results: SourceResult[] = await Promise.all(
    selected.map(async (s) => {
      const r = await fetchSource(s, { probe: true })
      const flag = r.ok ? 'ok ' : 'FAIL'
      console.log(`${flag} ${s.id.padEnd(40)} ${String(r.http?.status).padEnd(4)} items=${String(r.itemCount).padEnd(4)} newest=${r.newestDate?.slice(0, 10) ?? '-'} ${r.ms}ms cond=${r.condProbe}${r.http?.notModified ? ' (304 from cache)' : ''} ${r.error ?? ''}`)
      return r
    }),
  )

  // new since last run
  for (const r of results) {
    const prev = state[r.id]
    const ids = r.items.map((i) => i.id)
    ;(r.extra ??= {}).newSinceLastRun = prev ? ids.filter((x) => !prev.includes(x)) : null
    if (r.ok) state[r.id] = ids
  }

  // full text for the 3 newest kept items per source (atom is a duplicate of the API, skip)
  const ftJobs: Array<Promise<FullText>> = []
  for (const r of results) {
    const s = selected.find((x) => x.id === r.id)!
    if (!r.ok || s.method === 'github-atom') continue
    const kept = r.items.filter((i) => !i.noise)
    for (const it of (kept.length ? kept : r.items).slice(0, 3)) ftJobs.push(fetchFullText(it, s))
  }
  const fullText = await Promise.all(ftJobs)
  for (const f of fullText) if (!f.ok) console.log(`fulltext FAIL ${f.url} ${f.status ?? ''} ${f.reason}`)

  // HN Algolia as corroboration: was this URL discussed?
  const hnTargets = [
    'https://www.anthropic.com/news/claude-3-family', // control: known to be on HN
    ...['openai-news', 'anthropic-news', 'deepmind-blog', 'claude-blog', 'huggingface-blog', 'simonwillison', 'mistral-news', 'cursor-changelog']
      .map((id) => results.find((r) => r.id === id)?.items[0]?.url)
      .filter(Boolean) as string[],
  ]
  const hn = await Promise.all(
    hnTargets.map(async (url) => {
      const q = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(url)}&restrictSearchableAttributes=url&hitsPerPage=10`
      const r = await fetchText(q, { accept: 'application/json' })
      try {
        const hits = JSON.parse(r.body).hits as any[]
        const want = canonicalUrl(url)
        const match = hits.filter((h) => h.url && canonicalUrl(h.url) === want)
        return {
          url,
          status: r.status,
          ms: r.ms,
          hits: hits.length,
          exactMatches: match.length,
          best: match.sort((a, b) => b.points - a.points).slice(0, 1).map((h) => ({ id: h.objectID, points: h.points, comments: h.num_comments, created: h.created_at })),
        }
      } catch (e: any) {
        return { url, status: r.status, ms: r.ms, error: String(e?.message ?? e) }
      }
    }),
  )

  // "What is new since last run" on a real changelog: diff HEAD against the file ~10 commits back.
  let changelogDiff: unknown = null
  if (process.env.GH_TOKEN && !only) {
    const cs = sources.find((s) => s.id === 'claude-code-changelog')!
    const commits = await fetchText(`https://api.github.com/repos/anthropics/claude-code/commits?path=CHANGELOG.md&per_page=10`, { accept: 'application/vnd.github+json' })
    try {
      const list = JSON.parse(commits.body)
      const old = list.at(-1)
      const oldMd = await fetchText(`https://raw.githubusercontent.com/anthropics/claude-code/${old.sha}/CHANGELOG.md`)
      const before = parseMarkdown(oldMd.body, cs)
      const now = results.find((r) => r.id === 'claude-code-changelog')?.items ?? []
      const beforeIds = new Set(before.map((i) => i.id))
      const beforeHash = new Map(before.map((i) => [i.id, i.contentHash]))
      changelogDiff = {
        baseCommit: old.sha,
        baseDate: old.commit?.committer?.date,
        versionsBefore: before.length,
        versionsNow: now.length,
        newVersions: now.filter((i) => !beforeIds.has(i.id)).map((i) => i.version),
        editedOldVersions: now.filter((i) => beforeIds.has(i.id) && beforeHash.get(i.id) !== i.contentHash).map((i) => i.version),
      }
    } catch (e: any) {
      changelogDiff = { error: String(e?.message ?? e) }
    }
  }

  const rateAfter = await ghRate()
  const run = {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - t0),
    only: only ?? null,
    githubRate: { before: rateBefore, after: rateAfter },
    sources: results.map((r) => ({ ...r, items: r.items.slice(0, 30).map(trimItem) })),
    fullText,
    hn,
    changelogDiff,
  }
  const all = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, 'utf8')) : { runs: [] }
  all.runs.push(run)
  writeFileSync(RESULTS, JSON.stringify(all))
  if (!only) writeFileSync(STATE, JSON.stringify(state))
  saveMeta()
  const ok = results.filter((r) => r.ok).length
  const ftOk = fullText.filter((f) => f.ok).length
  console.log(`done in ${run.durationMs}ms: sources ${ok}/${results.length} ok, full text ${ftOk}/${fullText.length} ok, GitHub core used ${rateBefore && rateAfter ? rateAfter.used - rateBefore.used : '?'}`)
}

await main()
