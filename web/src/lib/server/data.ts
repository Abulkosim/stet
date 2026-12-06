// What the app reads and writes in the data folder (STET_DATA_DIR), besides editions.
// The app writes only inside reader/ (created with mode 700), temp files included,
// so the web service needs write access there and nowhere else:
//
//   reader/settings.json  app writes, pipeline reads      validated, atomic, never half-applied
//   reader/links.jsonl    app appends, pipeline reads     links the reader sent, one per line
//   reader/install.json   app writes, app reads           which Stet this is (not a secret)
//   catalog.json          pipeline writes, app reads      every source and its health
//   status.json           pipeline writes, app reads      the last run
//   inbox/state.json      pipeline writes, app reads      what became of each link
//
// Every read treats a missing or damaged file as "not there yet" and says which. With no
// settings.json the reader sees the defaults the pipeline uses, from config/.

import { createHash, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { validateSettings, validateInboxLink, isPublicHttpUrl, SETTINGS_SCHEMA, type Settings, type Catalog, type RunStatus, type InboxState, type InboxLink, type SourceStatus } from '../../../../shared/settings.ts';
import { validateCatalog, validateRunStatus, validateInboxState } from '../settings/files.ts';
import { linkRows, type LinkRow, type Shown } from '../settings/model.ts';
import { lstat, unlink } from 'node:fs/promises';
import { writeAtomic, appendLine, readJsonFile, scanLines, serial, fileBytes, linkNew, installNew } from './files.ts';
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
  /**
   * file: read and valid. defaults: there is no file yet. unreadable: there is a file and
   * it could not be read (damaged, not JSON, too large): the defaults are shown, and nothing
   * is written over it until the reader chooses to start again (resetSettings, D P1 1).
   */
  from: 'file' | 'defaults' | 'unreadable';
  /** why settings.json was not used, when it is there and is not whole */
  problems: string[];
  /** the file's revision, so a write can tell that someone else wrote first */
  revision: string;
}

/**
 * The most settings.json may hold when Stet writes it (C): nothing is acknowledged that the
 * next read would refuse. The largest settings the validator takes fit in it
 * (data-server.test.ts); the adapter's body limit is the same.
 */
export const MAX_SETTINGS_BYTES = 512 * 1024;
/**
 * The most it may hold when Stet reads it: the earlier builds' limit, so a valid file one of
 * them kept (whitespace and all) is still the reader's, and is saved back normalised by the
 * next change (D P1 1).
 */
export const SETTINGS_READ_LIMIT = 8 * 1024 * 1024;

export function readSettings(p: Paths): SettingsRead {
  // one bounded read: the revision is of the bytes that were read, damaged or not
  const r = readJsonFile(SETTINGS(p), SETTINGS_READ_LIMIT);
  if (r.state === 'missing') return { settings: defaults(p), from: 'defaults', problems: [], revision: 'none' };
  if (r.state === 'damaged') return { settings: defaults(p), from: 'unreadable', problems: r.problems, revision: revisionOf(r.text ?? r.problems.join('\n')) };
  const problems = validateSettings(r.value);
  if (problems.length) return { settings: defaults(p), from: 'unreadable', problems: problems.map((x) => `settings.json: ${x}`), revision: revisionOf(r.text) };
  // only the fields of the contract go to the page; the revision stays that of the bytes (app-7 5)
  return { settings: pick(r.value as Settings), from: 'file', problems: [], revision: revisionOf(r.text) };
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

export type SettingsWrite = { ok: true; settings: Settings; revision: string } | { ok: false; status: 400 | 409 | 413 | 423 | 500; problems: string[]; current?: SettingsRead };

export function writeSettings(p: Paths, next: Settings, base: string, maxBytes = MAX_SETTINGS_BYTES): Promise<SettingsWrite> {
  const file = SETTINGS(p);
  return serial(file, async () => {
    const problems = validateSettings(next);
    if (problems.length) return { ok: false, status: 400, problems };
    const now = readSettings(p);
    if (now.revision !== base) return { ok: false, status: 409, problems: ['changed elsewhere'], current: now };
    // a file that could not be read is never replaced by an ordinary change (D P1 1)
    if (now.from === 'unreadable') return { ok: false, status: 423, problems: ['unreadable'], current: now };
    const clean = pick(next);
    if (validateSettings(clean).length) return { ok: false, status: 400, problems: validateSettings(clean) };
    const text = JSON.stringify(clean, null, 2) + '\n';
    // refused before anything is written: the file there now stays as it is
    if (Buffer.byteLength(text) > maxBytes) return { ok: false, status: 413, problems: ['too-big'] };
    await writeAtomic(file, text);
    return { ok: true, settings: clean, revision: revisionOf(text) };
  });
}

/** Where a settings file that could not be read is kept when the reader starts again. */
export const unreadableName = (at: Date) => `settings.unreadable-${at.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-')}.json`;

/** For tests: a step between moving the old file aside and putting the defaults in its place. */
export interface ResetSteps {
  afterArchive?: () => Promise<void>;
  install?: (path: string, text: string) => Promise<boolean>;
}

/**
 * "Start again from the defaults": only for a file that could not be read, and only from the
 * revision the reader saw (D P1 1). Nothing is ever lost (app-7 1):
 * - the defaults are checked, and sized, before anything on disk is touched;
 * - the old file gets a second name no file has yet (a link never replaces), and only then
 *   loses the name settings.json, if it is still the same file;
 * - the defaults go in only if settings.json is still absent: a repair made meanwhile stays,
 *   and the answer is a conflict;
 * - if the defaults cannot be written, the old file is put back under settings.json.
 */
export function resetSettings(p: Paths, base: string, at = new Date(), steps: ResetSteps = {}): Promise<SettingsWrite & { keptAs?: string }> {
  const file = SETTINGS(p);
  return serial(file, async () => {
    const now = readSettings(p);
    if (now.revision !== base) return { ok: false, status: 409, problems: ['changed elsewhere'], current: now };
    if (now.from !== 'unreadable') return { ok: false, status: 409, problems: ['readable'], current: now };
    const clean = pick(now.settings);
    const text = JSON.stringify(clean, null, 2) + '\n';
    const bad = validateSettings(clean);
    if (bad.length) return { ok: false, status: 500, problems: bad.map((x) => `the defaults in config/: ${x}`) };
    if (Buffer.byteLength(text) > MAX_SETTINGS_BYTES) return { ok: false, status: 500, problems: ['the defaults in config/ are too large'] };
    // a name of its own for the old file
    const first = unreadableName(at);
    let keptAs = '';
    for (let n = 1; n <= 50 && !keptAs; n++) {
      const name = n === 1 ? first : first.replace(/\.json$/, `-${n}.json`);
      if (await linkNew(file, join(p.data, 'reader', name))) keptAs = name;
    }
    if (!keptAs) return { ok: false, status: 409, problems: ['no free name for the old file'], current: now };
    const kept = join(p.data, 'reader', keptAs);
    // settings.json loses its name only if it is still the file just kept
    const [a, b] = await Promise.all([lstat(file).catch(() => null), lstat(kept)]);
    if (!a || a.ino !== b.ino || a.dev !== b.dev) return { ok: false, status: 409, problems: ['repaired'], current: readSettings(p) };
    await unlink(file);
    await steps.afterArchive?.();
    let installed: boolean;
    try {
      installed = await (steps.install ?? installNew)(file, text);
    } catch (e) {
      // the old file back where the reader looks for it (the kept copy stays too)
      await linkNew(kept, file).catch(() => {});
      throw e;
    }
    if (!installed) return { ok: false, status: 409, problems: ['repaired'], current: readSettings(p) };
    return { ok: true, settings: clean, revision: revisionOf(text), keptAs };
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
export const LINKS_MAX_BYTES = 8 * 1024 * 1024;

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
  // a cut-short last line counts: the next append closes it into a line of its own (app-6)
  return { links, damaged, full: scan.over || links.length >= MAX_LINKS || scan.lines.length + (scan.partialTail ? 1 : 0) >= LINKS_MAX_LINES };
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
    // the file with this line added must still be read back whole (F): checked here, in the same turn as the append
    const line = JSON.stringify(link);
    if (fileBytes(file) + Buffer.byteLength(line) + 2 > LINKS_MAX_BYTES) return { ok: false, full: true, problems: ['inbox: full'] };
    await appendLine(file, line);
    return { ok: true, duplicate: false };
  });
}

// ------------------------------------------------------------------ which Stet this is

const INSTALL = (p: Paths) => join(p.data, 'reader', 'install.json');
const INSTALL_ID = /^[a-z0-9]{16}$/;

/**
 * This installation's id: random, not a secret. A link kept on a device to send later is
 * bound to it, so it is never sent to another Stet at the same address without asking
 * (D). Reading never makes it; the writer does, at start and at the first write.
 */
export function readInstallation(p: Paths): string | null {
  const r = readJsonFile(INSTALL(p), 1024);
  const id = r.state === 'ok' ? (r.value as { id?: unknown } | null)?.id : null;
  return typeof id === 'string' && INSTALL_ID.test(id) ? id : null;
}

/** This installation's id, made once by the writer. */
export function ensureInstallation(p: Paths, now = new Date()): Promise<string> {
  return serial(INSTALL(p), async () => {
    const had = readInstallation(p);
    if (had) return had;
    const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const id = [...randomBytes(16)].map((b) => a[b % 36]).join('');
    await writeAtomic(INSTALL(p), JSON.stringify({ id, createdAt: now.toISOString() }) + '\n');
    return id;
  });
}
