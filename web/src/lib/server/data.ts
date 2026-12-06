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

import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { validateSettings, validateInboxLink, isPublicHttpUrl, SETTINGS_SCHEMA, type Settings, type Catalog, type RunStatus, type InboxState, type InboxLink, type SourceStatus } from '../../../../shared/settings.ts';
import { validateCatalog, validateRunStatus, validateInboxState } from '../settings/files.ts';
import { linkRows, type LinkRow, type Shown } from '../settings/model.ts';
import { applyChanges, changesSince, emptyFile, fileText, readFile, MAX_SAVED_BYTES, type Entry, type SavedFile, type Stored } from '../save/sync.ts';
import { writeAtomic, appendLine, readJsonFile, scanLines, serial } from './files.ts';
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

function readChecked<T>(file: string, check: (v: unknown) => string[], maxBytes = 8 * 1024 * 1024): Read<T> {
  const r = readJsonFile(file, maxBytes);
  if (r.state !== 'ok') return r;
  const problems = check(r.value);
  return problems.length ? { state: 'damaged', problems } : { state: 'ok', value: r.value as T };
}

// ------------------------------------------------------------------ settings

/** A config file's value, within 1 MiB, or null; its shape is checked where it is used. */
function config(p: Paths, f: string): unknown {
  const r = readJsonFile(join(p.config, f), 1024 * 1024);
  return r.state === 'ok' ? r.value : null;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/**
 * The settings the pipeline uses when the reader has changed nothing: config/edition.json
 * and config/topics.json. Their shapes are checked before they are used (review 4,
 * finding 9): what does not fit is left out, never thrown.
 */
export function defaults(p: Paths): Settings {
  const ed = obj(config(p, 'edition.json')) ?? {};
  const list = obj(config(p, 'topics.json'))?.topics;
  const topics = (Array.isArray(list) ? list : [])
    .map(obj)
    .filter((t): t is Record<string, unknown> => !!t && !!str(t.name))
    .slice(0, 12)
    .map((t, i) => ({
      name: str(t.name)!,
      keywords: (Array.isArray(t.keywords) ? t.keywords : []).filter((k): k is string => typeof k === 'string' && !!k.trim()).map((k) => k.toLowerCase()),
      on: i < 5,
    }));
  const s: Settings = {
    schemaVersion: SETTINGS_SCHEMA,
    timezone: str(ed.timezone) ?? 'UTC',
    time: str(ed.time) ?? '07:00',
    depth: Number.isInteger(ed.depth) ? (ed.depth as number) : 6,
    topics,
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

const MAX_SETTINGS_BYTES = 64 * 1024;

export function readSettings(p: Paths): SettingsRead {
  // one bounded read: the revision is of the bytes that were read, damaged or not
  const r = readJsonFile(SETTINGS(p), MAX_SETTINGS_BYTES);
  if (r.state === 'missing') return { settings: defaults(p), from: 'defaults', problems: [], revision: 'none' };
  if (r.state === 'damaged') return { settings: defaults(p), from: 'defaults', problems: r.problems, revision: revisionOf(r.text ?? r.problems.join('\n')) };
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
  const list = config(p, 'sources.json');
  if (!Array.isArray(list)) return [];
  return list
    .map(obj)
    .filter((s): s is Record<string, unknown> => !!s && !!str(s.id) && !!str(s.name) && !!str(s.type))
    .map((s) => ({ id: s.id as string, name: s.name as string, type: s.type as string, kind: str(s.kind) ?? 'blog', ...(str(s.org) ? { org: s.org as string } : {}), on: true, added: false, itemsInWindow: 0 }));
}

// ------------------------------------------------------------------ the inbox

const LINKS = (p: Paths) => join(p.data, 'reader', 'links.jsonl');
/** links kept waiting at most; past it, a new one is refused as "full", never as a bad address */
export const MAX_LINKS = 5000;
/** the file is scanned within these, damaged lines included (review 4, finding 9) */
const LINKS_MAX_LINES = 6000;
const LINKS_MAX_BYTES = 8 * 1024 * 1024;

function readLinks(p: Paths): { links: InboxLink[]; damaged: number; full: boolean } {
  const scan = scanLines(LINKS(p), { maxBytes: LINKS_MAX_BYTES, maxLines: LINKS_MAX_LINES });
  const links: InboxLink[] = [];
  let damaged = scan.state === 'damaged' ? 1 : 0;
  for (const line of scan.lines) {
    try {
      const l = JSON.parse(line);
      if (validateInboxLink(l).length) damaged++;
      else links.push({ url: l.url, addedAt: l.addedAt, ...(typeof l.note === 'string' && l.note ? { note: l.note } : {}) });
    } catch {
      damaged++;
    }
  }
  if (scan.partialTail) damaged++;
  return { links, damaged, full: scan.over || links.length >= MAX_LINKS || scan.lines.length >= LINKS_MAX_LINES };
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

export type Append = { ok: true; duplicate: boolean } | { ok: false; full?: true; problems: string[] };

/** Appends a link the reader sent, once per address. The app never fetches it; the pipeline does, by its own rules. */
export function appendLink(p: Paths, given: { url: unknown; note?: unknown }, now = new Date()): Promise<Append> {
  const file = LINKS(p);
  return serial(file, async () => {
    const url = typeof given.url === 'string' ? given.url.trim() : given.url;
    const note = typeof given.note === 'string' ? given.note.trim() : given.note;
    const link: InboxLink = { url: url as string, addedAt: now.toISOString(), ...(note ? { note: note as string } : {}) };
    const problems = validateInboxLink(link);
    if (problems.length || !isPublicHttpUrl(url)) return { ok: false, problems: problems.length ? problems : ['link.url: must be a public http(s) url'] };
    const { links, full } = readLinks(p);
    if (links.some((l) => l.url === link.url)) return { ok: true, duplicate: true };
    if (full) return { ok: false, full: true, problems: ['inbox: full'] };
    await appendLine(file, JSON.stringify(link));
    return { ok: true, duplicate: false };
  });
}

// ------------------------------------------------------------------ saved, across devices

const SAVED = (p: Paths) => join(p.data, 'reader', 'saved.json');

export type SavedRead = { state: 'missing'; file: SavedFile } | { state: 'damaged'; problems: string[] } | { state: 'ok'; file: SavedFile };

/** The server's saved list: missing (empty), damaged (left alone), or the file. */
export function readSaved(p: Paths, now = new Date()): SavedRead {
  const r = readJsonFile(SAVED(p), MAX_SAVED_BYTES);
  if (r.state === 'missing') return { state: 'missing', file: emptyFile() };
  if (r.state === 'damaged') return { state: 'damaged', problems: r.problems };
  const file = readFile(r.value, now);
  return file ? { state: 'ok', file } : { state: 'damaged', problems: ['saved.json: not a saved list'] };
}

export type SavedSync =
  | { ok: true; rev: number; full: boolean; entries: Stored[] }
  | { ok: false; status: 400 | 503 | 507; error: 'invalid' | 'clock' | 'full' | 'damaged' };

/**
 * A device's changes since the revision it last saw, applied in order (sync.ts), and what
 * it has not seen yet. A damaged or unreadable file is a failed sync that leaves the file
 * as it is; a change that would take the file past its limits is refused whole.
 */
export function syncSaved(p: Paths, since: unknown, changes: Entry[], now = new Date()): Promise<SavedSync> {
  const file = SAVED(p);
  return serial(file, async () => {
    if (!Number.isSafeInteger(since) || (since as number) < 0) return { ok: false, status: 400, error: 'invalid' };
    const r = readSaved(p, now);
    if (r.state === 'damaged') return { ok: false, status: 503, error: 'damaged' };
    const a = applyChanges(r.file, changes, now);
    if (!a.ok) return { ok: false, status: a.error === 'clock' ? 400 : 507, error: a.error };
    const text = fileText(a.file);
    if (Buffer.byteLength(text) > MAX_SAVED_BYTES) return { ok: false, status: 507, error: 'full' };
    // written when something changed, or to move a version 1 file to version 2
    if (changes.length || a.file.floor !== r.file.floor || a.file.entries.length !== r.file.entries.length) await writeAtomic(file, text);
    return { ok: true, ...changesSince(a.file, since as number) };
  });
}
