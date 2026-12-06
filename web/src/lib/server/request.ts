// Checks every write makes before anything else: it comes from Stet's own pages, it is
// JSON, and it is small.

/**
 * True when the request was made by a page of this origin. Browsers send Sec-Fetch-Site
 * and Origin on every POST, PUT and DELETE from a page; a write that carries neither, or
 * says it came from elsewhere, is refused.
 */
export function sameOrigin(headers: Headers, origin: string): boolean {
  const site = headers.get('sec-fetch-site');
  const from = headers.get('origin');
  if (site !== null && site !== 'same-origin') return false;
  if (from !== null && from !== origin) return false;
  return site !== null || from !== null;
}

export type Body = { ok: true; value: unknown } | { ok: false; status: 400 | 413 | 415; error: string };

/** The request's JSON body, read up to `limit` bytes; never more is read into memory. */
export async function readJson(request: Request, limit: number): Promise<Body> {
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return { ok: false, status: 415, error: 'not-json' };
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
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, status: 400, error: 'not-parseable' };
  }
}
