// Slow twin for the merge: rebuild the spike's corpus from its cached results.json exactly as
// spikes/feeds/src/analyze.ts did (last run, 10-day window, no atom or sitemap mirrors, noise
// dropped, full-text links added, aggregators = role or roundup title), cluster it with
// src/stages/merge.ts, and compare with the primaryClusters in spikes/feeds/analysis.json.
// Usage: node scripts/slow-twin.ts [--write-fixture]
//   --write-fixture also saves the corpus and the expected clusters to test/fixtures/, so the
//   merge test runs without the spike's git-ignored results.json.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../src/config.ts'
import { cluster, multiSource, buildEdges, ROUNDUP, type MergeItem } from '../src/stages/merge.ts'

const SPIKE = join(ROOT, 'spikes', 'feeds')
const FIXTURE = join(import.meta.dirname, '..', 'test', 'fixtures', 'spike-corpus.json')

export function corpusFromResults(): MergeItem[] {
  const { runs } = JSON.parse(readFileSync(join(SPIKE, 'results.json'), 'utf8'))
  const sources: any[] = JSON.parse(readFileSync(join(SPIKE, 'sources.json'), 'utf8'))
  const srcById = new Map(sources.map((s) => [s.id, s]))
  const last = runs.at(-1)
  const REF = Date.parse(last.startedAt)
  const corpus: MergeItem[] = []
  for (const s of last.sources) {
    const src = srcById.get(s.id)
    if (!s.ok || s.type === 'github-releases-atom' || s.method === 'sitemap') continue
    s.items.forEach((it: any, idx: number) => {
      const t = it.published ? Date.parse(it.published) : null
      if (it.noise) return
      const ftLinks = last.fullText.find((f: any) => f.itemId === it.id)?.links ?? []
      const roundup = ROUNDUP.test(it.title)
      if (t ? REF - t <= 10 * 86400e3 : idx < 3)
        corpus.push({ id: it.id, sourceId: s.id, title: it.title, canonicalUrl: it.canonicalUrl, links: [...new Set([...it.links, ...ftLinks])], product: it.product, version: it.version, t, aggregator: src?.role === 'aggregator' || roundup })
    })
  }
  return corpus
}

export function loadTwin(): { corpus: MergeItem[]; expected: string[][] } {
  if (existsSync(join(SPIKE, 'results.json'))) {
    const expected = JSON.parse(readFileSync(join(SPIKE, 'analysis.json'), 'utf8')).primaryClusters
    return { corpus: corpusFromResults(), expected }
  }
  return JSON.parse(readFileSync(FIXTURE, 'utf8'))
}

export function compare(corpus: MergeItem[], expected: string[][]) {
  const got = multiSource(corpus, cluster(corpus)).map((c) => c.members.map((i) => corpus[i].id))
  const key = (g: string[]) => [...g].sort().join(' | ')
  const want = new Set(expected.map(key))
  const have = new Set(got.map(key))
  return { got, missing: expected.filter((g) => !have.has(key(g))), extra: got.filter((g) => !want.has(key(g))) }
}

if (import.meta.main) {
  const fromResults = existsSync(join(SPIKE, 'results.json'))
  const { corpus, expected } = loadTwin()
  const t0 = performance.now()
  const edges = buildEdges(corpus)
  const r = compare(corpus, expected)
  console.log(`source: ${fromResults ? 'spikes/feeds/results.json (last run)' : 'test/fixtures/spike-corpus.json'}`)
  console.log(`corpus ${corpus.length} items, ${edges.filter((e) => e.strong).length} strong and ${edges.filter((e) => !e.strong).length} weak edges, ${Math.round(performance.now() - t0)} ms`)
  console.log(`spike clusters ${expected.length}, ours ${r.got.length}, missing ${r.missing.length}, extra ${r.extra.length}`)
  for (const g of r.missing) console.log('  missing:', g.join(', '))
  for (const g of r.extra) console.log('  extra:', g.join(', '))
  if (process.argv.includes('--write-fixture')) {
    mkdirSync(join(FIXTURE, '..'), { recursive: true })
    writeFileSync(FIXTURE, JSON.stringify({ note: 'Built by scripts/slow-twin.ts --write-fixture from spikes/feeds/results.json (last run) and analysis.json.', corpus, expected }))
    console.log(`wrote ${FIXTURE}`)
  }
  process.exit(r.missing.length || r.extra.length ? 1 : 0)
}
