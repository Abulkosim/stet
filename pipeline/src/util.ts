import { createHash, randomBytes } from 'node:crypto'
import { writeFileSync, renameSync, mkdirSync, openSync, fsyncSync, closeSync, writeSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'

export const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')

/** Write a file so a reader sees the old content or the new, never a part. */
export function writeAtomic(file: string, content: string) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(tmp, content)
  renameSync(tmp, file)
}

/** The filesystem calls writeDurable makes, so a test can stub a short write or a failed sync. */
export interface DurableIo {
  writeSync: (fd: number, buf: Buffer, offset: number, length: number) => number
  fsyncSync: (fd: number) => void
  syncDir?: (dir: string) => void
}
const realIo: DurableIo = { writeSync: (fd, b, o, l) => writeSync(fd, b, o, l), fsyncSync: (fd) => fsyncSync(fd) }

/**
 * writeAtomic, and durable: every byte is written and on disk before the rename, and the rename
 * (and any directory this call created) is on disk before this returns. A short write, a failed
 * write or a failed sync throws before the rename, so the old file stays whole. For files a reader
 * relies on after a crash (the edition, its provenance, the manifest).
 */
export function writeDurable(file: string, content: string | Buffer, io: DurableIo = realIo) {
  const dir = dirname(file)
  const created = mkdirSync(dir, { recursive: true }) // the first directory this call made, if any
  const sync = io.syncDir ?? syncDir
  const buf = typeof content === 'string' ? Buffer.from(content) : content
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  const fd = openSync(tmp, 'w')
  try {
    let off = 0
    while (off < buf.length) {
      const n = io.writeSync(fd, buf, off, buf.length - off)
      if (!(n > 0)) throw Object.assign(new Error(`short write: ${off} of ${buf.length} bytes written to ${tmp}`), { code: 'ESHORTWRITE' })
      off += n
    }
    io.fsyncSync(fd)
  } catch (e) {
    try {
      closeSync(fd)
    } catch {}
    try {
      unlinkSync(tmp)
    } catch {}
    throw e
  }
  closeSync(fd)
  renameSync(tmp, file)
  sync(dir)
  // each directory this call created is an entry in its parent: sync the parents too, outermost first
  if (created) {
    const chain: string[] = []
    for (let d = dir; d.length >= created.length; d = dirname(d)) chain.unshift(d)
    for (const d of chain) sync(dirname(d))
  }
}
/** fsync a directory, so a rename or a new entry in it is on disk. Errors propagate. */
export function syncDir(dir: string) {
  const d = openSync(dir, 'r')
  try {
    fsyncSync(d)
  } finally {
    closeSync(d)
  }
}

/** A release identifier as it may reach a prompt or a page: a version or tag, nothing else. */
export function isReleaseId(v: unknown): v is string {
  return typeof v === 'string' && /^@?[0-9A-Za-z][0-9A-Za-z._+@\/-]{0,79}$/.test(v) && !/\.\./.test(v)
}

export function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string' || /\s/.test(v)) return false
  try {
    const u = new URL(v)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.')
  } catch {
    return false
  }
}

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

/** A numeric character reference decoded only when it names a character; else left as written. */
function codePoint(n: number, raw: string): string {
  if (!Number.isInteger(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return raw
  return String.fromCodePoint(n)
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d{1,8});/g, (m, n) => codePoint(Number(n), m))
    .replace(/&#x([0-9a-f]{1,8});/gi, (m, n) => codePoint(parseInt(n, 16), m))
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

// ---------- public permalinks ----------
// A feed can hand us a link made for one subscriber (?subscriber=alice, ?email=..., ?token=...).
// At ingestion every item URL becomes a public permalink: only query parameters that identify
// the page itself are kept; tracking and account parameters are dropped. This permalink is the
// item's URL everywhere after: lookups, prompts, the edition.
const IDENTITY_PARAMS = new Set(['id', 'p', 'v', 'page_id', 'story_id', 'item', 'article', 'post', 'slug', 'list', 'tab'])
export function permalink(raw: string, base?: string): string | null {
  let u: URL
  try {
    u = new URL(String(raw ?? '').trim(), base)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  u.username = ''
  u.password = ''
  for (const k of [...u.searchParams.keys()]) if (!IDENTITY_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k)
  if (u.hash && !isEntryAnchor(u.hash)) u.hash = ''
  return u.toString().replace(/\?$/, '').replace(/#$/, '')
}

/**
 * A fragment that names a public entry of a page: a heading slug or a version ("#v1-2-3",
 * "#december-4-2026"). Anything with "=" or "&", or a long run that looks like a key or token,
 * is not one and is dropped.
 */
export function isEntryAnchor(hash: string): boolean {
  const h = hash.replace(/^#/, '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(h)) return false
  // a token: a long run without separators that mixes letters and digits
  return !h.split(/[-_.]/).some((part) => part.length >= 20 && /\d/.test(part) && /[A-Za-z]/.test(part))
}

// ---------- URL canonicalisation (merge key #1) ----------
const TRACKING = /^(utm_\w+|ref|ref_src|source|fbclid|gclid|mc_cid|mc_eid|s|si|_hsenc|_hsmi|trk)$/i
/** Canonical form for comparing URLs. The #fragment is dropped unless keepFragment is set. */
export function canonicalUrl(raw: string, base?: string, keepFragment = false): string {
  let u: URL
  try {
    u = new URL(String(raw ?? '').trim(), base)
  } catch {
    return String(raw ?? '')
  }
  u.protocol = 'https:'
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^blog\.github\.com$/, 'github.blog')
  // a post on X has one form, whatever the host, handle, case or trailing /photo/1 of the link
  const post = /^(?:x\.com|twitter\.com|mobile\.twitter\.com|mobile\.x\.com)$/.test(u.hostname) ? u.pathname.match(/^\/(?:[A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d{5,25})(?:\/|$)/) : null
  if (post) return `https://x.com/i/status/${post[1]}`
  // a YouTube video has one form too: watch, youtu.be, shorts, live, embed
  const yh = u.hostname.replace(/^(m|music)\./, '')
  const vid = yh === 'youtu.be' ? u.pathname.slice(1).split('/')[0] : yh === 'youtube.com' || yh === 'youtube-nocookie.com' ? (u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]+)/)?.[1]) : null
  if (vid && /^[\w-]{6,20}$/.test(vid)) return `https://youtube.com/watch?v=${vid}`
  if (!keepFragment || u.hash === '#') u.hash = ''
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
  u.searchParams.sort()
  let p = u.pathname.replace(/\/{2,}/g, '/').replace(/\/(index\.html?|amp)$/i, '/').replace(/\/+$/, '')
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
