// Hacker News points for a URL through the Algolia search API (no key). A signal, not a source.
// Exact canonical-URL matches only; stored with the time of the lookup, reused for 3 hours.
import { openDb } from './db.ts'
import { fetchText } from './http.ts'
import { canonicalUrl, permalink } from './util.ts'

export interface Hn {
  url: string
  hn_id: string | null
  points: number
  comments: number
  checked_at: string
}

export async function hnFor(rawUrl: string, now: Date): Promise<Hn> {
  // only the public permalink leaves the machine, whatever an older row stored
  const url = permalink(rawUrl)
  // no public permalink: nothing is sent, and the item simply has no Hacker News signal
  if (!url) return { url: '', hn_id: null, points: 0, comments: 0, checked_at: now.toISOString() }
  const db = openDb()
  const have = db.prepare('SELECT * FROM hn WHERE url = ?').get(url) as unknown as Hn | undefined
  if (have && Date.parse(have.checked_at) > now.getTime() - 3 * 3600e3) return have
  const q = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(url)}&restrictSearchableAttributes=url&hitsPerPage=10`
  const r = await fetchText(q, { accept: 'application/json', timeoutMs: 15000 })
  let best: any = null
  try {
    const want = canonicalUrl(url)
    const hits = (JSON.parse(r.body).hits as any[]).filter((h) => h.url && canonicalUrl(h.url) === want)
    best = hits.sort((a, b) => (b.points ?? 0) - (a.points ?? 0))[0] ?? null
  } catch {
    if (have) return have
  }
  const rec: Hn = { url, hn_id: best?.objectID ?? null, points: best?.points ?? 0, comments: best?.num_comments ?? 0, checked_at: now.toISOString() }
  db.prepare('INSERT OR REPLACE INTO hn (url, hn_id, points, comments, checked_at) VALUES (?, ?, ?, ?, ?)').run(rec.url, rec.hn_id, rec.points, rec.comments, rec.checked_at)
  return rec
}
