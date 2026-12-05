// Reads the edition the pipeline wrote. The data folder is STET_DATA_DIR, or ../data
// from where the server runs. With no STET_DATA_DIR and no edition there yet, the app
// runs on the fixture, so it can be built and looked at before the pipeline has run.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { validateEdition, type Edition } from '$shared/edition.ts';

export const STALE_HOURS = 24;

export type View =
  | { state: 'ok' | 'stale'; edition: Edition; servedAt: string }
  | { state: 'none'; servedAt: string }
  | { state: 'invalid'; problems: string[]; file: string; fallback: Edition | null; servedAt: string };

interface Read {
  edition: Edition | null;
  problems: string[];
}

const cache = new Map<string, { mtime: number; read: Read }>();

function readEdition(file: string): Read {
  const st = statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.read;
  let read: Read;
  try {
    const json = JSON.parse(readFileSync(file, 'utf8'));
    const problems = validateEdition(json);
    read = problems.length ? { edition: null, problems } : { edition: json as Edition, problems: [] };
  } catch (e) {
    read = { edition: null, problems: [`not valid JSON: ${(e as Error).message}`] };
  }
  cache.set(file, { mtime: st.mtimeMs, read });
  return read;
}

export function dataDir(): { dir: string; explicit: boolean } {
  const env = process.env.STET_DATA_DIR;
  if (env) return { dir: resolve(env), explicit: true };
  return { dir: resolve(process.cwd(), '../data'), explicit: false };
}

const FIXTURE = resolve(process.cwd(), 'tests/fixtures/edition.json');

/** The newest valid dated edition other than latest.json, for when latest.json is broken. */
function lastGood(editions: string): Edition | null {
  let names: string[] = [];
  try {
    names = readdirSync(editions).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse();
  } catch {
    return null;
  }
  for (const n of names) {
    const r = readEdition(join(editions, n));
    if (r.edition) return r.edition;
  }
  return null;
}

export function loadView(now = new Date()): View {
  const servedAt = now.toISOString();
  const { dir, explicit } = dataDir();
  const editions = join(dir, 'editions');
  let file = join(editions, 'latest.json');
  if (!existsSync(file)) {
    if (explicit || !existsSync(FIXTURE)) return { state: 'none', servedAt };
    file = FIXTURE;
  }
  const r = readEdition(file);
  if (!r.edition) {
    const fallback = file === FIXTURE ? null : lastGood(editions);
    return { state: 'invalid', problems: r.problems, file: file === FIXTURE ? 'the fixture' : relative(dir, file), fallback, servedAt };
  }
  const age = now.getTime() - Date.parse(r.edition.generatedAt);
  return { state: age > STALE_HOURS * 3_600_000 ? 'stale' : 'ok', edition: r.edition, servedAt };
}
