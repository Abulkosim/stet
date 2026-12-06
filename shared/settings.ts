// What the reader can change. The app is the only writer of `data/reader/`:
// `settings.json`, `links.jsonl` (links the reader sent, one JSON object per line,
// append only), and its own session, installation and lock files. The pipeline reads
// the first two over the defaults in `config/`, and never writes there. The pipeline writes `data/catalog.json`
// (every source it knows, with its health), `data/status.json` (the last run) and
// `data/inbox/state.json` (what became of each link); the app only reads those.
// So the web service needs write access to `data/reader/` and nothing else.
// No dependencies.

export const SETTINGS_SCHEMA = 1;

export type AddedType = 'feed' | 'github' | 'youtube';

export interface AddedSource {
  id: string; // "user-" + a slug, unique
  name: string;
  type: AddedType;
  url: string; // a feed URL, a github.com/owner/repo URL, or a youtube.com channel URL
  addedAt: string; // ISO 8601
}

export interface TopicSetting {
  name: string; // plain words, at most 28 characters
  keywords: string[]; // lower-case
  on: boolean;
}

export interface Settings {
  schemaVersion: typeof SETTINGS_SCHEMA;
  timezone: string; // IANA
  time: string; // "HH:MM", when the edition should be ready, in `timezone`
  depth: number; // stories per edition, 3 to 9
  topics: TopicSetting[]; // at most five switched on
  sourcesOff: string[]; // ids of sources switched off
  sourcesAdded: AddedSource[]; // at most 40
}

export interface SourceStatus {
  id: string;
  name: string;
  type: string; // "feed", "page", "changelog", "github", "youtube", "x-links", "inbox"
  kind: string;
  org?: string;
  on: boolean;
  added: boolean; // added by the reader
  lastOk?: string; // ISO 8601
  lastError?: string; // a fixed code, e.g. "http-404", "timeout", "not-a-feed"
  itemsInWindow: number;
  health?: 'failing' | 'quiet'; // failing: three runs in a row; quiet: silent for a week when it used to publish weekly
  failures?: number; // failed runs in a row
}

export interface Catalog {
  generatedAt: string;
  sources: SourceStatus[];
  /** Plain sentences about what cannot be followed and why, shown in Settings. */
  limits: string[];
}

export interface RunStatus {
  startedAt: string;
  finishedAt?: string;
  ok: boolean;
  date: string; // the edition date the run was for
  number?: number;
  error?: string; // a fixed code
  nextDue?: string; // ISO 8601
  runId?: string;
  warnings?: string[]; // fixed codes, e.g. "settings-invalid": the reader's settings were ignored
  attempts?: number; // tries made for this date by the schedule
  gaveUp?: boolean; // the schedule stopped retrying this date
}

export interface InboxLink {
  url: string;
  addedAt: string;
  note?: string; // at most 200 characters
}

export interface InboxState {
  /** Keyed by URL. */
  links: Record<
    string,
    {
      status: 'waiting' | 'read' | 'failed';
      error?: string; // a fixed code
      edition?: string; // the date of the edition that carried it
      where?: 'story' | 'cut' | 'rest'; // where in that edition it ended
      storyId?: string;
      trimId?: string;
    }
  >;
}

function isStr(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}
function isObj(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isTimeZone(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}
/** A public http(s) URL as far as its text can say: no credentials, a dotted host, no IP literal, no port. */
export function isPublicHttpUrl(v: unknown): boolean {
  if (typeof v !== 'string' || v.length > 2000 || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password || u.port) return false;
    const h = u.hostname;
    if (!h.includes('.') || h.endsWith('.') || /^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return false;
    if (/\.(local|internal|lan|home|localhost|test|example|invalid)$/i.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Why a source the reader wants to add cannot be followed, as a fixed code, or null when
 * it can. The app checks this before saving and the pipeline before reading, so a saved
 * source is always one the pipeline accepts.
 *  - "bad-url": not a public http(s) address, or not the kind of page its type needs
 *  - "x-not-followable": X accounts cannot be followed; send single posts as links
 * A feed is any public URL. A GitHub source is github.com/owner/repo. A YouTube source
 * is a channel page (/@handle, /channel/UC…, /c/name, /user/name) or a channel feed URL.
 */
export function addedSourceProblem(a: { type?: unknown; url?: unknown }): 'bad-url' | 'x-not-followable' | null {
  if (!isPublicHttpUrl(a.url)) return 'bad-url';
  const u = new URL(a.url as string);
  const host = u.hostname.toLowerCase();
  if (/(^|\.)(x|twitter)\.com$/.test(host)) return 'x-not-followable';
  const yt = /(^|\.)youtube\.com$/.test(host);
  if (a.type === 'youtube' || (a.type === 'feed' && yt && !/^\/feeds\//.test(u.pathname))) {
    if (!yt) return 'bad-url';
    return /^\/(?:@[\w.-]{1,100}|channel\/UC[\w-]{22}|c\/[\w.-]{1,100}|user\/[\w.-]{1,100})\/?(?:videos\/?)?$/.test(u.pathname) ? null : 'bad-url';
  }
  if (a.type === 'feed' && yt) {
    const ch = u.searchParams.get('channel_id');
    return ch && /^UC[\w-]{22}$/.test(ch) ? null : 'bad-url';
  }
  if (a.type === 'feed') return null;
  if (a.type === 'github') return host === 'github.com' && /^\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}?(?:\.git)?\/?$/.test(u.pathname) ? null : 'bad-url';
  return 'bad-url';
}

/** Returns a list of problems. An empty list means the settings are valid. */
export function validateSettings(s: any): string[] {
  if (!isObj(s)) return ['settings: not an object'];
  const out: string[] = [];
  const bad = (p: string, why: string) => out.push(`${p}: ${why}`);
  if (s.schemaVersion !== SETTINGS_SCHEMA) bad('schemaVersion', `must be ${SETTINGS_SCHEMA}`);
  if (!isTimeZone(s.timezone)) bad('timezone', 'must be an IANA time zone');
  if (typeof s.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) bad('time', 'must be HH:MM');
  if (!Number.isInteger(s.depth) || s.depth < 3 || s.depth > 9) bad('depth', 'must be 3 to 9');
  if (!Array.isArray(s.topics) || s.topics.length > 12) bad('topics', 'must be a list of at most 12');
  else {
    const names = new Set<string>();
    s.topics.forEach((t: any, i: number) => {
      const p = `topics[${i}]`;
      if (!isObj(t)) return bad(p, 'not an object');
      if (!isStr(t.name) || t.name.length > 28) bad(`${p}.name`, 'needs a name of at most 28 characters');
      else if (names.has(t.name.toLowerCase())) bad(`${p}.name`, 'duplicate');
      else names.add(t.name.toLowerCase());
      if (!Array.isArray(t.keywords) || t.keywords.length > 40 || !t.keywords.every((k: any) => isStr(k) && k.length <= 40 && k === k.toLowerCase())) bad(`${p}.keywords`, 'must be at most 40 lower-case words');
      if (typeof t.on !== 'boolean') bad(`${p}.on`, 'must be true or false');
    });
    const on = s.topics.filter((t: any) => t?.on === true).length;
    if (on < 1 || on > 5) bad('topics', 'one to five must be switched on');
  }
  if (!Array.isArray(s.sourcesOff) || s.sourcesOff.length > 500 || !s.sourcesOff.every((x: any) => isStr(x) && x.length <= 120)) bad('sourcesOff', 'must be a list of source ids');
  if (!Array.isArray(s.sourcesAdded) || s.sourcesAdded.length > 40) bad('sourcesAdded', 'must be a list of at most 40');
  else {
    const ids = new Set<string>();
    s.sourcesAdded.forEach((a: any, i: number) => {
      const p = `sourcesAdded[${i}]`;
      if (!isObj(a)) return bad(p, 'not an object');
      if (!isStr(a.id) || !/^user-[a-z0-9-]{1,60}$/.test(a.id)) bad(`${p}.id`, 'must start with "user-"');
      else if (ids.has(a.id)) bad(`${p}.id`, 'duplicate');
      else ids.add(a.id);
      if (!isStr(a.name) || a.name.length > 80) bad(`${p}.name`, 'needs a name of at most 80 characters');
      if (!['feed', 'github', 'youtube'].includes(a.type)) bad(`${p}.type`, 'unknown type');
      if (!isPublicHttpUrl(a.url)) bad(`${p}.url`, 'must be a public http(s) url');
      else if (['feed', 'github', 'youtube'].includes(a.type) && addedSourceProblem(a)) bad(`${p}.url`, `cannot be followed (${addedSourceProblem(a)})`);
      if (!isStr(a.addedAt) || Number.isNaN(Date.parse(a.addedAt))) bad(`${p}.addedAt`, 'must be an ISO date');
    });
  }
  return out;
}

/** Returns a list of problems for one link the reader sent. */
export function validateInboxLink(l: any): string[] {
  if (!isObj(l)) return ['link: not an object'];
  const out: string[] = [];
  if (!isPublicHttpUrl(l.url)) out.push('link.url: must be a public http(s) url');
  if (!isStr(l.addedAt) || Number.isNaN(Date.parse(l.addedAt))) out.push('link.addedAt: must be an ISO date');
  if (l.note !== undefined && (typeof l.note !== 'string' || l.note.length > 200)) out.push('link.note: at most 200 characters');
  return out;
}
