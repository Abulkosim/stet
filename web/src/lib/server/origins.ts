// Where this Stet answers (Codex app-5, P1 8 and the P2 on unknown hosts). One list of
// allowed public origins: STET_ORIGIN (comma-separated) and the adapter's ORIGIN. A request
// is answered only when the host it was made to is one of theirs; with none set, only at the
// loopback names (localhost, 127.0.0.1, [::1]) over plain http. The matched origin is then
// the one truth for everything else: a write's Origin must equal it, the cookie is Secure
// exactly when it is https, and the addresses the pages show are made from it.
//
// Plain TypeScript with no imports: server.js loads this file as it is (Node strips the
// types), and the app bundles it, so both decide the same way.

type Env = Record<string, string | undefined>;
type HeaderBag = { get(name: string): string | null };

export const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** The allowed origins, each as scheme://host[:port], and what is wrong with any that is not one. */
export function allowedOrigins(env: Env): { origins: string[]; problems: string[] } {
  const origins: string[] = [];
  const problems: string[] = [];
  const given = [...(env.STET_ORIGIN ?? '').split(','), env.ORIGIN ?? ''].map((s) => s.trim()).filter(Boolean);
  for (const g of given) {
    let u: URL;
    try {
      u = new URL(g);
    } catch {
      problems.push(`${g}: not an address`);
      continue;
    }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
      problems.push(`${g}: an origin is http(s)://host[:port], nothing more`);
      continue;
    }
    if (!origins.includes(u.origin)) origins.push(u.origin);
  }
  // one host under two schemes: a request's Host cannot say which was meant, so a sign-in at
  // one would be refused as from the other (P2 9). Said at start, never guessed.
  // Judged as matchOrigin judges a Host (app-7 10): https://name and http://name:443 are both
  // what "Host: name:443" matches.
  const hostsOf = (u: URL) => [u.host, ...(u.port ? [] : [`${u.host}:${u.protocol === 'https:' ? 443 : 80}`, `${u.host}:${u.protocol === 'https:' ? 80 : 443}`])];
  const overlap = (u: URL, v: URL) => [...hostsOf(u), ...hostsOf(v)].some((h) => norm(u.protocol, h) === u.host && norm(v.protocol, h) === v.host);
  for (const [i, o] of origins.entries()) {
    const u = new URL(o);
    const twin = origins.slice(i + 1).find((x) => { const v = new URL(x); return v.protocol !== u.protocol && overlap(u, v); });
    if (twin) problems.push(`${u.host} is listed under both http and https (${o}, ${twin}); give it once, with the scheme the reader opens it at`);
  }
  return { origins, problems };
}

/** An address that answers, for the start-up line: the first allowed origin, or a loopback name when none is set. */
export function answersAt(origins: string[], host: string, port: number): string | null {
  if (origins.length) return origins[0];
  const h = host.replace(/^\[|\]$/g, '');
  if (['127.0.0.1', 'localhost', '::1'].includes(h)) return `http://${h === '::1' ? '[::1]' : h}:${port}`;
  if (['0.0.0.0', '::', ''].includes(h)) return `http://localhost:${port}`;
  return null;
}

/** The host the request was made to: the configured HOST_HEADER (a proxy sets it), else Host. */
export function hostOf(headers: HeaderBag, env: Env): string | null {
  const name = env.HOST_HEADER?.trim().toLowerCase();
  return (name ? headers.get(name) : headers.get('host'))?.trim().toLowerCase() || null;
}

/** `host` as it would read in an origin of this scheme (a default port left out), or null. */
function norm(protocol: string, host: string): string | null {
  try {
    const u = new URL(`${protocol}//${host}`);
    return u.host === host || u.host === host.replace(/:(80|443)$/, '') ? u.host : null;
  } catch {
    return null;
  }
}

/** The allowed origin a request to `host` was made to, or null when this Stet does not answer there. */
export function matchOrigin(host: string | null, env: Env): string | null {
  if (!host) return null;
  const { origins } = allowedOrigins(env);
  if (origins.length) return origins.find((o) => { const u = new URL(o); return norm(u.protocol, host) === u.host; }) ?? null;
  const h = norm('http:', host);
  if (!h) return null;
  const name = new URL(`http://${h}`).hostname;
  return LOOPBACK.includes(name) ? `http://${h}` : null;
}

/** What a request to a host this Stet does not answer at is told (421): which setting to change. Never the host it was sent. */
export const MISDIRECTED =
  'This Stet does not answer at this address.\n\nIf it is your Stet, set STET_ORIGIN in its environment to the address you open it at (for example https://stet.example.org; several are separated by commas) and start it again. With no STET_ORIGIN, Stet answers only at localhost, 127.0.0.1 and [::1].\n';
