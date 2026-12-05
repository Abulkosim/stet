// Reads results.json, prints tables and merge clusters, writes analysis.json and the
// generated section of REPORT.md (between the GENERATED markers). Usage: node src/analyze.ts
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalUrl } from './util.ts'

const DIR = join(import.meta.dirname, '..')
const { runs } = JSON.parse(readFileSync(join(DIR, 'results.json'), 'utf8'))
const sources: any[] = JSON.parse(readFileSync(join(DIR, 'sources.json'), 'utf8'))
const srcById = new Map(sources.map((s) => [s.id, s]))
const last = runs.at(-1)
const out: string[] = []
const p = (s = '') => out.push(s)
const median = (xs: number[]) => {
  const a = [...xs].sort((x, y) => x - y)
  return a.length ? a[Math.floor(a.length / 2)] : 0
}
const ageDays = (iso: string | null, ref: string) => (iso ? Math.floor((Date.parse(ref) - Date.parse(iso)) / 86400e3) : null)
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-')
const esc = (s: string) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')

const span = (Date.parse(last.finishedAt) - Date.parse(runs[0].startedAt)) / 60000
p(`Runs: ${runs.length}, first started ${runs[0].startedAt}, last finished ${last.finishedAt} (${span.toFixed(0)} min span).`)
p(`Run wall time (ms): ${runs.map((r: any) => r.durationMs).join(', ')}.`)
p()

// ---------- per source ----------
const types = ['feed', 'page', 'repo-changelog', 'github-releases', 'github-releases-atom']
const perSource: Record<string, any> = {}
for (const s of sources) {
  const rs = runs.map((r: any) => r.sources.find((x: any) => x.id === s.id)).filter(Boolean)
  const lastR = rs.at(-1)
  const okRuns = rs.filter((x: any) => x.ok).length
  const statuses = [...new Set(rs.map((x: any) => x.http?.status))]
  const cond304 =
    rs.some((x: any) => x.condProbe === 'not-modified-304' || x.http?.notModified) ? 'yes' : rs.some((x: any) => x.condProbe === 'full-200') ? 'no (validators ignored)' : rs.some((x: any) => x.condProbe === 'no-validators') ? 'no validators' : '-'
  const crossRun304 = rs.filter((x: any) => x.http?.notModified).length
  const newSince = rs.slice(1).map((x: any) => (x.extra?.newSinceLastRun ?? []).length)
  perSource[s.id] = {
    type: s.type,
    method: s.method,
    runs: rs.length,
    okRuns,
    statuses,
    items: lastR?.itemCount ?? 0,
    kept: lastR?.keptCount,
    newest: lastR?.newestDate ?? null,
    ageDays: ageDays(lastR?.newestDate ?? null, last.startedAt),
    netMs: median(rs.map((x: any) => x.http?.ms ?? 0)),
    bytes: lastR?.http?.bytes,
    cond304,
    crossRun304,
    newSince,
    error: [...new Set(rs.filter((x: any) => !x.ok).map((x: any) => x.error))].join('; '),
    itemCounts: rs.map((x: any) => x.itemCount),
  }
}
for (const t of types) {
  const ss = sources.filter((s) => s.type === t)
  const ok = ss.filter((s) => perSource[s.id].okRuns === perSource[s.id].runs && perSource[s.id].runs > 0).length
  p(`### ${t}: ${ok}/${ss.length} sources ok in every run`)
  p()
  p('| source | method | ok runs | HTTP | items | newest (age d) | net ms (median) | 304 works | new since prev run | error |')
  p('|---|---|---|---|---|---|---|---|---|---|')
  for (const s of ss) {
    const x = perSource[s.id]
    p(`| ${s.id} | ${s.method} | ${x.okRuns}/${x.runs} | ${x.statuses.join(',')} | ${x.items}${x.kept !== undefined && x.kept !== x.items ? ` (kept ${x.kept})` : ''} | ${x.newest?.slice(0, 10) ?? '-'} (${x.ageDays ?? '-'}) | ${x.netMs} | ${x.cond304}${x.crossRun304 ? `, ${x.crossRun304} cross-run` : ''} | ${x.newSince.join('/') || '-'} | ${esc(x.error)} |`)
  }
  p()
}

// ---------- flaky ----------
p('### Flaky (result differs between runs)')
p()
const flaky: string[] = []
for (const s of sources) {
  const x = perSource[s.id]
  if (x.okRuns !== x.runs) flaky.push(`- ${s.id}: ok in ${x.okRuns}/${x.runs} runs (${x.error})`)
  const counts = new Set(x.itemCounts)
  if (counts.size > 1) flaky.push(`- ${s.id}: item count changed between runs: ${x.itemCounts.join(' -> ')}`)
}
const ftByUrl = new Map<string, boolean[]>()
for (const r of runs) for (const f of r.fullText) ftByUrl.set(f.url, [...(ftByUrl.get(f.url) ?? []), f.ok])
for (const [u, oks] of ftByUrl) if (new Set(oks).size > 1) flaky.push(`- full text ${u}: ${oks.map((o) => (o ? 'ok' : 'fail')).join(', ')}`)
const retried = runs.flatMap((r: any) => r.sources.filter((x: any) => (x.http?.attempts ?? 1) > 1).map((x: any) => `${x.id} (${x.http.attempts} attempts)`))
if (retried.length) flaky.push(`- needed a retry: ${retried.join(', ')}`)
p(flaky.length ? flaky.join('\n') : '- none')
p()

// ---------- full text ----------
p('### Full text (3 newest kept items per source, every run)')
p()
const ftAll = runs.flatMap((r: any) => r.fullText.map((f: any) => ({ ...f, sourceId: f.itemId.startsWith('gh:') ? 'gh' : null })))
const itemSource = new Map<string, string>()
for (const r of runs) for (const s of r.sources) for (const it of s.items) itemSource.set(it.id, s.id)
const ftRows: Record<string, { ok: number; n: number; methods: Set<string>; reasons: Set<string>; ext: number[]; snip: number[] }> = {}
for (const f of ftAll) {
  const sid = itemSource.get(f.itemId) ?? '?'
  const t = srcById.get(sid)?.type ?? '?'
  const row = (ftRows[t] ??= { ok: 0, n: 0, methods: new Set(), reasons: new Set(), ext: [], snip: [] })
  row.n++
  if (f.ok) row.ok++
  row.methods.add(f.method)
  if (!f.ok) row.reasons.add(`${f.reason} (${sid})`)
  if (f.method === 'readability' && f.ok) {
    row.ext.push(f.textLen)
    row.snip.push(f.snippetLen)
  }
}
const totOk = ftAll.filter((f: any) => f.ok).length
p(`Overall: ${totOk}/${ftAll.length} ok (${pct(totOk, ftAll.length)}).`)
p()
p('| source type | ok / attempts | methods | median extracted chars vs feed snippet (readability only) | failures |')
p('|---|---|---|---|---|')
for (const [t, r] of Object.entries(ftRows)) p(`| ${t} | ${r.ok}/${r.n} | ${[...r.methods].join(', ')} | ${r.ext.length ? `${median(r.ext)} vs ${median(r.snip)}` : '-'} | ${esc([...r.reasons].join('; ')) || '-'} |`)
p()
const readab = ftAll.filter((f: any) => f.method === 'readability')
const snippetOnly = readab.filter((f: any) => f.ok && f.snippetLen > 0 && f.textLen > 3 * f.snippetLen).length
p(`Readability fetches: ${readab.length}, ok ${readab.filter((f: any) => f.ok).length}. Page text was >3x the feed snippet in ${snippetOnly} of ${readab.filter((f: any) => f.ok && f.snippetLen > 0).length} cases that had a snippet: the feed alone is not enough to summarise.`)
const shortOk = readab.filter((f: any) => f.ok && f.textLen < 600)
if (shortOk.length) p(`Short extractions (ok but < 600 chars, check by hand): ${[...new Set(shortOk.map((f: any) => `${f.url} (${f.textLen})`))].join(', ')}`)
p()

// listing heuristics vs the page's own metadata
p('### html-list and sitemap: listing data vs the article page (last run)')
p()
p('| source | items checked | listing title == page og:title | listing date == page date (same day) | page has a publish date |')
p('|---|---|---|---|---|')
for (const s of sources.filter((s) => s.method === 'html-list' || s.method === 'sitemap' || s.id === 'google-developers-blog')) {
  const rs = last.sources.find((x: any) => x.id === s.id)
  if (!rs?.ok) continue
  const fts = last.fullText.filter((f: any) => itemSource.get(f.itemId) === s.id && f.ok)
  let tEq = 0
  let dEq = 0
  let hasD = 0
  for (const f of fts) {
    const it = rs.items.find((i: any) => i.id === f.itemId)
    const norm = (x: string) => (x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    if (f.pageTitle && (norm(f.pageTitle).startsWith(norm(it.title)) || norm(it.title).startsWith(norm(f.pageTitle).split(' \\ ')[0]))) tEq++
    if (f.pageDate) hasD++
    if (f.pageDate && it.published && f.pageDate.slice(0, 10) === it.published.slice(0, 10)) dEq++
  }
  p(`| ${s.id} | ${fts.length} | ${tEq}/${fts.length} | ${dEq}/${fts.length} | ${hasD}/${fts.length} |`)
}
p()

// ---------- GitHub ----------
p('### GitHub releases: noise and API vs atom (last run)')
p()
p('| repo | API items | prerelease flag | kept by rule | span of fetched releases (days) | releases/day | atom items | atom bodies | atom items the tag rule misses (API says prerelease) |')
p('|---|---|---|---|---|---|---|---|---|')
for (const s of sources.filter((s) => s.method === 'github-api')) {
  const api = last.sources.find((x: any) => x.id === s.id)
  const atom = last.sources.find((x: any) => x.id === s.id.replace(/^gh-/, 'gha-'))
  if (!api?.ok) {
    p(`| ${s.repo} | FAIL ${api?.error} |`)
    continue
  }
  const dates = api.items.map((i: any) => Date.parse(i.published)).filter(Boolean)
  const spanD = (Math.max(...dates) - Math.min(...dates)) / 86400e3
  const pre = api.items.filter((i: any) => i.prerelease).length
  const kept = api.items.filter((i: any) => !i.noise).length
  const apiByTag = new Map(api.items.map((i: any) => [i.url.split('/releases/tag/')[1], i]))
  let atomMiss = 0
  let atomBodies = 0
  for (const a of atom?.items ?? []) {
    const tag = a.url.split('/releases/tag/')[1]
    const ai: any = apiByTag.get(tag)
    if (ai && ai.prerelease && !a.noise) atomMiss++
    if (a.contentLen > 0) atomBodies++
  }
  const moved = api.http?.finalUrl?.includes('/repositories/') ? ' (repo moved, 301 followed)' : ''
  p(`| ${s.repo}${moved} | ${api.itemCount} | ${pre} | ${kept} | ${spanD.toFixed(1)} | ${(api.itemCount / Math.max(spanD, 1 / 24)).toFixed(1)} | ${atom?.ok ? atom.itemCount : 'FAIL'} | ${atomBodies}/${atom?.itemCount ?? 0} | ${atomMiss} |`)
}
p()
for (const r of runs) {
  const b = r.githubRate?.before
  const a = r.githubRate?.after
  const gh = r.sources.filter((x: any) => x.method === 'github-api')
  const main304 = gh.filter((x: any) => x.http?.notModified).length
  const probes = gh.filter((x: any) => !x.http?.notModified && (x.condProbe === 'not-modified-304' || x.condProbe === 'full-200'))
  const probe304 = probes.filter((x: any) => x.condProbe === 'not-modified-304').length
  const sent = gh.length + probes.length + (r.changelogDiff ? 1 : 0)
  const answered200 = gh.length - main304 + (probes.length - probe304) + (r.changelogDiff ? 1 : 0)
  if (a && b) p(`- run ${r.startedAt}: REST requests sent ${sent}, answered 304: ${main304 + probe304}, answered 200: ${answered200}; rate-limit "used" went up by ${a.used - b.used} (limit ${a.limit}/h, remaining ${a.remaining}).`)
}
p()

// ---------- changelog diff + HN ----------
p('### Repo changelog: what is new since an older version of the file')
p()
const cd = last.changelogDiff
if (cd?.error) p(`- error: ${cd.error}`)
else if (cd) p(`- anthropics/claude-code CHANGELOG.md at commit ${cd.baseCommit.slice(0, 7)} (${cd.baseDate}) had ${cd.versionsBefore} versions; HEAD has ${cd.versionsNow}. New: ${cd.newVersions.join(', ') || 'none'}. Old versions whose text changed: ${cd.editedOldVersions.join(', ') || 'none'}.`)
const newPerRun = runs.slice(1).map((r: any) => r.sources.reduce((n: number, s: any) => n + (s.extra?.newSinceLastRun?.length ?? 0), 0))
p(`- New item ids per run vs the previous run (all sources): ${newPerRun.join(', ')}.`)
const newDetail = runs.slice(1).flatMap((r: any, k: number) => r.sources.filter((s: any) => s.extra?.newSinceLastRun?.length).map((s: any) => `run ${k + 2} ${s.id}: ${s.extra.newSinceLastRun.length}`))
if (newDetail.length) p(`  - ${newDetail.join('; ')}`)
p()
p('### Hacker News (Algolia) lookups, last run')
p()
p('| url | HTTP | ms | hits | exact URL matches | best (points / comments) |')
p('|---|---|---|---|---|---|')
for (const h of last.hn) p(`| ${h.url} | ${h.status} | ${h.ms} | ${h.hits ?? '-'} | ${h.exactMatches ?? '-'} | ${h.best?.[0] ? `${h.best[0].points} / ${h.best[0].comments}` : '-'} |`)
p()

// ---------- identity ----------
p('### Item identity across runs')
p()
const urlIds = new Map<string, Set<string>>()
const idTitles = new Map<string, Set<string>>()
for (const r of runs)
  for (const s of r.sources) {
    const perRun = new Map<string, number>()
    for (const it of s.items) perRun.set(it.url, (perRun.get(it.url) ?? 0) + 1)
    for (const it of s.items) {
      idTitles.set(it.id, (idTitles.get(it.id) ?? new Set()).add(it.title))
      if ((perRun.get(it.url) ?? 0) > 1) continue // URL is not unique in this source; covered below
      const k = `${s.id} ${it.url}`
      urlIds.set(k, (urlIds.get(k) ?? new Set()).add(it.id))
    }
  }
const unstable = [...urlIds].filter(([, ids]) => ids.size > 1)
const retitled = [...idTitles].filter(([, t]) => t.size > 1)
p(`- (source, url) pairs seen: ${urlIds.size}; pairs whose id changed between runs: ${unstable.length}${unstable.length ? ' (' + unstable.slice(0, 5).map(([k]) => k).join(', ') + ')' : ''}.`)
p(`- ids whose title changed between runs: ${retitled.length}${retitled.length ? ' (' + retitled.slice(0, 5).map(([id, t]) => `${id}: ${[...t].join(' -> ')}`).join('; ') + ')' : ''}.`)
const dupUrlInSource = last.sources.flatMap((s: any) => {
  const c = new Map<string, number>()
  for (const it of s.items) c.set(it.url, (c.get(it.url) ?? 0) + 1)
  return [...c].filter(([, n]) => n > 1).map(([u, n]) => `${s.id} ${u} x${n}`)
})
p(`- same URL used by several items in one source (URL alone is not an id there): ${dupUrlInSource.length}${dupUrlInSource.length ? ' e.g. ' + dupUrlInSource.slice(0, 4).join('; ') : ''}.`)
p()

// ---------- merge ----------
// corpus: last run, items from the last 10 days (undated items: top 3 of their source), no duplicate-transport sources
const REF = Date.parse(last.startedAt)
const SKIP = new Set(['github-releases-atom'])
const corpus: any[] = []
for (const s of last.sources) {
  const src = srcById.get(s.id)
  if (!s.ok || SKIP.has(s.type) || s.method === 'sitemap') continue
  s.items.forEach((it: any, idx: number) => {
    const t = it.published ? Date.parse(it.published) : null
    if (it.noise) return
    const ftLinks = last.fullText.find((f: any) => f.itemId === it.id)?.links ?? []
    const roundup = /\b(roundup|recap|weekly|the latest .* news|what we announced|news we announced)\b/i.test(it.title)
    if (t ? REF - t <= 10 * 86400e3 : idx < 3) corpus.push({ ...it, links: [...new Set([...it.links, ...ftLinks])], sourceId: s.id, aggregator: src?.role === 'aggregator' || roundup, t })
  })
}
const STOP = new Set('the a an and or of to in on for with from by is are now new our we you your at as its it this that how what why into via vs about update updates introducing announcing release released launch launches'.split(' '))
const tokens = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9.\- ]/g, ' ').split(/\s+/).map((w) => w.replace(/^[.\-]+|[.\-]+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w)))
const jacc = (a: Set<string>, b: Set<string>) => {
  let i = 0
  for (const x of a) if (b.has(x)) i++
  return i / (a.size + b.size - i || 1)
}
// model / product names with a version in titles: "Grok 4.7", "Claude Opus 5.5", "GPT-Live-1.1", "Gemini 4 Live"
const ENTITY = /\b((?:claude|gpt|gemini|grok|llama|mistral|qwen|deepseek|muse spark|codex|ollama|kimi|glm|phi|gemma|ergo|step)(?:[ -](?:opus|sonnet|haiku|fable|mythos|live|pro|flash|nano|mini|astra|sol|terra|cli|coder|large|small|spark))?)[ -]?v?(\d+(?:\.\d+)*)\b/gi
const entities = (s: string) => new Set([...s.matchAll(ENTITY)].map((m) => `${m[1].toLowerCase().replace(/[ -]+/g, '-')}-${m[2]}`))

const BORING = /^https:\/\/(twitter\.com|x\.com|linkedin\.com|youtube\.com|discord\.(gg|com)|news\.ycombinator\.com|bsky\.app|threads\.net|mastodon\.social)|^https:\/\/github\.com\/[^/]+\/?$|^https:\/\/[^/]+\/?$/
const ASSET = /\.(svg|png|jpe?g|gif|webp|ico|css|js|woff2?|mp4|webm)(\?|#|$)/i
const assetOnlyPairs: string[] = []
const linkFreq = new Map<string, number>()
for (const it of corpus) for (const l of new Set(it.links.map((x: string) => canonicalUrl(x)))) linkFreq.set(l as string, (linkFreq.get(l as string) ?? 0) + 1)

// strong: same canonical URL, A links to B, same product+version, a rare shared outbound link,
//         near-identical title (Jaccard >= 0.8) within 2 days in two primary sources.
// weak:   title Jaccard >= 0.5 within 3 days, same model/product name+version in titles within 7 days.
type Edge = { a: number; b: number; key: string; detail: string; strong: boolean }
const edges: Edge[] = []
const byCanon = new Map<string, number[]>()
corpus.forEach((it, i) => byCanon.set(it.canonicalUrl.split('#')[0], [...(byCanon.get(it.canonicalUrl.split('#')[0]) ?? []), i]))
for (let i = 0; i < corpus.length; i++) {
  const A = corpus[i]
  const la = new Set<string>(A.links.map((x: string) => canonicalUrl(x)))
  for (const l of la) for (const j of byCanon.get(l) ?? []) if (j !== i && corpus[j].sourceId !== A.sourceId) edges.push({ a: i, b: j, key: 'links-to', detail: l, strong: true })
  const ta = tokens(A.title)
  const ea = entities(A.title)
  for (let j = i + 1; j < corpus.length; j++) {
    const B = corpus[j]
    if (B.sourceId === A.sourceId) continue
    if (A.canonicalUrl === B.canonicalUrl) edges.push({ a: i, b: j, key: 'same-canonical-url', detail: A.canonicalUrl, strong: true })
    if (A.product && A.version && A.product === B.product && A.version === B.version) edges.push({ a: i, b: j, key: 'product+version', detail: `${A.product}@${A.version}`, strong: true })
    const sharedAll = [...la].filter((l) => !BORING.test(l) && (linkFreq.get(l) ?? 0) <= 3 && B.links.some((x: string) => canonicalUrl(x) === l))
    const shared = sharedAll.filter((l) => !ASSET.test(l)) // an icon sprite once merged a DeepMind post with a Gemini API post
    if (sharedAll.length && !shared.length) assetOnlyPairs.push(`[${A.sourceId}] ${A.title.slice(0, 60)} <> [${B.sourceId}] ${B.title.slice(0, 60)} via ${sharedAll[0]}`)
    if (shared.length) edges.push({ a: i, b: j, key: 'shared-outbound-link', detail: shared[0], strong: true })
    const close = A.t && B.t ? Math.abs(A.t - B.t) <= 3 * 86400e3 : true
    const js = jacc(ta, tokens(B.title))
    const veryClose = A.t && B.t ? Math.abs(A.t - B.t) <= 2 * 86400e3 : false
    if (veryClose && js >= 0.8) edges.push({ a: i, b: j, key: 'near-identical-title', detail: js.toFixed(2), strong: true })
    else if (close && js >= 0.5) edges.push({ a: i, b: j, key: 'title-similarity', detail: js.toFixed(2), strong: false })
    const eb = entities(B.title)
    const ent = [...ea].filter((e) => eb.has(e))
    if (ent.length && (A.t && B.t ? Math.abs(A.t - B.t) <= 7 * 86400e3 : true)) edges.push({ a: i, b: j, key: 'entity-in-title', detail: ent[0], strong: false })
  }
}
function cluster(useEdge: (e: Edge) => boolean) {
  const parent = corpus.map((_, i) => i)
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  for (const e of edges) if (useEdge(e)) parent[find(e.a)] = find(e.b)
  const groups = new Map<number, number[]>()
  corpus.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]))
  return [...groups.values()].filter((g) => new Set(g.map((i) => corpus[i].sourceId)).size > 1)
}
// Rule: aggregators (smol.ai/AINews, Simon Willison, Latent Space) never bridge two items; they attach afterwards.
const isAgg = (i: number) => corpus[i].aggregator
const primaryClusters = cluster((e) => e.strong && !isAgg(e.a) && !isAgg(e.b))
const attach = new Map<number, Set<number>>()
primaryClusters.forEach((g, k) => {
  for (const e of edges)
    if (e.strong) {
      if (g.includes(e.a) && isAgg(e.b)) attach.set(k, (attach.get(k) ?? new Set()).add(e.b))
      if (g.includes(e.b) && isAgg(e.a)) attach.set(k, (attach.get(k) ?? new Set()).add(e.a))
    }
})
// also clusters that only exist because an aggregator links to a primary item
const aggPairs = edges.filter((e) => e.strong && isAgg(e.a) !== isAgg(e.b))
const naive = cluster((e) => e.strong)
const loose = cluster(() => true)

const describe = (g: number[], extraAgg?: Set<number>) => {
  const keys = new Set(edges.filter((e) => g.includes(e.a) && g.includes(e.b)).map((e) => `${e.key}${e.strong ? '' : ' (weak)'}`))
  const lines = g.map((i) => `  - [${corpus[i].sourceId}] ${esc(corpus[i].title).slice(0, 100)} (${corpus[i].published?.slice(0, 10) ?? 'no date'}) ${corpus[i].url}`)
  for (const i of extraAgg ?? []) lines.push(`  - + corroborated by [${corpus[i].sourceId}] ${esc(corpus[i].title).slice(0, 80)} ${corpus[i].url}`)
  return `keys: ${[...keys].join(', ')}\n${lines.join('\n')}`
}
p('### Merge clusters on the last run')
p()
p(`Corpus: ${corpus.length} items from the last 10 days (atom and sitemap duplicates excluded). Edges: ${edges.filter((e) => e.strong).length} strong, ${edges.filter((e) => !e.strong).length} weak.`)
p()
p(`Strong keys only, aggregators not allowed to bridge: ${primaryClusters.length} multi-source clusters.`)
p()
primaryClusters
  .map((g, k) => ({ g, k }))
  .sort((x, y) => y.g.length - x.g.length)
  .forEach(({ g, k }, n) => {
    p(`${n + 1}. ${describe(g, attach.get(k))}`)
  })
p()
p(`Aggregator -> primary links (corroboration only): ${aggPairs.length}.`)
for (const e of aggPairs.slice(0, 12)) {
  const [agg, prim] = isAgg(e.a) ? [e.a, e.b] : [e.b, e.a]
  p(`- [${corpus[agg].sourceId}] ${esc(corpus[agg].title).slice(0, 70)} -> [${corpus[prim].sourceId}] ${esc(corpus[prim].title).slice(0, 70)} (${e.key})`)
}
p()
p('#### False-merge risks measured')
p()
const biggestNaive = naive.sort((a, b) => b.length - a.length)[0]
p(`- If aggregators may bridge (naive union on strong keys): largest cluster has ${biggestNaive?.length ?? 0} items from ${new Set((biggestNaive ?? []).map((i) => corpus[i].sourceId)).size} sources, vs ${Math.max(0, ...primaryClusters.map((g) => g.length))} with the rule. Its members:`)
p(describe(biggestNaive ?? []).split('\n').map((l) => '  ' + l).join('\n'))
p(`- Pairs that shared only an asset URL (icon sprite, image) and would have merged without the asset filter: ${assetOnlyPairs.length}${assetOnlyPairs.length ? '. e.g. ' + assetOnlyPairs.slice(0, 3).join('; ') : ''}`)
const roundups = corpus.filter((it) => !srcById.get(it.sourceId)?.role && /\b(roundup|recap|weekly|the latest .* news|what we announced|news we announced)\b/i.test(it.title))
p(`- Roundup posts inside primary sources (link to many stories, should be treated like aggregators): ${roundups.map((r) => `[${r.sourceId}] ${esc(r.title)}`).join('; ') || 'none'}`)
const biggestLoose = loose.sort((a, b) => b.length - a.length)[0]
p(`- If weak keys (title similarity, entity in title) also merge: largest cluster has ${biggestLoose?.length ?? 0} items.`)
const weakOnly = edges.filter((e) => !e.strong && !edges.some((f) => f.strong && ((f.a === e.a && f.b === e.b) || (f.a === e.b && f.b === e.a))))
p(`- Weak-only pairs (would need a strong key or a human to confirm): ${weakOnly.length}. Examples:`)
for (const e of weakOnly.slice(0, 10)) p(`  - ${e.key} ${e.detail}: [${corpus[e.a].sourceId}] ${esc(corpus[e.a].title).slice(0, 70)} <> [${corpus[e.b].sourceId}] ${esc(corpus[e.b].title).slice(0, 70)}`)
// identical titles inside one source, different items
const sameTitle = new Map<string, any[]>()
for (const s of last.sources)
  for (const it of s.items) {
    const k = `${s.id}|${it.title.toLowerCase()}`
    sameTitle.set(k, [...(sameTitle.get(k) ?? []), it])
  }
const dupTitles = [...sameTitle].filter(([, v]) => v.length > 1 && new Set(v.map((x: any) => x.url)).size > 1)
p(`- Same title, different items, same source: ${dupTitles.length}. e.g. ${dupTitles.slice(0, 4).map(([k, v]) => `"${k.split('|')[1]}" x${v.length} in ${k.split('|')[0]}`).join('; ')}`)
const verProducts = new Map<string, Set<string>>()
for (const it of corpus) if (it.version) verProducts.set(it.version, (verProducts.get(it.version) ?? new Set()).add(it.product ?? it.sourceId))
const verClash = [...verProducts].filter(([, s]) => s.size > 1)
p(`- Same version string, different products (why the key is product+version, not version): ${verClash.length}${verClash.length ? ' e.g. ' + verClash.slice(0, 4).map(([v, s]) => `${v}: ${[...s].join(', ')}`).join('; ') : ''}`)
p()

const md = out.join('\n')
writeFileSync(join(DIR, 'analysis.json'), JSON.stringify({ perSource, primaryClusters: primaryClusters.map((g) => g.map((i) => corpus[i].id)), weakOnly: weakOnly.length }, null, 1))
const REPORT = join(DIR, 'REPORT.md')
if (existsSync(REPORT)) {
  const r = readFileSync(REPORT, 'utf8')
  const a = r.indexOf('<!-- GENERATED:START -->')
  const b = r.indexOf('<!-- GENERATED:END -->')
  if (a >= 0 && b > a) writeFileSync(REPORT, r.slice(0, a) + '<!-- GENERATED:START -->\n\n' + md + '\n<!-- GENERATED:END -->' + r.slice(b + '<!-- GENERATED:END -->'.length))
}
console.log(md)
