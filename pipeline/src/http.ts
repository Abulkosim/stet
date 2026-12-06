import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { HttpInfo } from './types.ts'
import { Limiter, sha1, sleep, writeAtomic } from './util.ts'
import { paths, loadSources } from './config.ts'
import { safeGet, NetError } from './net.ts'

// Lifted from spikes/feeds/src/http.ts. Generic UA, no personal details. Every request goes
// through net.ts (public addresses only, redirect limit, streamed byte cap).
export const UA = 'stet/0.1'
const CACHE_DIR = paths.cache
const BODY_DIR = join(CACHE_DIR, 'bodies')
const META_FILE = join(CACHE_DIR, 'http-meta.json')
mkdirSync(BODY_DIR, { recursive: true })

type Meta = Record<string, { etag?: string | null; lastModified?: string | null; savedAt: string }>
let meta: Meta | null = null
/** Cache metadata, read on first use. A missing or damaged file is an empty cache, never an error. */
export function loadMeta(): Meta {
  if (meta) return meta
  meta = {}
  try {
    if (existsSync(META_FILE)) {
      const m = JSON.parse(readFileSync(META_FILE, 'utf8'))
      if (m && typeof m === 'object' && !Array.isArray(m)) meta = m
    }
  } catch {
    meta = {}
  }
  return meta!
}
export const saveMeta = () => writeAtomic(META_FILE, JSON.stringify(loadMeta(), null, 1))

// Counters for the run line: requests sent and how many were answered 304.
export const httpStats = { requests: 0, notModified: 0, failed: 0 }

// <= 6 in flight overall, <= 2 per host
export const limiter = new Limiter(6, 2)

export interface Fetched extends HttpInfo {
  body: string
}

export const SOURCE_MAX_BYTES = 16_000_000 // a whole changelog feed (the Codex one is about 5 MB)
export const ARTICLE_MAX_BYTES = 6_000_000

/** The exact URLs a GitHub token may go to: each configured releases endpoint and its /latest. */
export function releaseEndpoints(): string[] {
  const out: string[] = []
  try {
    for (const s of loadSources()) {
      if (s.method !== 'github-api') continue
      out.push(new URL(s.url).toString(), new URL(latestReleaseUrl(s.url)).toString())
    }
  } catch {}
  return out
}
export const latestReleaseUrl = (u: string) => u.replace(/\/releases(\?.*)?$/, '/releases/latest')

/**
 * GitHub credentials, only for an exact configured release endpoint on https://api.github.com,
 * from the environment, never logged or stored. Article fetches never call this. net.ts keeps
 * them off every redirect hop that is not one of those endpoints.
 */
export function githubCredentials(url: string, endpoints: string[] = releaseEndpoints()): { credentials: Record<string, string>; credentialUrls: string[] } | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:' || u.hostname !== 'api.github.com' || !process.env.GH_TOKEN) return undefined
  const allowed = endpoints.filter((e) => e.startsWith('https://api.github.com/'))
  if (!allowed.includes(u.toString())) return undefined
  return { credentials: { authorization: `Bearer ${process.env.GH_TOKEN}`, 'x-github-api-version': '2022-11-28' }, credentialUrls: allowed }
}

export async function fetchText(
  url: string,
  opts: {
    conditional?: boolean
    accept?: string
    timeoutMs?: number
    maxBytes?: number
    auth?: { credentials: Record<string, string>; credentialUrls: string[] }
    validators?: { etag?: string | null; lastModified?: string | null }
    cacheBody?: (body: string) => string | null // what of the body may be written to the cache (null: nothing)
    stopAt?: (u: URL) => boolean // a redirect hop not followed (net.ts)
  } = {},
): Promise<Fetched> {
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {}
  return limiter.run(host, async () => {
    const t0 = performance.now()
    const headers: Record<string, string> = {
      'user-agent': UA,
      accept: opts.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    }
    const m = loadMeta()
    const v = opts.validators ?? (opts.conditional ? m[url] : undefined)
    const bodyFile = join(BODY_DIR, sha1(url))
    let canUseCache = !opts.validators && opts.conditional && existsSync(bodyFile)
    let sentValidators = false
    if (v && (canUseCache || opts.validators)) {
      if (v.etag) headers['if-none-match'] = v.etag
      if (v.lastModified) headers['if-modified-since'] = v.lastModified
      sentValidators = !!(v.etag || v.lastModified)
    }
    let attempts = 0
    let lastErr = ''
    while (attempts < 3) {
      attempts++
      try {
        httpStats.requests++
        const res = await safeGet(url, { headers, credentials: opts.auth?.credentials, credentialUrls: opts.auth?.credentialUrls, timeoutMs: opts.timeoutMs ?? 30000, maxBytes: opts.maxBytes ?? ARTICLE_MAX_BYTES, stopAt: opts.stopAt })
        if (res.status === 304) httpStats.notModified++
        const hd = res.headers
        const info: HttpInfo = {
          status: res.status,
          ms: 0,
          finalUrl: res.finalUrl,
          bytes: 0,
          attempts,
          sentValidators,
          etag: hd['etag'] ?? null,
          lastModified: hd['last-modified'] ?? null,
          contentType: hd['content-type'] ?? null,
          rateLimit: hd['x-ratelimit-limit']
            ? { limit: +hd['x-ratelimit-limit'], remaining: +(hd['x-ratelimit-remaining'] ?? 0), used: +(hd['x-ratelimit-used'] ?? 0), resource: hd['x-ratelimit-resource'] ?? '' }
            : null,
        }
        if ((res.status >= 500 || res.status === 429) && attempts < 3) {
          const ra = Math.min(Number(hd['retry-after'] ?? 2) || 2, 10)
          lastErr = `HTTP ${res.status}`
          await sleep(ra * 1000)
          continue
        }
        if (res.status === 304 && canUseCache) {
          let body = ''
          try {
            body = readFileSync(bodyFile, 'utf8')
            // a body cached before the cache filter existed is filtered now
            if (opts.cacheBody) {
              const keep = opts.cacheBody(body)
              if (keep !== body) {
                if (keep === null) throw new Error('not cacheable')
                writeAtomic(bodyFile, keep)
                body = keep
              }
            }
          } catch {
            // cached body gone: a miss; ask again without validators
            delete m[url]
            delete headers['if-none-match']
            delete headers['if-modified-since']
            canUseCache = false
            continue
          }
          return { ...info, notModified: true, body, bytes: 0, ms: Math.round(performance.now() - t0) }
        }
        const body = res.body.toString('utf8')
        if (opts.conditional && res.status >= 200 && res.status < 300 && !opts.validators) {
          const keep = info.etag || info.lastModified ? (opts.cacheBody ? opts.cacheBody(body) : body) : null
          if (keep !== null) {
            writeAtomic(bodyFile, keep)
            m[url] = { etag: info.etag, lastModified: info.lastModified, savedAt: new Date().toISOString() }
          }
        }
        return { ...info, body, bytes: res.body.length, ms: Math.round(performance.now() - t0) }
      } catch (e: any) {
        lastErr = e instanceof NetError ? e.code : (e?.code ?? e?.name ?? 'network')
        // refusals are final: retrying a blocked address or an oversized body changes nothing
        if (e instanceof NetError && ['blocked-address', 'bad-scheme', 'bad-url', 'too-large', 'too-many-redirects', 'bad-redirect'].includes(e.code)) break
        if (attempts < 3) await sleep(2000 * attempts)
      }
    }
    httpStats.failed++
    return { status: 0, ms: Math.round(performance.now() - t0), finalUrl: url, bytes: 0, attempts, error: lastErr, body: '', sentValidators }
  })
}

// Immediately re-request with the validators we just got: does the server answer 304?
export async function probeConditional(url: string, first: HttpInfo, accept?: string, auth?: { credentials: Record<string, string>; credentialUrls: string[] }): Promise<'not-modified-304' | 'full-200' | 'no-validators' | 'error'> {
  if (first.notModified) return 'not-modified-304'
  if (!first.etag && !first.lastModified) return 'no-validators'
  const r = await fetchText(url, { accept, auth, validators: { etag: first.etag, lastModified: first.lastModified } })
  if (r.status === 304) return 'not-modified-304'
  if (r.status >= 200 && r.status < 300) return 'full-200'
  return 'error'
}

export function blockedReason(status: number, body: string, error?: string): string | null {
  const head = body.slice(0, 4000)
  if (/<title>(Just a moment|Attention Required)/i.test(head) || /cf-chl|challenge-platform/i.test(head)) return `cloudflare-challenge (HTTP ${status})`
  if (status === 403) return 'HTTP 403'
  if (status === 401) return 'HTTP 401'
  if (status === 429) return 'HTTP 429 rate limited'
  if (status === 0) return error ? `network error (${error})` : 'network error'
  if (status >= 400) return `HTTP ${status}`
  return null
}
