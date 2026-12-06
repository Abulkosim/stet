// What the app reads and writes in the data folder (STET_DATA_DIR), besides editions.
// The app writes only inside reader/ (created with mode 700), temp files included,
// so the web service needs write access there and nowhere else:
//
//   reader/settings.json  app writes, pipeline reads      validated, atomic, never half-applied
//   reader/links.jsonl    app appends, pipeline reads     links the reader sent, one per line
//   reader/saved.json     app writes, app reads           saved items merged across devices
//   catalog.json          pipeline writes, app reads      every source and its health
//   status.json           pipeline writes, app reads      the last run
//   inbox/state.json      pipeline writes, app reads      what became of each link
//
// Every read treats a missing or damaged file as "not there yet" and says which. With no
// settings.json the reader sees the defaults the pipeline uses, from config/.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { validateSettings, validateInboxLink, isPublicHttpUrl, SETTINGS_SCHEMA, type Settings, type Catalog, type RunStatus, type InboxState, type InboxLink, type SourceStatus } from '../../../../shared/settings.ts';
import { validateCatalog, validateRunStatus, validateInboxState } from '../settings/files.ts';
import { linkRows, type LinkRow, type Shown } from '../settings/model.ts';
import { cleanEntries, merge, type Entry } from '../save/sync.ts';
import { writeAtomic, appendLine, readJsonFile, serial } from './files.ts';
import { dataDir } from '../edition/source.server.ts';

const SETTINGS = (p: Paths) => join(p.data, 'reader', 'settings.json');

export interface Paths {
  data: string;
  config: string;
}

/** The data folder and the config folder, or null when no data folder is set (production without STET_DATA_DIR). */
export function paths(env: Record<string, string | undefined> = process.env): Paths | null {
  const d = dataDir(env).dir;
  if (!d) return null;
  return { data: d, config: env.STET_CONFIG_DIR ? resolve(env.STET_CONFIG_DIR) : resolve(process.cwd(), '../config') };
}

const revisionOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 20);

export type Read<T> = { state: 'missing' } | { state: 'damaged'; problems: string[] } | { state: 'ok'; value: T };

function readChecked<T>(file: string, check: (v: unknown) => string[]): Read<T> {
  const r = readJsonFile(file);
  if (r.state !== 'ok') return r;
  const problems = check(r.value);
  return problems.length ? { state: 'damaged', problems } : { state: 'ok', value: r.value as T };
}

// ------------------------------------------------------------------ settings

function config<T>(p: Paths, f: string): T | null {
  try {
    return JSON.parse(readFileSync(join(p.config, f), 'utf8')) as T;
  } catch {
    return null;
  }
}

/** The settings the pipeline uses when the reader has changed nothing: config/edition.json and config/topics.json. */
export function defaults(p: Paths): Settings {
  const ed = config<{ timezone?: string; time?: string; depth?: number }>(p, 'edition.json') ?? {};
  const topics = config<{ topics?: { name: string; keywords: string[] }[] }>(p, 'topics.json')?.topics ?? [];
  const s: Settings = {
    schemaVersion: SETTINGS_SCHEMA,
    timezone: ed.timezone ?? 'UTC',
    time: ed.time ?? '07:00',
    depth: ed.depth ?? 6,
    topics: topics.slice(0, 12).map((t, i) => ({ name: t.name, keywords: t.keywords.map((k) => k.toLowerCase()), on: i < 5 })),
    sourcesOff: [],
    sourcesAdded: [],
  };
  // a config the validator would refuse still gives the reader something to change
  if (!s.topics.length) s.topics = [{ name: 'Everything', keywords: [], on: true }];
  return s;
}

export interface SettingsRead {
  settings: Settings;
  from: 'file' | 'defaults';
  /** why settings.json was not used, when it is there and is not whole */
  problems: string[];
  /** the file's revision, so a write can tell that someone else wrote first */
  revision: string;
}

export function readSettings(p: Paths): SettingsRead {
  const r = readJsonFile(SETTINGS(p));
  if (r.state === 'missing') return { settings: defaults(p), from: 'defaults', problems: [], revision: 'none' };
  if (r.state === 'damaged') {
    let text = '';
    try {
      text = readFileSync(SETTINGS(p), 'utf8');
    } catch {
      /* unreadable */
    }
    return { settings: defaults(p), from: 'defaults', problems: r.problems, revision: revisionOf(text) };
  }
  const problems = validateSettings(r.value);
  if (problems.length) return { settings: defaults(p), from: 'defaults', problems: problems.map((x) => `settings.json: ${x}`), revision: revisionOf(r.text) };
  return { settings: r.value as Settings, from: 'file', problems: [], revision: revisionOf(r.text) };
}

/** Only the fields of the contract, in its order: nothing else a request carries is written. */
function pick(s: Settings): Settings {
  return {
    schemaVersion: s.schemaVersion,
    timezone: s.timezone,
    time: s.time,
    depth: s.depth,
    topics: s.topics.map((t) => ({ name: t.name, keywords: [...t.keywords], on: t.on })),
    sourcesOff: [...s.sourcesOff],
    sourcesAdded: s.sourcesAdded.map((a) => ({ id: a.id, name: a.name, type: a.type, url: a.url, addedAt: a.addedAt })),
  };
}

export type SettingsWrite = { ok: true; settings: Settings; revision: string } | { ok: false; status: 400 | 409; problems: string[]; current?: SettingsRead };

export function writeSettings(p: Paths, next: Settings, base: string): Promise<SettingsWrite> {
  const file = SETTINGS(p);
  return serial(file, async () => {
    const problems = validateSettings(next);
    if (problems.length) return { ok: false, status: 400, problems };
    const now = readSettings(p);
    if (now.revision !== base) return { ok: false, status: 409, problems: ['changed elsewhere'], current: now };
    const clean = pick(next);
    if (validateSettings(clean).length) return { ok: false, status: 400, problems: validateSettings(clean) };
    const text = JSON.stringify(clean, null, 2) + '\n';
    await writeAtomic(file, text);
    return { ok: true, settings: clean, revision: revisionOf(text) };
  });
}

// ------------------------------------------------------------------ what the pipeline writes

export const readCatalog = (p: Paths): Read<Catalog> => readChecked(join(p.data, 'catalog.json'), validateCatalog);
export const readStatus = (p: Paths): Read<RunStatus> => readChecked(join(p.data, 'status.json'), validateRunStatus);

/** The sources in config/sources.json, as Settings lists them before the pipeline has written its catalog. */
export function configSources(p: Paths): SourceStatus[] {
  const list = config<{ id?: string; name?: string; type?: string; kind?: string; org?: string }[]>(p, 'sources.json');
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => typeof s?.id === 'string' && typeof s.name === 'string' && typeof s.type === 'string')
    .map((s) => ({ id: s.id!, name: s.name!, type: s.type!, kind: s.kind ?? 'blog', ...(s.org ? { org: s.org } : {}), on: true, added: false, itemsInWindow: 0 }));
}

// ------------------------------------------------------------------ the inbox

const LINKS = (p: Paths) => join(p.data, 'reader', 'links.jsonl');
const MAX_LINKS = 5000;

function readLinks(p: Paths): { links: InboxLink[]; damaged: number } {
  let text = '';
  try {
    text = readFileSync(LINKS(p), 'utf8');
  } catch {
    return { links: [], damaged: 0 };
  }
  const links: InboxLink[] = [];
  let damaged = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const l = JSON.parse(line);
      if (validateInboxLink(l).length) damaged++;
      else links.push({ url: l.url, addedAt: l.addedAt, ...(typeof l.note === 'string' && l.note ? { note: l.note } : {}) });
    } catch {
      damaged++;
    }
  }
  return { links, damaged };
}

export interface InboxRead {
  rows: LinkRow[];
  /** the pipeline's inbox/state.json */
  state: 'ok' | 'missing' | 'damaged';
  damagedLines: number;
}

export function readInbox(p: Paths, shown: Shown | null = null): InboxRead {
  const { links, damaged } = readLinks(p);
  const st = readChecked<InboxState>(join(p.data, 'inbox', 'state.json'), validateInboxState);
  return { rows: linkRows(links, st.state === 'ok' ? st.value : null, shown), state: st.state, damagedLines: damaged };
}

export type Append = { ok: true; duplicate: boolean } | { ok: false; problems: string[] };

/** Appends a link the reader sent, once per address. The app never fetches it; the pipeline does, by its own rules. */
export function appendLink(p: Paths, given: { url: unknown; note?: unknown }, now = new Date()): Promise<Append> {
  const file = LINKS(p);
  return serial(file, async () => {
    const url = typeof given.url === 'string' ? given.url.trim() : given.url;
    const note = typeof given.note === 'string' ? given.note.trim() : given.note;
    const link: InboxLink = { url: url as string, addedAt: now.toISOString(), ...(note ? { note: note as string } : {}) };
    const problems = validateInboxLink(link);
    if (problems.length || !isPublicHttpUrl(url)) return { ok: false, problems: problems.length ? problems : ['link.url: must be a public http(s) url'] };
    const { links } = readLinks(p);
    if (links.some((l) => l.url === link.url)) return { ok: true, duplicate: true };
    if (links.length >= MAX_LINKS) return { ok: false, problems: ['inbox: full'] };
    await appendLine(file, JSON.stringify(link));
    return { ok: true, duplicate: false };
  });
}

// ------------------------------------------------------------------ saved, across devices

const SAVED = (p: Paths) => join(p.data, 'reader', 'saved.json');
const MAX_SAVED_BYTES = 6 * 1024 * 1024;

export function readSaved(p: Paths, now = new Date()): { state: 'ok' | 'missing' | 'damaged'; entries: Entry[] } {
  const r = readJsonFile(SAVED(p), MAX_SAVED_BYTES);
  if (r.state === 'missing') return { state: 'missing', entries: [] };
  if (r.state === 'damaged') return { state: 'damaged', entries: [] };
  const v = r.value as { schema?: unknown; entries?: unknown };
  const entries = v && v.schema === 1 ? cleanEntries(v.entries) : null;
  return entries ? { state: 'ok', entries: merge(entries, [], now) } : { state: 'damaged', entries: [] };
}

export type SavedMerge = { ok: true; entries: Entry[] } | { ok: false; status: 400 | 413; problems: string[] };

/** Merges what a device sent into saved.json: per id the newest change, removals kept 30 days. */
export function mergeSaved(p: Paths, sent: unknown, now = new Date()): Promise<SavedMerge> {
  const file = SAVED(p);
  return serial(file, async () => {
    const mine = cleanEntries(sent);
    if (!mine) return { ok: false, status: 400, problems: ['entries: must be a list of at most 2000'] };
    const entries = merge(readSaved(p, now).entries, mine, now);
    const text = JSON.stringify({ schema: 1, entries });
    if (Buffer.byteLength(text) > MAX_SAVED_BYTES) return { ok: false, status: 413, problems: ['saved: too large'] };
    await writeAtomic(file, text + '\n');
    return { ok: true, entries };
  });
}
