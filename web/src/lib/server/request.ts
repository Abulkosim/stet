// Checks every write makes before anything else: it comes from Stet's own pages, it is
// JSON, and it is small.

type Env = Record<string, string | undefined>;

/** The host the request was made to: the configured HOST_HEADER (a proxy sets it), else Host. */
function hostOf(headers: Headers, env: Env): string | null {
  const name = env.HOST_HEADER?.trim().toLowerCase();
  return (name ? headers.get(name) : headers.get('host'))?.trim().toLowerCase() || null;
}

/**
 * True when a write was made by a page of this origin (review 4, finding 3). Not what the
 * server guesses its own origin is: the Origin header must be there and name the host the
 * request was made to; Sec-Fetch-Site, when sent, must say same-origin; and when
 * STET_ORIGIN is set, the Origin must be exactly it.
 */
export function sameOrigin(headers: Headers, env: Env = process.env): boolean {
  const from = headers.get('origin');
  if (!from || from === 'null') return false;
  let o: URL;
  try {
    o = new URL(from);
  } catch {
    return false;
  }
  if (o.origin !== from) return false;
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  const host = hostOf(headers, env);
  if (!host || o.host !== host) return false;
  if (env.STET_ORIGIN) {
    try {
      if (from !== new URL(env.STET_ORIGIN).origin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The request came over https: STET_ORIGIN says so, or the configured PROTOCOL_HEADER does. */
export function secureRequest(headers: Headers, env: Env = process.env): boolean {
  if (env.STET_ORIGIN) return env.STET_ORIGIN.trim().toLowerCase().startsWith('https:');
  const name = env.PROTOCOL_HEADER?.trim().toLowerCase();
  return !!name && headers.get(name)?.split(',')[0].trim().toLowerCase() === 'https';
}

/** Where the reader reached this server: STET_ORIGIN, or the scheme and host the request carried. */
export function publicOrigin(headers: Headers, env: Env = process.env): string {
  if (env.STET_ORIGIN) {
    try {
      return new URL(env.STET_ORIGIN).origin;
    } catch {
      /* fall through */
    }
  }
  const host = hostOf(headers, env) ?? 'localhost';
  return `${secureRequest(headers, env) ? 'https' : 'http'}://${host}`;
}

export type Body = { ok: true; value: unknown } | { ok: false; status: 400 | 413 | 415; error: string };

type Bytes = { ok: true; buf: Buffer } | { ok: false; status: 400 | 413; error: string };

/** The request's body, read up to `limit` bytes; never more is read into memory. */
async function readBytes(request: Request, limit: number): Promise<Bytes> {
  const said = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(said) && said > limit) return { ok: false, status: 413, error: 'too-big' };
  if (!request.body) return { ok: false, status: 400, error: 'empty' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > limit) {
      await reader.cancel().catch(() => {});
      return { ok: false, status: 413, error: 'too-big' };
    }
    chunks.push(value);
  }
  return { ok: true, buf: Buffer.concat(chunks) };
}

const typeOf = (request: Request) => (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();

/** The request's JSON body, read up to `limit` bytes; never more is read into memory. */
export async function readJson(request: Request, limit: number): Promise<Body> {
  if (typeOf(request) !== 'application/json') return { ok: false, status: 415, error: 'not-json' };
  const b = await readBytes(request, limit);
  if (!b.ok) return b;
  try {
    return { ok: true, value: JSON.parse(b.buf.toString('utf8')) };
  } catch {
    return { ok: false, status: 400, error: 'not-parseable' };
  }
}

export type Form = { ok: true; value: URLSearchParams } | { ok: false; status: 400 | 413 | 415; error: string };

/** A form posted natively (application/x-www-form-urlencoded), read up to `limit` bytes. */
export async function readForm(request: Request, limit: number): Promise<Form> {
  if (typeOf(request) !== 'application/x-www-form-urlencoded') return { ok: false, status: 415, error: 'not-form' };
  const b = await readBytes(request, limit);
  if (!b.ok) return b;
  return { ok: true, value: new URLSearchParams(b.buf.toString('utf8')) };
}
