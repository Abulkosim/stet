// The one way the pipeline talks to the network. Every request and every redirect hop:
// - http or https only
// - public addresses only: the host is resolved and loopback, private, link-local, unique-local,
//   carrier-grade NAT, documentation, multicast and cloud-metadata ranges are refused, for IPv4
//   and IPv6. The check runs inside the socket's own DNS lookup, so the address that is checked
//   is the address that is connected to (no second resolution in between).
// - a redirect limit, followed by hand so each hop is checked
// - a byte cap counted while the body streams in, after decompression and before any decoding
// Credentials are never added here; a caller passes them for the first hop only, and they are
// kept on a redirect only when it stays on the same https origin.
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

const blocked = new net.BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(a, p, 'ipv4')
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(a, p, 'ipv6')

/** Is this IP address one the pipeline may connect to? */
export function isPublicAddress(ip: string): boolean {
  const fam = net.isIP(ip)
  if (fam === 4) return !blocked.check(ip, 'ipv4')
  if (fam !== 6) return false
  const v6 = ip.toLowerCase()
  // IPv4 inside IPv6: mapped (::ffff:a.b.c.d), NAT64 (64:ff9b::a.b.c.d), compatible (::a.b.c.d)
  const embedded = v6.match(/^(?:::ffff:|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/)?.[1] ?? hexEmbedded(v6)
  if (embedded) return isPublicAddress(embedded)
  return !blocked.check(v6, 'ipv6')
}
function hexEmbedded(v6: string): string | null {
  const m = v6.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (!m) return null
  const a = parseInt(m[1], 16), b = parseInt(m[2], 16)
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`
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
  credentials?: Record<string, string> // first hop only; kept across same-origin https redirects
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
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

function once(u: URL, headers: Record<string, string>, deadline: number, maxBytes: number): Promise<{ status: number; headers: Record<string, string>; body: Buffer | null; location: string | null }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http
    const left = deadline - Date.now()
    if (left <= 0) return reject(new NetError('timeout'))
    const req = mod.request(u, { method: 'GET', headers: { 'accept-encoding': 'gzip, deflate, br', ...headers }, lookup: safeLookup as any, timeout: left })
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
        res.resume()
        return done({ status, headers: h, body: null, location: h.location })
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
        if (n > maxBytes) {
          fail(new NetError('too-large', `body over ${maxBytes} bytes`))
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
        if (n > maxBytes) return fail(new NetError('too-large', `body over ${maxBytes} bytes`))
        done({ status, headers: h, body: Buffer.concat(chunks), location: null })
      })
    })
    req.end()
  })
}

/** GET a URL under the rules above. Throws NetError with a fixed code. */
export async function safeGet(url: string, o: GetOptions = {}): Promise<GetResult> {
  const deadline = Date.now() + (o.timeoutMs ?? 30000)
  const maxBytes = o.maxBytes ?? 6_000_000
  const maxRedirects = o.maxRedirects ?? 5
  let u = checkUrl(url)
  const origin0 = u.origin
  let creds = o.credentials && u.protocol === 'https:' ? o.credentials : undefined
  for (let hop = 0; ; hop++) {
    const r = await once(u, { ...(o.headers ?? {}), ...(creds ?? {}) }, deadline, maxBytes)
    if (r.location === null) return { status: r.status, headers: r.headers, finalUrl: u.toString(), body: r.body ?? Buffer.alloc(0), redirects: hop }
    if (hop >= maxRedirects) throw new NetError('too-many-redirects')
    let next: URL
    try {
      next = new URL(r.location, u)
    } catch {
      throw new NetError('bad-redirect')
    }
    u = checkUrl(next.toString())
    if (creds && !(u.protocol === 'https:' && u.origin === origin0)) creds = undefined
  }
}
