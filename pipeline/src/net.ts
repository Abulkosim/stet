// The one way the pipeline talks to the network. Every request and every redirect hop:
// - http or https only
// - global unicast addresses only. The host is resolved and every address is classified from its
//   parsed bytes against the IANA special-purpose registries for IPv4 and IPv6: loopback,
//   private, shared, link-local, unique-local, documentation (192.0.2/24, 2001:db8::/32,
//   3fff::/20), benchmarking, translation (64:ff9b::/96, 64:ff9b:1::/48), 6to4 (2002::/16),
//   Teredo and the rest of 2001::/23, SRv6 SIDs (5f00::/16), multicast and reserved space are
//   refused. An IPv4-mapped address (::ffff:a.b.c.d) is judged as its IPv4 address; every other
//   form that embeds an IPv4 address is outside global unicast and refused. The check runs inside
//   the socket's own DNS lookup, so the address that is checked is the address connected to.
// - a redirect limit, followed by hand so each hop is checked; a redirect response is destroyed
//   as soon as its headers are read
// - one deadline and one byte budget for the whole chain; bytes are counted while the body
//   streams in, after decompression and before any decoding
// Credentials are never added here. A caller passes them with the exact URLs they may go to;
// they go with a hop only when that hop's URL is one of them, and once a hop is not, they are
// dropped for the rest of the chain.
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'
import zlib from 'node:zlib'

export class NetError extends Error {
  code: string
  constructor(code: string, message = code) {
    super(message)
    this.code = code
  }
}

// ---------- address classification, by bytes ----------

/** The bytes of an IP address (4 or 16), or null when it is not one. A zone id is refused. */
export function ipBytes(ip: string): Uint8Array | null {
  const fam = net.isIP(ip)
  if (fam === 4) return Uint8Array.from(ip.split('.').map(Number))
  if (fam !== 6 || ip.includes('%')) return null
  let s = ip.toLowerCase()
  let tail: number[] = []
  const v4 = s.match(/:(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    tail = v4[1].split('.').map(Number)
    s = s.slice(0, -v4[1].length) + '0:0' // two placeholder groups, replaced below
  }
  const [head, rest] = s.split('::') as [string, string | undefined]
  const hs = head ? head.split(':') : []
  const rs = rest !== undefined && rest !== '' ? rest.split(':') : []
  const fill = rest === undefined ? 0 : 8 - hs.length - rs.length
  const groups = [...hs, ...Array(Math.max(0, fill)).fill('0'), ...rs]
  if (groups.length !== 8) return null
  const out = new Uint8Array(16)
  groups.forEach((g, i) => {
    const n = parseInt(g || '0', 16)
    out[i * 2] = n >> 8
    out[i * 2 + 1] = n & 255
  })
  if (tail.length) out.set(tail, 12)
  return out
}

type Range = [Uint8Array, number]
const range = (cidr: string): Range => {
  const [a, p] = cidr.split('/')
  return [ipBytes(a)!, Number(p)]
}
function inRange(b: Uint8Array, [base, bits]: Range): boolean {
  if (b.length !== base.length) return false
  for (let i = 0; i < bits; i++) {
    const m = 0x80 >> (i % 8)
    if ((b[i >> 3] & m) !== (base[i >> 3] & m)) return false
  }
  return true
}

// IANA IPv4 Special-Purpose Address Registry, plus multicast and the reserved block.
const V4_DENY = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24', '192.52.193.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '192.175.48.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  '255.255.255.255/32',
].map(range)
// IPv6: only global unicast (2000::/3) is allowed, minus the special-purpose blocks inside it.
const V6_GLOBAL = range('2000::/3')
const V6_DENY = ['2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20'].map(range)
const V6_MAPPED = range('::ffff:0:0/96')

/** Is this IP address one the pipeline may connect to? */
export function isPublicAddress(ip: string): boolean {
  const b = ipBytes(ip)
  if (!b) return false
  if (b.length === 4) return !V4_DENY.some((r) => inRange(b, r))
  if (inRange(b, V6_MAPPED)) return isPublicAddress(Array.from(b.slice(12)).join('.'))
  return inRange(b, V6_GLOBAL) && !V6_DENY.some((r) => inRange(b, r))
}

// Tests may point the pipeline at a server on 127.0.0.1. Nothing outside test code sets this.
export const testHooks = { allowLoopback: false }
const allowed = (ip: string) => isPublicAddress(ip) || (testHooks.allowLoopback && (ip === '127.0.0.1' || ip === '::1'))

export function safeLookup(hostname: string, options: any, cb: any) {
  dns.lookup(hostname, { all: true, family: options?.family ?? 0, hints: options?.hints }, (err, addrs) => {
    if (err) return cb(err)
    const list = addrs as dns.LookupAddress[]
    if (!list.length) return cb(new NetError('dns-empty'))
    const bad = list.find((a) => !allowed(a.address))
    if (bad) return cb(new NetError('blocked-address', `refused non-public address for ${hostname}`))
    if (options?.all) return cb(null, list)
    cb(null, list[0].address, list[0].family)
  })
}

export interface GetOptions {
  headers?: Record<string, string>
  credentials?: Record<string, string> // sent only to a hop whose URL is in credentialUrls
  credentialUrls?: string[] // the exact https URLs the credentials may go to
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
  /** A redirect hop not to follow: the answer stops there, with that hop as finalUrl and no body (a page that redirects to a post or a video is read by that reader, never fetched as a page). */
  stopAt?: (u: URL) => boolean
}

export interface GetResult {
  status: number
  headers: Record<string, string>
  finalUrl: string
  body: Buffer
  redirects: number
}

export function checkUrl(raw: string): URL {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new NetError('bad-url')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new NetError('bad-scheme', `refused scheme ${u.protocol}`)
  if (u.username || u.password) throw new NetError('bad-url', 'credentials in URL')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && !allowed(host)) throw new NetError('blocked-address', `refused non-public address ${host}`)
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new NetError('blocked-address', `refused local name ${host}`)
  return u
}

function once(u: URL, headers: Record<string, string>, deadline: number, budget: number): Promise<{ status: number; headers: Record<string, string>; body: Buffer | null; location: string | null }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http
    const left = deadline - Date.now()
    if (left <= 0) return reject(new NetError('timeout'))
    const req = mod.request(u, { method: 'GET', headers: { 'accept-encoding': 'gzip, deflate, br', ...headers }, lookup: safeLookup as any, timeout: left, agent: false })
    let settled = false
    const timer = setTimeout(() => {
      fail(new NetError('timeout'))
      req.destroy()
    }, left)
    const fail = (e: any) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(e instanceof NetError ? e : new NetError(e?.code ?? 'network', String(e?.message ?? e)))
    }
    const done = (v: { status: number; headers: Record<string, string>; body: Buffer | null; location: string | null }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(v)
    }
    req.on('timeout', () => {
      fail(new NetError('timeout'))
      req.destroy()
    })
    req.on('error', fail)
    req.on('response', (res) => {
      const h: Record<string, string> = {}
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h[k] = Array.isArray(v) ? v.join(', ') : String(v)
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && status !== 304 && h.location) {
        // the redirect's body is never read: the response and its socket go now, before the
        // next hop starts, so nothing of it keeps arriving outside the deadline and the budget
        res.destroy()
        req.destroy()
        return done({ status, headers: h, body: null, location: h.location })
      }
      // a status that carries no body (304, 204, 1xx) is never decoded, whatever its headers say:
      // a gzip label on an empty 304 would otherwise fail as a truncated stream
      if (status === 304 || status === 204 || (status >= 100 && status < 200)) {
        res.on('error', fail)
        res.on('end', () => done({ status, headers: h, body: Buffer.alloc(0), location: null }))
        res.resume()
        return
      }
      const enc = (h['content-encoding'] ?? '').toLowerCase().trim()
      let stream: NodeJS.ReadableStream = res
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip())
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate())
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress())
      const chunks: Buffer[] = []
      let n = 0
      stream.on('data', (c: Buffer) => {
        n += c.length
        if (n > budget) {
          fail(new NetError('too-large', `body over the byte budget`))
          ;(stream as any).destroy?.()
          res.destroy()
          req.destroy()
          return
        }
        chunks.push(c)
      })
      stream.on('error', fail)
      res.on('error', fail)
      res.on('aborted', () => fail(new NetError('network', 'response aborted')))
      stream.on('end', () => {
        if (n > budget) return fail(new NetError('too-large', `body over the byte budget`))
        done({ status, headers: h, body: Buffer.concat(chunks), location: null })
      })
    })
    req.end()
  })
}

/** Do credentials go with this hop? Only to an exact allowed https URL. */
export function credentialsAllowed(hop: URL, allowed: Set<string>): boolean {
  return hop.protocol === 'https:' && allowed.has(hop.toString())
}

/** GET a URL under the rules above. Throws NetError with a fixed code. */
export async function safeGet(url: string, o: GetOptions = {}): Promise<GetResult> {
  const deadline = Date.now() + (o.timeoutMs ?? 30000)
  let budget = o.maxBytes ?? 6_000_000
  const maxRedirects = o.maxRedirects ?? 5
  let u = checkUrl(url)
  const allowed = new Set((o.credentialUrls ?? []).map((x) => new URL(x).toString()))
  let creds = o.credentials
  for (let hop = 0; ; hop++) {
    // credentials only to an exact configured https endpoint; once a hop is not one, never again
    if (creds && !credentialsAllowed(u, allowed)) creds = undefined
    const r = await once(u, { ...(o.headers ?? {}), ...(creds ?? {}) }, deadline, budget)
    if (r.location === null) return { status: r.status, headers: r.headers, finalUrl: u.toString(), body: r.body ?? Buffer.alloc(0), redirects: hop }
    budget -= r.body?.length ?? 0
    if (hop >= maxRedirects) throw new NetError('too-many-redirects')
    let next: URL
    try {
      next = new URL(r.location, u)
    } catch {
      throw new NetError('bad-redirect')
    }
    u = checkUrl(next.toString())
    if (o.stopAt?.(u)) return { status: r.status, headers: r.headers, finalUrl: u.toString(), body: Buffer.alloc(0), redirects: hop + 1 }
  }
}
