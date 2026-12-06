// Stage 6, full text. The primary text of each candidate and the texts of the other sources in
// its cluster, stored under data/texts/. A candidate whose primary text cannot be fetched
// cannot become a story. If the chosen primary fails, another first-party member whose text
// was fetched takes its place.
import { getItem } from '../items.ts'
import { isPost, isListingOnly, isVideo } from '../kinds.ts'
import { citable, PRIMARY_CAP } from '../story.ts'
import type { ItemRow } from '../items.ts'
import { ensureText, bindingOf, readText, type TextRec, type TextBinding } from '../texts.ts'
import { isRelay } from '../tiers.ts'
import { cleanByline } from '../story.ts'
import { openDb } from '../db.ts'
import { canonicalUrl } from '../util.ts'
import { isPublicHttpUrl } from '../../../shared/settings.ts'
import { createHash } from 'node:crypto'
import { loadStage, type RunCtx } from '../run.ts'
import { choosePrimary, type RankOut, type Candidate } from './rank.ts'

export const MIN_PRIMARY_CHARS = 150

export interface FullTextOut {
  candidates: (Candidate & { eligible: boolean; reason?: string; shortText?: boolean; cut?: 'not-transcribed' | 'post-cut-short'; binding: TextBinding | null; texts: Record<string, { ok: boolean; chars: number; method: string | null; reason: string | null }> })[]
  fetched: number
  failed: number
}

export { primaryProblem, type PrimaryCut } from '../story.ts'
import { primaryProblem } from '../story.ts'

export async function fulltextStage(ctx: RunCtx, read: typeof ensureText = ensureText) {
  const rank = loadStage<RankOut>(ctx, 'rank')
  let fetched = 0
  let failed = 0
  const out: FullTextOut = { candidates: [], fetched: 0, failed: 0 }
  for (const c of rank.candidates) {
    const ids = [...c.members, ...c.attached.slice(0, 2)]
    const recs: Record<string, TextRec> = {}
    await Promise.all(
      ids.map(async (id) => {
        const r = getItem(id)!
        recs[id] = await read(r, ctx.sourceById.get(r.source_id)!, ctx.now)
        if (recs[id].ok) fetched++
        else failed++
      }),
    )
    let primary = c.primary
    let reason: string | undefined
    // one predicate for every member that could lead: fetched, long enough, citable, and whole
    // within what the writer is given
    const usable = (m: string) => {
      const r = getItem(m)
      const b = bindingOf(recs[m])
      return !!r && !!b && recs[m]?.ok && recs[m].chars >= MIN_PRIMARY_CHARS && ctx.sourceById.get(r.source_id)!.role !== 'aggregator' && citable(r) && !primaryProblem(r, b)
    }
    if (!usable(primary) && c.members.some(usable)) primary = choosePrimary(c.members.filter(usable).map((m) => getItem(m)!), ctx.sourceById).id
    if (!(recs[primary]?.ok && recs[primary].chars >= MIN_PRIMARY_CHARS)) {
      // only a text that could be cited can lead: never a video's listing or a post read cut short
      const okRows = c.members.filter((m) => usable(m)).map((m) => getItem(m)!)
      if (okRows.length) primary = choosePrimary(okRows, ctx.sourceById).id
      else reason = recs[primary]?.ok ? `primary text too short (${recs[primary].chars} chars)` : `primary text could not be fetched (${recs[primary]?.reason ?? 'unknown'})`
    }
    // F4: a post that reports another party's work links that work: its page leads the story and
    // the post becomes "also in". If the page cannot be read in full, the post stays a relay
    let attached = c.attached
    let originTitle: string | null = null
    if (!reason) {
      const o = await originOf(ctx, getItem(primary)!, recs[primary], read)
      if (o) {
        recs[o.id] = o.rec
        attached = [primary, ...c.attached.filter((a) => a !== primary)]
        primary = o.id
        originTitle = getItem(o.id)?.title ?? null
        fetched++
      }
    }
    // the story's primary link, evidence and text are bound together here and checked again at
    // write, judge and publish time: item id, URL, extraction method, body digest
    let binding = reason ? null : bindingOf(recs[primary])
    if (!reason && !binding) reason = 'primary text could not be fetched (no stored body)'
    // a video's listing is never a story's text; a post is one only when its whole text was read
    let cut: PrimaryCut | undefined
    if (!reason && binding) {
      const e = primaryProblem(getItem(primary)!, binding)
      if (e) {
        ;({ reason, cut } = e)
        binding = null
      }
    }
    out.candidates.push({
      ...c,
      // the relayed work's own title, never the post's words about it
      ...(originTitle ? { title: originTitle } : {}),
      primary,
      members: [primary, ...c.members.filter((m) => m !== primary && !attached.includes(m))],
      attached,
      eligible: !reason,
      reason,
      ...(reason?.startsWith('primary text too short') ? { shortText: true } : {}),
      ...(cut ? { cut } : {}),
      binding,
      texts: Object.fromEntries(Object.entries(recs).map(([k, v]) => [k, { ok: !!v.ok, chars: v.chars, method: v.method, reason: v.reason }])),
    })
  }
  out.fetched = fetched
  out.failed = failed
  const eligible = out.candidates.filter((c) => c.eligible).length
  return { out, line: `${fetched} texts ok, ${failed} failed; ${eligible}/${out.candidates.length} candidates have their primary text` }
}

const ORIGIN_LINK = /^https:\/\/(arxiv\.org\/(abs|pdf)\/|openreview\.net\/forum|huggingface\.co\/papers\/|(www\.)?[\w.-]+\/(papers?|research|blog|posts?|publications?)\/|github\.com\/[\w.-]+\/[\w.-]+\/?$)/i
const NOT_ORIGIN = /(^https?:\/\/(www\.)?(x|twitter|youtube|youtu|t|bit|buff)\.(com|be|co|ly)\/)|\.(png|jpe?g|gif|mp4)(\?|$)/i

/** F4: the linked page of the work a relay post reports, read in full, as an item of its own. */
export async function originOf(ctx: RunCtx, r: ItemRow, rec: TextRec | undefined, read: typeof ensureText = ensureText): Promise<{ id: string; rec: TextRec } | null> {
  const src = ctx.sourceById.get(r.source_id)
  if (!isPost(r) || !isRelay(r, src, readText(rec))) return null
  const parse = (raw: string | null | undefined) => {
    try {
      const v = JSON.parse(raw || '[]')
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  const links = [...parse(r.links), ...parse(rec?.links)].filter((u) => isPublicHttpUrl(u) && ORIGIN_LINK.test(u) && !NOT_ORIGIN.test(u))
  const url = links[0]
  if (!url) return null
  const db = openDb()
  let canon: string
  try {
    canon = canonicalUrl(url)
  } catch {
    return null
  }
  // the same page already known (another source carries it) is used as it is
  let row = db.prepare('SELECT * FROM items WHERE canonical_url = ? AND source_id != ? LIMIT 1').get(canon, r.source_id) as ItemRow | undefined
  if (!row) {
    const id = `origin:${createHash('sha256').update(canon).digest('hex').slice(0, 12)}`
    db.prepare(`INSERT OR IGNORE INTO items (id, source_id, title, url, canonical_url, published, date_precision, first_seen, last_seen, content_hash, summary_text, content_text, inline_is_primary, links, product, version, prerelease, noise, position, meta)
      VALUES (?, 'origin', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, '[]', NULL, NULL, 0, NULL, 0, NULL)`).run(id, r.title, url, canon, r.published, r.date_precision, ctx.now.toISOString(), ctx.now.toISOString())
    row = getItem(id)!
  }
  const osrc = ctx.sourceById.get(row.source_id)
  if (!osrc) return null
  const got = await read(row, osrc, ctx.now)
  if (!got.ok || got.evidence !== 'full' || got.chars < MIN_PRIMARY_CHARS) return null
  if (row.source_id === 'origin') {
    // the page names itself: its title and its site, never the post's
    const title = (got.page_title ?? '').trim() || row.title
    db.prepare('UPDATE items SET title = ?, meta = ? WHERE id = ?').run(title.slice(0, 300), JSON.stringify({ kind: 'blog', ...(got.page_byline || got.page_site ? { name: cleanByline(got.page_byline) ?? got.page_site } : {}), ...(got.page_site ? { site: got.page_site } : {}), relayedBy: r.id }), row.id)
  }
  console.log(`         ORIGIN ${r.id} relays ${url}: the page leads`)
  return { id: row.id, rec: got }
}
