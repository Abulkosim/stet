// Checks every write makes before anything else: it comes from Stet's own pages, it is
// JSON, and it is small. Which origins are Stet's own is origins.ts.

import { hostOf, matchOrigin } from './origins.ts';

type Env = Record<string, string | undefined>;

/** The allowed origin this request was made to (origins.ts), or null. */
export function originOf(headers: Headers, env: Env = process.env): string | null {
  return matchOrigin(hostOf(headers, env), env);
}

/**
 * True when a write was made by a page of this Stet: the request was made to an allowed
 * origin, its Origin header is exactly that origin, and Sec-Fetch-Site, when sent, says
 * same-origin.
 */
export function sameOrigin(headers: Headers, env: Env = process.env): boolean {
  const from = headers.get('origin');
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  const mine = originOf(headers, env);
  return !!from && !!mine && from === mine;
}

/** The request was made to an https origin: the session cookie is Secure exactly then. */
export function secureRequest(headers: Headers, env: Env = process.env): boolean {
  return originOf(headers, env)?.startsWith('https:') ?? false;
}

/** Where the reader reached this Stet: the allowed origin the request was made to. */
export function publicOrigin(headers: Headers, env: Env = process.env): string {
  return originOf(headers, env) ?? `http://${hostOf(headers, env) ?? 'localhost'}`;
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
