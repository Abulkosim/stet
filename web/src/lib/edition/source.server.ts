// Reads the edition the pipeline published, through the manifest (shared/manifest.ts).
// The data folder is STET_DATA_DIR. A server started without it shows "no edition yet"
// and says once, in its log, that STET_DATA_DIR is not set.
//
// data/editions/manifest.json names the edition file and its sha256. The app checks the
// manifest, reads the file it names (only ever under data/editions/archive/), checks the
// digest, then validates the edition. If that file is missing, damaged or invalid, it
// tries the manifest's earlier editions in order and shows the first good one as "the
// last good edition". Nothing else in data/editions/ is read.
//
// In development only (vite dev, or STET_FIXTURE=1 as the walk and the tests set it),
// with no STET_DATA_DIR the folder is ../data, and with no manifest there yet the app
// runs on the design fixture, so it can be looked at before the pipeline has run. A
// production server never shows the fixture as if it were today's edition.

import { readFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join, sep } from 'node:path';
import { validateEdition, type Edition } from '../../../../shared/edition.ts';
import { validateManifest, type Manifest, type Published } from '../../../../shared/manifest.ts';

export const STALE_HOURS = 24;

export type View =
  | { state: 'ok' | 'stale'; edition: Edition; servedAt: string }
  | { state: 'none'; servedAt: string }
  | { state: 'invalid'; problems: string[]; file: string; fallback: Edition | null; servedAt: string };

interface Read {
  edition: Edition | null;
  problems: string[];
}

export interface Where {
  /** the data folder, or null: none was named and this is not development */
  dir: string | null;
  /** named by STET_DATA_DIR */
  explicit: boolean;
  /** development: the design fixture stands in when there is no manifest */
  fixture: boolean;
}

const viteDev = (): boolean => !!(import.meta as { env?: { DEV?: boolean } }).env?.DEV;

export function dataDir(env: Record<string, string | undefined> = process.env, dev = viteDev()): Where {
  if (env.STET_DATA_DIR) return { dir: resolve(env.STET_DATA_DIR), explicit: true, fixture: false };
  const fixture = dev || env.STET_FIXTURE === '1';
  return { dir: fixture ? resolve(process.cwd(), '../data') : null, explicit: false, fixture };
}

let warned = false;

const FIXTURE = resolve(process.cwd(), 'tests/fixtures/edition.json');

// The files a manifest names are never rewritten (they are named by their digest), so a
// read is kept by path, digest, size and time; the manifest is re-read when it changes.
const cache = new Map<string, Read>();

/** The edition a manifest entry names: inside archive/, with the digest it claims, valid, and the edition it says. */
export function readPublished(editions: string, p: Published): Read {
  const file = p.edition.file;
  const archive = resolve(editions, 'archive');
  const path = resolve(editions, file);
  if (!path.startsWith(archive + sep)) return { edition: null, problems: [`${file}: not under archive/, refused`] };
  let real: string;
  try {
    real = realpathSync(path);
    // a link inside archive/ that points elsewhere is refused too
    if (!real.startsWith(realpathSync(archive) + sep)) return { edition: null, problems: [`${file}: leads outside archive/, refused`] };
  } catch {
    return { edition: null, problems: [`${file}: missing`] };
  }
  const st = statSync(real);
  const key = `${real}|${p.edition.sha256}|${st.ino}|${st.size}|${st.mtimeMs}|${st.ctimeMs}|${p.number}|${p.date}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let read: Read;
  try {
    const bytes = readFileSync(real);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== p.edition.sha256) read = { edition: null, problems: [`${file}: its sha256 is ${digest.slice(0, 12)}…, the manifest says ${p.edition.sha256.slice(0, 12)}…`] };
    else {
      const json = JSON.parse(bytes.toString('utf8'));
      const problems = validateEdition(json);
      if (!problems.length && (json.number !== p.number || json.date !== p.date))
        problems.push(`${file}: holds No. ${json.number} of ${json.date}, the manifest says No. ${p.number} of ${p.date}`);
      read = problems.length ? { edition: null, problems } : { edition: json as Edition, problems: [] };
    }
  } catch (e) {
    read = { edition: null, problems: [`${file}: not valid JSON: ${(e as Error).message}`] };
  }
  cache.set(key, read);
  return read;
}

function readFixture(): Read {
  try {
    const json = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    const problems = validateEdition(json);
    return problems.length ? { edition: null, problems } : { edition: json as Edition, problems: [] };
  } catch (e) {
    return { edition: null, problems: [`not valid JSON: ${(e as Error).message}`] };
  }
}

function shown(edition: Edition, now: Date, servedAt: string): View {
  const age = now.getTime() - Date.parse(edition.generatedAt);
  return { state: age > STALE_HOURS * 3_600_000 ? 'stale' : 'ok', edition, servedAt };
}

export function loadView(now = new Date(), where: Where = dataDir()): View {
  const servedAt = now.toISOString();
  const { dir, explicit, fixture } = where;
  if (!dir) {
    if (!warned) console.warn('stet: STET_DATA_DIR is not set, so there is no edition to show. Set it to the pipeline\'s data folder (the one holding editions/manifest.json).');
    warned = true;
    return { state: 'none', servedAt };
  }
  const editions = join(dir, 'editions');
  const mfile = join(editions, 'manifest.json');
  if (!existsSync(mfile)) {
    if (explicit || !fixture || !existsSync(FIXTURE)) return { state: 'none', servedAt };
    const r = readFixture();
    return r.edition ? shown(r.edition, now, servedAt) : { state: 'invalid', problems: r.problems, file: 'the fixture', fallback: null, servedAt };
  }
  let manifest: Manifest;
  try {
    const json = JSON.parse(readFileSync(mfile, 'utf8'));
    const problems = validateManifest(json);
    if (problems.length) return { state: 'invalid', problems, file: 'editions/manifest.json', fallback: null, servedAt };
    manifest = json as Manifest;
  } catch (e) {
    return { state: 'invalid', problems: [`manifest.json: not valid JSON: ${(e as Error).message}`], file: 'editions/manifest.json', fallback: null, servedAt };
  }
  const current = readPublished(editions, manifest);
  if (current.edition) return shown(current.edition, now, servedAt);
  // the current file failed: the newest earlier edition that passes, in the manifest's order
  let fallback: Edition | null = null;
  for (const p of manifest.previous) {
    const r = readPublished(editions, p);
    if (r.edition) {
      fallback = r.edition;
      break;
    }
  }
  return { state: 'invalid', problems: current.problems, file: `editions/${manifest.edition.file}`, fallback, servedAt };
}

/**
 * The edition as the page needs it in the browser: everything it shows, and everything a
 * reader can save (a saved story is kept whole), but not what only the server uses.
 * This is the copy SvelteKit writes into the page for hydration.
 */
function slim(full: Edition): Edition {
  // the deeper layer is The rest's page, not Today's: Today's page data leaves it out
  const { rest: _rest, ...e } = full;
  const src = <T extends { kind?: unknown }>(s: T) => {
    const { kind: _k, ...rest } = s;
    return rest as T;
  };
  return {
    ...e,
    generatedAt: '',
    stories: e.stories.map(({ readMinutes: _r, ...s }) => ({ ...s, primary: src(s.primary), alsoIn: s.alsoIn.map(src) }) as Edition['stories'][number]),
    trims: e.trims.map(({ kind: _k, published: _p, ...t }) => t as Edition['trims'][number]),
  };
}

export function forClient(view: View): View {
  if (view.state === 'ok' || view.state === 'stale') return { ...view, edition: slim(view.edition) };
  if (view.state === 'invalid') return { ...view, fallback: view.fallback && slim(view.fallback) };
  return view;
}
