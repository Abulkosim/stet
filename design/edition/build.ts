// Build the edition JSON: counts come from the ingestion spike's results.json, stories and
// trims from the hand-written stories.json, read sizes from provenance.json
// (fetchedChars: all text fetched for the story; readMinutes: the primary source alone).
// Usage: node build.ts            -> writes 2026-12-05.json, exits 1 on any check that fails
//        STET_TEXTS=<dir> node build.ts   also re-checks every provenance snippet against the
//                                         texts fetch.ts saved in <dir>
// No number in the output is typed by hand.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const HERE = import.meta.dirname
const RESULTS = join(HERE, '../../spikes/feeds/results.json')
const OUT = join(HERE, '2026-12-05.json')
const EDITION = { number: 1, date: '2026-12-05' }
const WINDOW_HOURS = 48
const CHARS_PER_MINUTE = 1200 // about 240 words a minute

const errors: string[] = []
const warn: string[] = []
const check = (ok: unknown, msg: string) => { if (!ok) errors.push(msg) }

// ---------- counts from results.json ----------
const results = JSON.parse(readFileSync(RESULTS, 'utf8'))
const run = results.runs.at(-1)
const to = new Date(run.finishedAt)
const from = new Date(to.getTime() - WINDOW_HOURS * 3600e3)

// Mirrors repeat another source item for item: releases.atom mirrors the GitHub REST source,
// the sitemap mirrors the news listing (and its dates are edit times). They are not counted.
const isMirror = (s: any) => s.type === 'github-releases-atom' || s.method === 'sitemap'

// A date with day precision (or a bare midnight) covers the whole day: in the window if the day overlaps it.
function inWindow(item: any): boolean {
  if (!item.published) return false
  const t = new Date(item.published)
  const dayOnly = item.datePrecision === 'day' || /T00:00:00(\.000)?Z$/.test(item.published)
  if (dayOnly) {
    const start = new Date(item.published.slice(0, 10) + 'T00:00:00Z').getTime()
    return start + 86400e3 > from.getTime() && start <= to.getTime()
  }
  return t >= from && t <= to
}

const sources = run.sources.filter((s: any) => !isMirror(s))
const sourcesRead = sources.filter((s: any) => s.ok).length
// Every item each source carried in the window. A URL that two sources both carry (a feed and a
// listing page of the same blog) is one item seen; a changelog entry and a release of the same
// version have different URLs and stay two items: merging those is the edition's job.
const urlKey = (u: string) => decodeURIComponent(u).split('?')[0].replace(/\/$/, '')
const windowItems: { source: any; item: any }[] = []
for (const s of sources) {
  for (const i of s.items) {
    if (!inWindow(i)) continue
    windowItems.push({ source: s, item: i })
  }
}
const uniqueUrls = new Set(windowItems.map((w) => urlKey(w.item.url))).size
const noiseItems = windowItems.filter((w) => w.item.noise)
console.log(`items in window: ${windowItems.length} across sources, ${uniqueUrls} distinct URLs`)

// Noise grouped per repo and rule. A source whose every stored item is in the window was cut
// at the spike's 30-item cap, so its count is a floor.
const NOISE_LABELS: Record<string, string> = {
  'gh-openai-codex': 'openai/codex alpha builds',
  'gh-ggml-org-llamacpp': 'llama.cpp build releases',
  'gh-vercel-ai': 'vercel/ai @ai-sdk/* package releases',
  'gh-google-gemini-gemini-cli': 'gemini-cli nightlies',
  'gh-ollama-ollama': 'ollama release candidates',
  'gh-openai-openai-agents-python': 'openai-agents-python alphas',
}
const noiseGroups = new Map<string, { label: string; count: number; atLeast?: boolean }>()
for (const { source, item } of noiseItems) {
  const label = NOISE_LABELS[source.id] ?? `${source.id} (${item.noise})`
  const g = noiseGroups.get(source.id) ?? { label, count: 0 }
  g.count++
  const capped = source.items.length >= 30 && source.items.every((i: any) => inWindow(i))
  if (capped) g.atLeast = true
  noiseGroups.set(source.id, g)
}
const noise = [...noiseGroups.values()].sort((a, b) => b.count - a.count)
for (const g of noise) if (g.atLeast) warn.push(`${g.label}: every stored item is in the window, so ${g.count} is a floor (spike keeps 30 items per source)`)

// ---------- hand-written parts ----------
const { stories, trims } = JSON.parse(readFileSync(join(HERE, 'stories.json'), 'utf8'))
const prov = JSON.parse(readFileSync(join(HERE, 'provenance.json'), 'utf8'))

const norm = (u: string) => decodeURIComponent(u).replace(/\/$/, '').replace(/^http:/, 'https:')
// Several sources can carry the same URL (a feed and a listing page), so keep every match.
const windowByUrl = new Map<string, any[]>()
for (const w of windowItems) {
  for (const u of new Set([norm(w.item.url), norm(w.item.canonicalUrl ?? w.item.url)])) {
    windowByUrl.set(u, [...(windowByUrl.get(u) ?? []), w])
  }
}

const TOPICS = new Set(stories.map((s: any) => s.topic))
check(stories.length >= 5 && stories.length <= 6, `stories: ${stories.length}, want 5 or 6`)
check(TOPICS.size <= 5, `topics: ${TOPICS.size}, want at most 5`)
check(trims.length >= 15 && trims.length <= 25, `trims: ${trims.length}, want 15 to 25`)

const sentences = (t: string) => t.split(/(?<=[.!?])\s+(?=[A-Z`0-9])/).filter(Boolean).length
const SELL = /\b(game-?changing|revolutionary|groundbreaking|powerful|seamless|cutting-edge|exciting|amazing|unprecedented)\b/i

const builtStories = stories.map((s: any) => {
  const id = s.id
  check(s.headline.length < 70, `${id}: headline is ${s.headline.length} chars`)
  check(!SELL.test(s.headline + s.whatChanged + s.whyItMatters + s.delta.line), `${id}: selling word in copy`)
  check(!/—/.test(s.headline + s.whatChanged + s.whyItMatters + s.delta.line + s.details.join(' ')), `${id}: em dash in copy`)
  const d = s.delta
  check(['changed', 'added', 'removed', 'stands'].includes(d.kind), `${id}: delta.kind ${d.kind}`)
  check(d.line.length < 110, `${id}: delta.line is ${d.line.length} chars`)
  if (d.before) check(d.line.includes(d.before), `${id}: delta.before not verbatim in line`)
  if (d.after) check(d.line.includes(d.after), `${id}: delta.after not verbatim in line`)
  if (!d.before) check(d.kind !== 'changed', `${id}: kind changed needs a before`)
  const n = sentences(s.whatChanged)
  check(n >= 2 && n <= 4, `${id}: whatChanged has ${n} sentences`)
  const m = sentences(s.whyItMatters)
  check(m >= 2 && m <= 3, `${id}: whyItMatters has ${m} sentences`)
  check(s.details.length >= 3 && s.details.length <= 6, `${id}: ${s.details.length} details`)
  check(s.evidence === 'full' || s.evidence === 'partial', `${id}: evidence`)

  // The story must enter through at least one item the spike saw in the window.
  const urls = [s.primary.url, ...(s.alsoIn ?? []).map((a: any) => a.url)]
  const hits = urls.filter((u) => windowByUrl.has(norm(u)))
  check(hits.length > 0, `${id}: no primary or alsoIn URL is an item in the window`)

  const p = prov.stories[id]
  check(p, `${id}: no provenance`)
  const fetchedChars = (p?.sources ?? []).reduce((a: number, x: any) => a + x.chars, 0)
  const primaryChars = (p?.sources ?? []).filter((x: any) => x.role === 'primary').reduce((a: number, x: any) => a + x.chars, 0)
  check(primaryChars > 0, `${id}: primary text not fetched`)
  return {
    ...s,
    fetchedChars,
    // time to read the primary source in full, at CHARS_PER_MINUTE
    readMinutes: Math.max(1, Math.round(primaryChars / CHARS_PER_MINUTE)),
  }
})

const builtTrims = trims.map((t: any) => {
  const cands = windowByUrl.get(norm(t.url)) ?? []
  check(cands.length, `trim not an item in the window: ${t.url}`)
  if (cands.length) {
    const w = cands.find((c) => c.item.title === t.title)
    check(w, `trim title differs from results.json: "${t.title}" vs ${cands.map((c) => `"${c.item.title}"`).join(', ')}`)
    if (w) check(new Date(w.item.published).getTime() === new Date(t.published).getTime(), `trim date differs from results.json: ${t.url}`)
  }
  check(t.why.length <= 80, `trim reason too long: ${t.url}`)
  check(prov.trims.texts[t.url], `trim has no provenance entry: ${t.url}`)
  return t
})

// ---------- optional: re-check snippets against the fetched texts ----------
const textsDir = process.env.STET_TEXTS
if (textsDir) {
  const squash = (x: string) => x.replace(/\s+/g, ' ').trim()
  const cache = new Map<string, string>()
  const text = (k: string) => {
    if (!cache.has(k)) {
      const f = join(textsDir, k + '.txt')
      cache.set(k, existsSync(f) ? squash(readFileSync(f, 'utf8')) : '')
    }
    return cache.get(k)!
  }
  let checked = 0
  for (const [id, p] of Object.entries<any>(prov.stories)) {
    for (const src of p.sources) {
      const got = text(src.text).length
      // squashed whitespace can shorten the text a little; the recorded count is the raw count
      check(got > 0 && got <= src.chars, `${id}: text ${src.text} missing or larger than recorded`)
    }
    for (const [field, facts] of Object.entries<any>(p.facts)) {
      for (const f of facts) {
        if (!f.text || !f.snippet) continue
        checked++
        check(text(f.text).includes(squash(f.snippet)), `${id}.${field}: snippet not found in ${f.text}: "${f.snippet.slice(0, 60)}"`)
      }
    }
  }
  for (const [url, t] of Object.entries<any>(prov.trims.texts)) {
    if (!t.text || !t.snippet) continue
    checked++
    check(text(t.text).includes(squash(t.snippet)), `trim snippet not found in ${t.text}: ${url}`)
  }
  console.log(`snippets checked against fetched texts: ${checked}`)
} else {
  warn.push('STET_TEXTS not set: provenance snippets were not re-checked')
}

const edition = {
  edition: {
    ...EDITION,
    window: { from: from.toISOString(), to: to.toISOString() },
    counts: {
      sourcesRead,
      itemsSeen: uniqueUrls,
      releaseNoise: noiseItems.length,
      kept: builtStories.length,
      trims: builtTrims.length,
    },
  },
  stories: builtStories,
  trims: builtTrims,
  noise,
}

for (const w of warn) console.warn('warn:', w)
if (errors.length) {
  for (const e of errors) console.error('error:', e)
  console.error(`${errors.length} check(s) failed; ${OUT} not written`)
  process.exit(1)
}
writeFileSync(OUT, JSON.stringify(edition, null, 2) + '\n')
console.log(`wrote ${OUT}`)
console.log(JSON.stringify(edition.edition, null, 2))
console.log('noise:', JSON.stringify(noise))
