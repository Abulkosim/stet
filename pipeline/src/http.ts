import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { HttpInfo } from './types.ts'
import { Limiter, sha1, sleep } from './util.ts'
import { paths } from './config.ts'

// Lifted from spikes/feeds/src/http.ts. Generic UA, no personal details.
export const UA = 'stet/0.1'
const CACHE_DIR = paths.cache
const BODY_DIR = join(CACHE_DIR, 'bodies')
const META_FILE = join(CACHE_DIR, 'http-meta.json')
mkdirSync(BODY_DIR, { recursive: true })

type Meta = Record<string, { etag?: string | null; lastModified?: string | null; savedAt: string }>
let meta: Meta = existsSync(META_FILE) ? JSON.parse(readFileSync(META_FILE, 'utf8')) : {}
export const saveMeta = () => writeFileSync(META_FILE, JSON.stringify(meta, null, 1))

// Counters for the run line: requests sent and how many were answered 304.
export const httpStats = { requests: 0, notModified: 0, failed: 0 }

// <= 6 in flight overall, <= 2 per host
export const limiter = new Limiter(6, 2)

export interface Fetched extends HttpInfo {
  body: string
}

function authFor(url: string): Record<string, string> {
  // Token only ever goes to api.github.com, comes from env, never logged or stored.
  if (new URL(url).hostname === 'api.github.com' && process.env.GH_TOKEN) {
    return { authorization: `Bearer ${process.env.GH_TOKEN}`, 'x-github-api-version': '2022-11-28' }
  }
  return {}
}

export async function fetchText(
  url: string,
  opts: { conditional?: boolean; accept?: string; timeoutMs?: number; validators?: { etag?: string | null; lastModified?: string | null } } = {},
): Promise<Fetched> {
  const host = new URL(url).hostname
  return limiter.run(host, async () => {
    const t0 = performance.now()
    const headers: Record<string, string> = {
      'user-agent': UA,
      accept: opts.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...authFor(url),
    }
    const v = opts.validators ?? (opts.conditional ? meta[url] : undefined)
    const bodyFile = join(BODY_DIR, sha1(url))
    const canUseCache = !opts.validators && opts.conditional && existsSync(bodyFile)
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
        const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(opts.timeoutMs ?? 30000) })
        if (res.status === 304) httpStats.notModified++
        const info: HttpInfo = {
          status: res.status,
          ms: 0,
          finalUrl: res.url,
          bytes: 0,
          attempts,
          sentValidators,
          etag: res.headers.get('etag'),
          lastModified: res.headers.get('last-modified'),
          contentType: res.headers.get('content-type'),
          rateLimit: res.headers.get('x-ratelimit-limit')
            ? {
                limit: +res.headers.get('x-ratelimit-limit')!,
                remaining: +res.headers.get('x-ratelimit-remaining')!,
                used: +(res.headers.get('x-ratelimit-used') ?? 0),
                resource: res.headers.get('x-ratelimit-resource') ?? '',
              }
            : null,
        }
        if ((res.status >= 500 || res.status === 429) && attempts < 3) {
          const ra = Math.min(Number(res.headers.get('retry-after') ?? 2), 10)
          await res.body?.cancel()
          lastErr = `HTTP ${res.status}`
          await sleep(ra * 1000)
          continue
        }
        if (res.status === 304 && canUseCache) {
          const body = readFileSync(bodyFile, 'utf8')
          return { ...info, notModified: true, body, bytes: 0, ms: Math.round(performance.now() - t0) }
        }
        const body = await res.text()
        if (opts.conditional && res.ok && !opts.validators) {
          if (info.etag || info.lastModified) {
            meta[url] = { etag: info.etag, lastModified: info.lastModified, savedAt: new Date().toISOString() }
            writeFileSync(bodyFile, body)
          }
        }
        return { ...info, body, bytes: Buffer.byteLength(body), ms: Math.round(performance.now() - t0) }
      } catch (e: any) {
        lastErr = e?.cause?.code ?? e?.name ?? String(e)
        if (attempts < 3) await sleep(2000 * attempts)
      }
    }
    httpStats.failed++
    return { status: 0, ms: Math.round(performance.now() - t0), finalUrl: url, bytes: 0, attempts, error: lastErr, body: '', sentValidators }
  })
}

// Immediately re-request with the validators we just got: does the server answer 304?
export async function probeConditional(url: string, first: HttpInfo, accept?: string): Promise<'not-modified-304' | 'full-200' | 'no-validators' | 'error'> {
  if (first.notModified) return 'not-modified-304'
  if (!first.etag && !first.lastModified) return 'no-validators'
  const r = await fetchText(url, { accept, validators: { etag: first.etag, lastModified: first.lastModified } })
  if (r.status === 304) return 'not-modified-304'
  if (r.status >= 200 && r.status < 300) return 'full-200'
  return 'error'
}

export function blockedReason(status: number, body: string): string | null {
  const head = body.slice(0, 4000)
  if (/<title>(Just a moment|Attention Required)/i.test(head) || /cf-chl|challenge-platform/i.test(head)) return `cloudflare-challenge (HTTP ${status})`
  if (status === 403) return 'HTTP 403'
  if (status === 401) return 'HTTP 401'
  if (status === 429) return 'HTTP 429 rate limited'
  if (status === 0) return 'network error'
  if (status >= 400) return `HTTP ${status}`
  return null
}
