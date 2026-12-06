// Stage 1, sources. Reads config/sources.json, checks every entry, registers it in the database.
import { openDb } from '../db.ts'
import type { RunCtx } from '../run.ts'
import type { Source } from '../types.ts'

const METHODS = ['rss', 'html-list', 'sitemap', 'md-dated', 'md-changelog', 'github-api', 'github-atom', 'x-links', 'youtube', 'inbox']
const KINDS = ['blog', 'changelog', 'release', 'docs', 'paper', 'video', 'post', 'thread', 'repo']

export function checkSources(sources: Source[]): string[] {
  const problems: string[] = []
  const ids = new Set<string>()
  for (const s of sources) {
    const p = (m: string) => problems.push(`${s.id ?? '?'}: ${m}`)
    if (!s.id) p('no id')
    if (ids.has(s.id)) p('duplicate id')
    ids.add(s.id)
    if (!s.name) p('no name')
    if (!METHODS.includes(s.method)) p(`unknown method ${s.method}`)
    if (!KINDS.includes(s.kind)) p(`unknown kind ${s.kind}`)
    if (!s.org) p('no org')
    try {
      new URL(s.url)
    } catch {
      p('bad url')
    }
    if ((s.method === 'html-list' || s.method === 'sitemap') && !s.linkPattern) p('html-list needs linkPattern')
    if (s.method === 'github-api' && !s.repo) p('github-api needs repo')
    if (s.method === 'md-changelog' && !s.product) p('md-changelog needs product')
    if (s.method === 'youtube' && !s.added && !/^UC[\w-]{22}$/.test(s.channelId ?? '')) p('youtube needs a channelId (UC...), not a handle')
  }
  return problems
}

export function sourcesStage(ctx: RunCtx) {
  const problems = checkSources(ctx.sources)
  if (problems.length) throw new Error(`config/sources.json:\n  ${problems.join('\n  ')}`)
  const db = openDb()
  const ins = db.prepare('INSERT INTO sources (id) VALUES (?) ON CONFLICT(id) DO NOTHING')
  for (const s of ctx.sources) ins.run(s.id)
  const byType: Record<string, number> = {}
  for (const s of ctx.sources) byType[s.type] = (byType[s.type] ?? 0) + 1
  const out = { sources: ctx.sources.length, byType }
  return { out, line: `${ctx.sources.length} sources (${Object.entries(byType).map(([k, v]) => `${v} ${k}`).join(', ')})` }
}
