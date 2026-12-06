// The contract between the pipeline and the app. The pipeline writes an Edition
// as JSON; the app reads it. Both sides validate with `validateEdition`.
// No dependencies, so Node 24 can run it directly and the app can import it.

export const SCHEMA_VERSION = 1;

export type DeltaKind = 'changed' | 'added' | 'removed' | 'stands';

/**
 * One piece of a delta sentence.
 * - text: unchanged words
 * - del:  the old state, struck by the editor
 * - ins:  the new state, inserted by the editor
 * - keep: words that stand (kind "stands"); the app sets stet dots under them
 *
 * Segments are joined exactly as written, so each carries its own spaces.
 * For every kind, reading the sentence without its `del` segment must give a
 * natural, complete sentence that names its subject first and states what is
 * true now. A reader follows the pencil: what is struck is gone. So a removal
 * is written so the sentence survives the strike ("removed"), or as an
 * insertion that says it ("... drops the old cloud prompt", kind "added").
 * An `ins` segment starts at a natural boundary and carries its verb, so the
 * mark never sits in the middle of a phrase. Inline code is written between
 * backticks.
 */
export interface DeltaSegment {
  t: 'text' | 'del' | 'ins' | 'keep';
  s: string;
}

export interface Delta {
  kind: DeltaKind;
  segments: DeltaSegment[];
}

export type SourceKind = 'blog' | 'changelog' | 'release' | 'docs' | 'paper' | 'video' | 'post' | 'thread' | 'repo';

export interface SourceRef {
  name: string;
  kind: SourceKind;
  url: string;
  published?: string; // ISO 8601
  note?: string; // what this source adds, a few words
}

/**
 * How much of the primary source was read before writing.
 * - full: the whole primary text
 * - partial: part of it (truncated, or only some sections)
 * - listing: only what the feed or listing gives (for example a video with no transcript)
 * A story with evidence "listing" must not claim anything beyond that text.
 */
export type Evidence = 'full' | 'partial' | 'listing';

export interface Story {
  id: string; // stable across re-runs for the same story
  topic: string; // plain words, at most five distinct topics per edition
  headline: string; // plain title, used in lists and for assistive tech
  delta: Delta;
  why: string; // why it matters; the first one or two sentences show collapsed
  whatChanged: string;
  details: string[];
  quote?: { text: string; source: string };
  primary: SourceRef;
  alsoIn: SourceRef[];
  discussion?: { points: number; comments: number; url: string };
  evidence: Evidence;
  readMinutes: number;
}

export interface Trim {
  id: string;
  title: string;
  source: string;
  kind: SourceKind;
  url: string;
  published?: string;
  why: string; // the reason it was cut, a few words
}

/**
 * The deeper layer, to browse after the edition: everything of each type seen in
 * the window, kept or not. Built by code, no model.
 * - threads:    posts and threads from X (found through feeds that link them, or sent by the reader)
 * - videos:     new videos from followed channels; `note` says "Not transcribed" when only the listing was read
 * - changelogs: one row per product that shipped in the window: latest version, `count` releases
 * - repos:      repositories that shipped or that several items linked; `count` is how many items
 */
export type RestKind = 'threads' | 'videos' | 'changelogs' | 'repos';

export interface RestItem {
  id: string;
  title: string; // for a post: its opening words, cut at a word boundary
  source: string; // who published it: a channel, an account, a repository
  kind: SourceKind;
  url: string;
  published?: string;
  by?: string; // "@handle" for a post
  note?: string; // a few plain words: "Not transcribed", "12 min", "sent by you"
  count?: number;
  summary?: string; // one line copied from the source by code, never written by a model: for a release, the first change in its notes. At most 160 characters
  versions?: string; // changelog rows: what `count` covers, e.g. "2.1.336 to 2.1.338"
  storyId?: string; // set when this item is part of a story in today's edition
}

export interface RestSection {
  kind: RestKind;
  items: RestItem[]; // newest first, at most 40
  more: number; // how many further items were seen but not listed
}

export interface Edition {
  schemaVersion: typeof SCHEMA_VERSION;
  number: number;
  date: string; // YYYY-MM-DD, the date of publication in `timezone`
  timezone?: string; // IANA name, e.g. "Asia/Tashkent"; every time on screen is shown in it (UTC if absent)
  generatedAt: string; // ISO 8601
  window: { from: string; to: string };
  counts: {
    sourcesRead: number;
    itemsSeen: number; // kept + trims.length + routine + merged: every item is accounted for
    routine: number; // release noise: alphas, nightlies, per-package releases
    kept: number; // stories.length
    cut: number; // trims.length + routine
    merged: number; // items that were another report of a story or cut item, folded into it
  };
  stories: Story[];
  trims: Trim[];
  noise: { label: string; count: number; atLeast?: boolean }[];
  rest?: RestSection[]; // at most one section per kind; absent in editions made before the deeper layer
}

const DELTA_KINDS = ['changed', 'added', 'removed', 'stands'];
const SEGMENT_TYPES = ['text', 'del', 'ins', 'keep'];
const SOURCE_KINDS = ['blog', 'changelog', 'release', 'docs', 'paper', 'video', 'post', 'thread', 'repo'];
const EVIDENCE = ['full', 'partial', 'listing'];
const REST_KINDS = ['threads', 'videos', 'changelogs', 'repos'];

function isStr(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}
function isHttpUrl(v: unknown): boolean {
  if (typeof v !== 'string' || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.');
  } catch {
    return false;
  }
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

/** Returns a list of problems. An empty list means the edition is valid. */
export function validateEdition(e: any): string[] {
  const out: string[] = [];
  const bad = (path: string, why: string) => out.push(`${path}: ${why}`);
  if (!e || typeof e !== 'object') return ['edition: not an object'];
  if (e.schemaVersion !== SCHEMA_VERSION) bad('schemaVersion', `must be ${SCHEMA_VERSION}`);
  if (!Number.isInteger(e.number) || e.number < 1) bad('number', 'must be a positive integer');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '')) bad('date', 'must be YYYY-MM-DD');
  if (!isStr(e.generatedAt) || Number.isNaN(Date.parse(e.generatedAt))) bad('generatedAt', 'must be an ISO date');
  if (!e.window || Number.isNaN(Date.parse(e.window.from)) || Number.isNaN(Date.parse(e.window.to))) bad('window', 'needs from and to');
  const c = e.counts ?? {};
  for (const k of ['sourcesRead', 'itemsSeen', 'routine', 'kept', 'cut', 'merged']) {
    if (!Number.isInteger(c[k]) || c[k] < 0) bad(`counts.${k}`, 'must be a non-negative integer');
  }
  if (e.timezone !== undefined && !isTimeZone(e.timezone)) bad('timezone', 'must be an IANA time zone');
  if (!Array.isArray(e.stories)) bad('stories', 'must be an array');
  if (!Array.isArray(e.trims)) bad('trims', 'must be an array');
  if (!Array.isArray(e.noise)) bad('noise', 'must be an array');
  if (out.length) return out;

  if (c.kept !== e.stories.length) bad('counts.kept', 'must equal stories.length');
  if (c.cut !== e.trims.length + c.routine) bad('counts.cut', 'must equal trims.length + routine');
  if (c.itemsSeen !== c.kept + c.cut + c.merged) bad('counts.itemsSeen', 'must equal kept + cut + merged');

  const topics = new Set<string>();
  const ids = new Set<string>();
  const checkSource = (s: any, path: string) => {
    if (!s || typeof s !== 'object') return bad(path, 'missing');
    if (!isStr(s.name)) bad(`${path}.name`, 'missing');
    if (!SOURCE_KINDS.includes(s.kind)) bad(`${path}.kind`, 'unknown kind');
    if (!isHttpUrl(s.url)) bad(`${path}.url`, 'must be an http(s) url');
    if (s.published !== undefined && (!isStr(s.published) || Number.isNaN(Date.parse(s.published)))) bad(`${path}.published`, 'must be an ISO date');
    if (s.note !== undefined && !isStr(s.note)) bad(`${path}.note`, 'must be text');
  };
  e.stories.forEach((s: any, i: number) => {
    const p = `stories[${i}]`;
    if (!isObj(s)) return bad(p, 'not an object');
    if (!isStr(s.id)) bad(`${p}.id`, 'missing');
    else if (ids.has(s.id)) bad(`${p}.id`, 'duplicate');
    else ids.add(s.id);
    for (const k of ['topic', 'headline', 'why', 'whatChanged']) if (!isStr(s[k])) bad(`${p}.${k}`, 'missing');
    if (isStr(s.topic)) topics.add(s.topic);
    if (!Array.isArray(s.details) || !s.details.every(isStr)) bad(`${p}.details`, 'must be an array of strings');
    if (s.quote !== undefined && (!isObj(s.quote) || !isStr(s.quote.text) || !isStr(s.quote.source))) bad(`${p}.quote`, 'needs text and source');
    if (s.discussion !== undefined) {
      const d = s.discussion;
      if (!isObj(d) || !Number.isInteger(d.points) || d.points < 0 || !Number.isInteger(d.comments) || d.comments < 0 || !isHttpUrl(d.url)) {
        bad(`${p}.discussion`, 'needs points, comments and an http(s) url');
      }
    }
    if (!EVIDENCE.includes(s.evidence)) bad(`${p}.evidence`, 'unknown value');
    if (typeof s.readMinutes !== 'number' || s.readMinutes <= 0) bad(`${p}.readMinutes`, 'must be positive');
    checkSource(s.primary, `${p}.primary`);
    if (!Array.isArray(s.alsoIn)) bad(`${p}.alsoIn`, 'must be an array');
    else s.alsoIn.forEach((a: any, j: number) => checkSource(a, `${p}.alsoIn[${j}]`));
    const d = s.delta;
    if (!d || !DELTA_KINDS.includes(d.kind) || !Array.isArray(d.segments) || d.segments.length === 0) {
      bad(`${p}.delta`, 'needs a kind and segments');
      return;
    }
    const types = d.segments.map((g: any) => g?.t);
    d.segments.forEach((g: any, j: number) => {
      if (!SEGMENT_TYPES.includes(g?.t) || !isStr(g?.s)) bad(`${p}.delta.segments[${j}]`, 'needs t and s');
    });
    const has = (t: string) => types.includes(t);
    if (d.kind === 'changed' && !(has('del') && has('ins'))) bad(`${p}.delta`, 'changed needs del and ins');
    if (d.kind === 'added' && (!has('ins') || has('del'))) bad(`${p}.delta`, 'added needs ins and no del');
    if (d.kind === 'removed' && (!has('del') || has('ins'))) bad(`${p}.delta`, 'removed needs del and no ins');
    if (d.kind === 'stands' && (!has('keep') || has('del') || has('ins'))) bad(`${p}.delta`, 'stands needs keep only');
    for (let j = 1; j < d.segments.length; j++) {
      const a = d.segments[j - 1]?.s, b = d.segments[j]?.s;
      if (isStr(a) && isStr(b) && /[\p{L}\p{N}`]$/u.test(a) && /^[\p{L}\p{N}`]/u.test(b)) {
        bad(`${p}.delta.segments[${j}]`, 'no space between this segment and the one before');
      }
    }
    if (types.filter((t: string) => t === 'del').length > 1) bad(`${p}.delta`, 'one struck phrase per story');
    if (types.filter((t: string) => t === 'ins').length > 1) bad(`${p}.delta`, 'one inserted phrase per story');
  });
  if (topics.size > 5) bad('stories', 'more than five topics');
  e.trims.forEach((t: any, i: number) => {
    const p = `trims[${i}]`;
    if (!isObj(t)) return bad(p, 'not an object');
    if (!isStr(t.id)) bad(`${p}.id`, 'missing');
    else if (ids.has(t.id)) bad(`${p}.id`, 'duplicate');
    else ids.add(t.id);
    for (const k of ['title', 'source', 'why']) if (!isStr(t[k])) bad(`${p}.${k}`, 'missing');
    if (!SOURCE_KINDS.includes(t.kind)) bad(`${p}.kind`, 'unknown kind');
    if (!isHttpUrl(t.url)) bad(`${p}.url`, 'must be an http(s) url');
    if (t.published !== undefined && (!isStr(t.published) || Number.isNaN(Date.parse(t.published)))) bad(`${p}.published`, 'must be an ISO date');
  });
  e.noise.forEach((n: any, i: number) => {
    if (!isObj(n) || !isStr(n.label) || !Number.isInteger(n.count) || n.count < 0) return bad(`noise[${i}]`, 'needs label and count');
    if (n.atLeast !== undefined && typeof n.atLeast !== 'boolean') bad(`noise[${i}].atLeast`, 'must be true or false');
  });
  if (e.rest !== undefined) {
    if (!Array.isArray(e.rest)) bad('rest', 'must be an array');
    else {
      const seenKinds = new Set<string>();
      const restIds = new Set<string>();
      e.rest.forEach((sec: any, i: number) => {
        const p = `rest[${i}]`;
        if (!isObj(sec) || !REST_KINDS.includes(sec.kind)) return bad(p, 'unknown kind');
        if (seenKinds.has(sec.kind)) bad(p, 'one section per kind');
        seenKinds.add(sec.kind);
        if (!Number.isInteger(sec.more) || sec.more < 0) bad(`${p}.more`, 'must be a non-negative integer');
        if (!Array.isArray(sec.items) || sec.items.length > 40) return bad(`${p}.items`, 'must be an array of at most 40');
        sec.items.forEach((it: any, j: number) => {
          const q = `${p}.items[${j}]`;
          if (!isObj(it)) return bad(q, 'not an object');
          if (!isStr(it.id)) bad(`${q}.id`, 'missing');
          else if (restIds.has(it.id)) bad(`${q}.id`, 'duplicate');
          else restIds.add(it.id);
          for (const k of ['title', 'source']) if (!isStr(it[k])) bad(`${q}.${k}`, 'missing');
          if (!SOURCE_KINDS.includes(it.kind)) bad(`${q}.kind`, 'unknown kind');
          if (!isHttpUrl(it.url)) bad(`${q}.url`, 'must be an http(s) url');
          if (it.published !== undefined && (!isStr(it.published) || Number.isNaN(Date.parse(it.published)))) bad(`${q}.published`, 'must be an ISO date');
          for (const k of ['by', 'note', 'versions']) if (it[k] !== undefined && !isStr(it[k])) bad(`${q}.${k}`, 'must be text');
          if (it.summary !== undefined && (!isStr(it.summary) || it.summary.length > 160)) bad(`${q}.summary`, 'must be text of at most 160 characters');
          if (isStr(it.title) && it.title.length > 160) bad(`${q}.title`, 'at most 160 characters');
          if (it.count !== undefined && (!Number.isInteger(it.count) || it.count < 1)) bad(`${q}.count`, 'must be a positive integer');
          if (it.storyId !== undefined && !e.stories.some((s: any) => s?.id === it.storyId)) bad(`${q}.storyId`, 'no such story');
        });
      });
    }
  }
  const noiseSum = e.noise.reduce((a: number, n: any) => a + (Number.isInteger(n?.count) ? n.count : 0), 0);
  if (noiseSum !== c.routine) bad('noise', 'counts must add up to counts.routine');
  return out;
}

/** The delta sentence as plain text, without the struck words. */
export function deltaText(d: Delta): string {
  return d.segments
    .filter((g) => g.t !== 'del')
    .map((g) => g.s)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}
