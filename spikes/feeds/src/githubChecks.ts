// Extra GitHub measurements for the rate-limit budget and the noise rule.
// Usage: GH_TOKEN=$(gh auth token) node src/githubChecks.ts  -> github-checks.json
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { UA } from './http.ts'

const DIR = join(import.meta.dirname, '..')
const sources: any[] = JSON.parse(readFileSync(join(DIR, 'sources.json'), 'utf8'))
const repos: string[] = sources.filter((s) => s.method === 'github-api').map((s) => s.repo)
const auth = { authorization: `Bearer ${process.env.GH_TOKEN}`, 'user-agent': UA, accept: 'application/vnd.github+json' }
const out: Record<string, unknown> = { at: new Date().toISOString() }

// 1. unauthenticated REST budget
{
  const r = await fetch('https://api.github.com/repos/astral-sh/uv/releases?per_page=1', { headers: { 'user-agent': UA } })
  out.unauthenticated = { status: r.status, limit: r.headers.get('x-ratelimit-limit'), remaining: r.headers.get('x-ratelimit-remaining') }
  await r.body?.cancel()
}
// 2. releases.atom: any rate-limit or caching headers?
{
  const r = await fetch('https://github.com/astral-sh/uv/releases.atom', { headers: { 'user-agent': UA } })
  out.atomHeaders = { status: r.status, ratelimit: r.headers.get('x-ratelimit-limit'), etag: !!r.headers.get('etag'), cacheControl: r.headers.get('cache-control') }
  await r.body?.cancel()
}
// 3. high-volume repos: is the latest stable release on page 1? how many releases in 24h?
const hv: Record<string, unknown> = {}
for (const repo of ['openai/codex', 'ggml-org/llama.cpp', 'google-gemini/gemini-cli', 'vercel/ai', 'zed-industries/zed']) {
  const latest = await (await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: auth })).json()
  const page = await (await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, { headers: auth })).json()
  const now = Date.now()
  const day = page.filter((r: any) => now - Date.parse(r.published_at) < 86400e3)
  const week = page.filter((r: any) => now - Date.parse(r.published_at) < 7 * 86400e3)
  const pos = page.findIndex((r: any) => r.id === latest.id)
  hv[repo] = {
    latestStable: latest.tag_name,
    latestStablePublished: latest.published_at,
    positionInListing: pos, // 0-based; >= 30 means per_page=30 would miss it
    releasesLast24h: day.length,
    prereleaseLast24h: day.filter((r: any) => r.prerelease).length,
    releasesLast7d: week.length >= 100 ? '>=100' : week.length,
  }
}
out.highVolume = hv
// 4. GraphQL: all repos in one query, and its cost
{
  const q = `query { rateLimit { cost remaining limit } ${repos
    .map((r, i) => {
      const [o, n] = r.split('/')
      return `r${i}: repository(owner:"${o}", name:"${n}") { nameWithOwner releases(first: 10, orderBy:{field:CREATED_AT, direction:DESC}) { nodes { tagName name isPrerelease isDraft publishedAt url description } } }`
    })
    .join(' ')} }`
  const t0 = performance.now()
  const r = await fetch('https://api.github.com/graphql', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) })
  const j: any = await r.json()
  const data = j.data ?? {}
  out.graphql = {
    status: r.status,
    ms: Math.round(performance.now() - t0),
    repos: repos.length,
    reposReturned: Object.keys(data).filter((k) => k !== 'rateLimit' && data[k]).length,
    releasesReturned: Object.values(data).reduce((n: number, v: any) => n + (v?.releases?.nodes?.length ?? 0), 0),
    withBody: Object.values(data).reduce((n: number, v: any) => n + (v?.releases?.nodes?.filter((x: any) => x.description).length ?? 0), 0),
    rateLimit: data.rateLimit,
    errors: j.errors?.map((e: any) => e.message).slice(0, 3),
  }
}
writeFileSync(join(DIR, 'github-checks.json'), JSON.stringify(out, null, 1))
console.log(JSON.stringify(out, null, 1))
