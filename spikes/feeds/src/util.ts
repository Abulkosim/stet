import { createHash } from 'node:crypto'

export const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')

export function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[`*_[\]()]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
}

// ---------- URL canonicalisation (merge key #1) ----------
const TRACKING = /^(utm_\w+|ref|ref_src|source|fbclid|gclid|mc_cid|mc_eid|s|si|_hsenc|_hsmi|trk)$/i
export function canonicalUrl(raw: string, base?: string): string {
  let u: URL
  try {
    u = new URL(raw.trim(), base)
  } catch {
    return raw
  }
  u.protocol = 'https:'
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^blog\.github\.com$/, 'github.blog')
  u.hash = ''
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
  u.searchParams.sort()
  let p = u.pathname.replace(/\/(index\.html?|amp)$/i, '/').replace(/\/+$/, '')
  if (p === '') p = '/'
  u.pathname = p
  return u.toString().replace(/\?$/, '')
}

// Links found in HTML or markdown, absolute, deduped.
export function extractLinks(content: string, base?: string): string[] {
  const out = new Set<string>()
  const re = /href="([^"]+)"|\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)|(?<![("=])\bhttps?:\/\/[^\s<>"')\]]+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content))) {
    const raw = decodeEntities(m[1] ?? m[2] ?? m[0])
    if (raw.startsWith('#') || raw.startsWith('mailto:')) continue
    if (/\.(svg|png|jpe?g|gif|webp|ico|css|js|woff2?)(\?|#|$)/i.test(raw)) continue // assets are not citations
    try {
      const abs = new URL(raw, base).toString()
      if (abs.startsWith('http')) out.add(abs)
    } catch {}
  }
  return [...out]
}

// ---------- Loose date parsing for changelog headings ----------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const monIdx = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase())

export interface LooseDate {
  y?: number
  m: number // 0-based
  d?: number
}

export function parseLooseDate(text: string): LooseDate | null {
  const t = text.replace(/[*_`]/g, ' ')
  let m = t.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/)
  if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3] }
  m = t.match(new RegExp(`\\b${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, 'i'))
  if (m) return { y: +m[3], m: monIdx(m[1]), d: +m[2] }
  m = t.match(new RegExp(`\\b(\\d{1,2})\\s+${MON}\\.?,?\\s+(20\\d\\d)\\b`, 'i'))
  if (m) return { y: +m[3], m: monIdx(m[2]), d: +m[1] }
  m = t.match(new RegExp(`^\\s*${MON}\\.?,?\\s+(20\\d\\d)\\s*$`, 'i'))
  if (m) return { y: +m[2], m: monIdx(m[1]) }
  m = t.match(new RegExp(`^\\s*${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*$`, 'i'))
  if (m) return { m: monIdx(m[1]), d: +m[2] }
  m = t.match(new RegExp(`^\\s*${MON}\\s*$`, 'i'))
  if (m) return { m: monIdx(m[1]) }
  return null
}

// Fill a missing year: use context year, else the latest year that is not in the future.
export function resolveDate(ld: LooseDate, ctxYear: number | undefined, now = new Date()): { iso: string; precision: 'day' | 'month' } {
  let y = ld.y ?? ctxYear
  if (y === undefined) {
    y = now.getUTCFullYear()
    if (Date.UTC(y, ld.m, ld.d ?? 1) > now.getTime() + 86400e3) y -= 1
  }
  const iso = new Date(Date.UTC(y, ld.m, ld.d ?? 1)).toISOString()
  return { iso, precision: ld.d ? 'day' : 'month' }
}

export function toIso(s: string | undefined | null): string | null {
  if (!s) return null
  const d = new Date(s)
  return isNaN(d.getTime()) ? null : d.toISOString()
}

// ---------- tiny concurrency limiter: global cap + per-host cap ----------
export class Limiter {
  private active = 0
  private perHost = new Map<string, number>()
  private waiting: Array<{ host: string; go: () => void }> = []
  private max: number
  private maxPerHost: number
  constructor(max: number, maxPerHost: number) {
    this.max = max
    this.maxPerHost = maxPerHost
  }
  private canStart(host: string) {
    return this.active < this.max && (this.perHost.get(host) ?? 0) < this.maxPerHost
  }
  private take(host: string) {
    this.active++
    this.perHost.set(host, (this.perHost.get(host) ?? 0) + 1)
  }
  async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
    if (this.canStart(host)) this.take(host)
    else await new Promise<void>((go) => this.waiting.push({ host, go }))
    try {
      return await fn()
    } finally {
      this.active--
      this.perHost.set(host, (this.perHost.get(host) ?? 1) - 1)
      for (let i = 0; i < this.waiting.length; ) {
        const w = this.waiting[i]
        if (this.canStart(w.host)) {
          this.waiting.splice(i, 1)
          this.take(w.host)
          w.go()
        } else i++
      }
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
