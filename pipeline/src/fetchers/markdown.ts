import type { Item, Source } from '../types.ts'
import { canonicalUrl, extractLinks, parseLooseDate, resolveDate, sha1, slugify, type LooseDate } from '../util.ts'

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const VERSION = /\bv?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.]+)?)\b/

const ghSlug = (s: string) =>
  s
    .toLowerCase()
    .replace(/\{%.*?%\}/g, '')
    .replace(/[^\w\- ]/g, '')
    .trim()
    .replace(/ /g, '-')

const mdToText = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*`]+/g, '')
    // emphasis underscores only: `system_input` keeps its underscore (the spike stripped it)
    .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '')
    .replace(/\s+/g, ' ')
    .trim()

interface RawEntry {
  heading: string
  ancestors: string[] // nearest first
  body: string[]
}

function splitEntries(md: string, source: Source): RawEntry[] {
  const lines = md.split('\n')
  const split = source.split ?? { type: 'heading', level: 2 }
  const ctx: string[] = [] // ctx[level] = heading text
  const out: RawEntry[] = []
  let cur: RawEntry | null = null
  let fence = false
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) {
      cur?.body.push(line)
      continue
    }
    const h = line.match(HEADING)
    let start: string | null = null
    if (split.type === 'heading' && h) {
      const level = h[1].length
      if (level < split.level) {
        ctx[level] = h[2]
        ctx.length = level + 1
        if (cur) out.push(cur), (cur = null)
        continue
      }
      if (level === split.level) start = h[2]
    } else if (split.type === 'regex') {
      const m = line.match(new RegExp(split.pattern))
      if (m) start = m[1] ?? m[0]
      else if (h) {
        ctx[h[1].length] = h[2]
        ctx.length = h[1].length + 1
      }
    }
    if (start !== null) {
      if (cur) out.push(cur)
      cur = { heading: start, ancestors: ctx.filter(Boolean).reverse(), body: [] }
      continue
    }
    cur?.body.push(line)
  }
  if (cur) out.push(cur)
  return out
}

function dateFor(e: RawEntry, now: Date): { iso: string; precision: 'day' | 'month' } | null {
  const own = parseLooseDate(e.heading.replace(/\{%.*?%\}/g, ''))
  let ctxYear: number | undefined
  let ancestorDate: LooseDate | null = null
  for (const a of e.ancestors) {
    const ld = parseLooseDate(a)
    if (ld) {
      ancestorDate ??= ld
      if (ld.y && !ctxYear) ctxYear = ld.y
    }
  }
  if (own) return resolveDate(own, ctxYear, now)
  // date on one of the first body lines (code.claude.com style: "**2.1.337**\n\nDecember 4, 2026")
  for (const l of e.body.filter((x) => x.trim()).slice(0, 2)) {
    if (l.trim().length > 40) continue // a date line, not a bullet that mentions a date
    const ld = parseLooseDate(l)
    if (ld && ld.d) return resolveDate(ld, ctxYear, now)
  }
  if (ancestorDate) return resolveDate(ancestorDate, ctxYear, now)
  return null
}

export function parseMarkdown(md: string, source: Source, now = new Date()): Item[] {
  const pageUrl = source.htmlUrl ?? source.url
  const entries = splitEntries(md, source)
  const isVersioned = source.method === 'md-changelog'
  const items: Item[] = []
  for (const e of entries) {
    const bodyRaw = e.body.join('\n').trim()
    const d = dateFor(e, now)
    const explicitId = e.heading.match(/\{%\s*id="([^"]+)"/)?.[1]
    const headingClean = e.heading.replace(/\{%.*?%\}/g, '').trim()
    let title: string
    let version: string | undefined
    if (isVersioned) {
      const inBracket = headingClean.match(/\[([^\]]+)\]/)?.[1] ?? headingClean
      const vm = inBracket.match(VERSION)
      if (!vm) continue // "Unreleased" and friends
      version = vm[1]
      title = `${source.product ?? source.name} ${version}`
    } else {
      const headingIsDate = !!parseLooseDate(headingClean) && mdToText(headingClean).replace(/[\d,]/g, '').trim().split(/\s+/).length <= 1
      if (!headingIsDate) title = mdToText(headingClean)
      else {
        const firstPara = bodyRaw
          .split(/\n\s*\n/)
          .map(mdToText)
          .find((p) => p.length > 25 && !p.includes(' · '))
        title = (firstPara ?? mdToText(headingClean)).replace(/^[-*]\s*/, '')
        const cut = title.search(/(?<=[a-z0-9)`])\.\s/)
        if (cut > 30) title = title.slice(0, cut + 1)
        if (title.length > 160) title = title.slice(0, 157) + '...'
      }
    }
    const anchor = explicitId ?? (isVersioned ? ghSlug(mdToText(headingClean)) : slugify(headingClean))
    const url = `${pageUrl}#${anchor}`
    const bodyText = mdToText(bodyRaw)
    items.push({
      id: '', // filled below
      sourceId: source.id,
      title,
      url,
      canonicalUrl: canonicalUrl(pageUrl) + '#' + anchor, // keep fragment: one page, many entries
      published: d?.iso ?? null,
      datePrecision: d?.precision ?? null,
      contentText: bodyText,
      inlineIsPrimary: true,
      links: extractLinks(bodyRaw, pageUrl).slice(0, 200),
      product: source.product,
      version,
      contentHash: sha1(bodyText).slice(0, 12),
      _headingIsTitle: !isVersioned && title === mdToText(headingClean),
      _anchor: explicitId,
    } as Item & { _headingIsTitle?: boolean; _anchor?: string })
  }
  // Identity: version > the entry's explicit anchor ({% id="..." %}) > (month + heading title,
  // kept across heading edits by the fetch stage through the body hash) > (date + ordinal
  // counted from the bottom).
  // Counting from the bottom keeps ids stable when new entries are added on top of the same date.
  const byDate = new Map<string, number>()
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as Item & { _headingIsTitle?: boolean; _anchor?: string; idFrom?: string }
    const day = (it.published ?? 'nodate').slice(0, 10)
    if (it.version) it.id = `${source.id}:v${it.version}`
    else if (it._anchor) {
      it.id = `${source.id}:#${it._anchor}`
      it.idFrom = 'anchor'
    }
    else if (it._headingIsTitle) {
      it.id = `${source.id}:${day.slice(0, 7)}:${slugify(it.title)}`
      it.idFrom = 'heading'
    }
    else {
      const n = byDate.get(day) ?? 0
      byDate.set(day, n + 1)
      it.id = `${source.id}:${day}:${n}`
    }
    delete it._headingIsTitle
    delete it._anchor
  }
  return items
}
