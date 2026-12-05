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
 * - keep: words that stand (kind "stands")
 * Reading the sentence without its `del` segments must give a natural sentence
 * that names its subject and states the new state. Inline code is written
 * between backticks in any segment.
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

export interface Edition {
  schemaVersion: typeof SCHEMA_VERSION;
  number: number;
  date: string; // YYYY-MM-DD, the reader's local date of publication
  generatedAt: string; // ISO 8601
  window: { from: string; to: string };
  counts: {
    sourcesRead: number;
    itemsSeen: number;
    routine: number; // release noise: alphas, nightlies, per-package releases
    kept: number; // stories.length
    cut: number; // trims.length + routine
  };
  stories: Story[];
  trims: Trim[];
  noise: { label: string; count: number; atLeast?: boolean }[];
}

const DELTA_KINDS = ['changed', 'added', 'removed', 'stands'];
const SEGMENT_TYPES = ['text', 'del', 'ins', 'keep'];
const SOURCE_KINDS = ['blog', 'changelog', 'release', 'docs', 'paper', 'video', 'post', 'thread', 'repo'];
const EVIDENCE = ['full', 'partial', 'listing'];

function isStr(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}
function isHttpUrl(v: unknown): boolean {
  return typeof v === 'string' && /^https?:\/\/\S+$/.test(v);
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
  for (const k of ['sourcesRead', 'itemsSeen', 'routine', 'kept', 'cut']) {
    if (!Number.isInteger(c[k]) || c[k] < 0) bad(`counts.${k}`, 'must be a non-negative integer');
  }
  if (!Array.isArray(e.stories)) bad('stories', 'must be an array');
  if (!Array.isArray(e.trims)) bad('trims', 'must be an array');
  if (!Array.isArray(e.noise)) bad('noise', 'must be an array');
  if (out.length) return out;

  if (c.kept !== e.stories.length) bad('counts.kept', 'must equal stories.length');
  if (c.cut !== e.trims.length + c.routine) bad('counts.cut', 'must equal trims.length + routine');

  const topics = new Set<string>();
  const ids = new Set<string>();
  const checkSource = (s: any, path: string) => {
    if (!s || typeof s !== 'object') return bad(path, 'missing');
    if (!isStr(s.name)) bad(`${path}.name`, 'missing');
    if (!SOURCE_KINDS.includes(s.kind)) bad(`${path}.kind`, 'unknown kind');
    if (!isHttpUrl(s.url)) bad(`${path}.url`, 'must be an http(s) url');
  };
  e.stories.forEach((s: any, i: number) => {
    const p = `stories[${i}]`;
    if (!isStr(s.id)) bad(`${p}.id`, 'missing');
    else if (ids.has(s.id)) bad(`${p}.id`, 'duplicate');
    else ids.add(s.id);
    for (const k of ['topic', 'headline', 'why', 'whatChanged']) if (!isStr(s[k])) bad(`${p}.${k}`, 'missing');
    if (isStr(s.topic)) topics.add(s.topic);
    if (!Array.isArray(s.details)) bad(`${p}.details`, 'must be an array');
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
    if (types.filter((t: string) => t === 'del').length > 1) bad(`${p}.delta`, 'one struck phrase per story');
    if (types.filter((t: string) => t === 'ins').length > 1) bad(`${p}.delta`, 'one inserted phrase per story');
  });
  if (topics.size > 5) bad('stories', 'more than five topics');
  e.trims.forEach((t: any, i: number) => {
    const p = `trims[${i}]`;
    if (!isStr(t.id)) bad(`${p}.id`, 'missing');
    else if (ids.has(t.id)) bad(`${p}.id`, 'duplicate');
    else ids.add(t.id);
    for (const k of ['title', 'source', 'why']) if (!isStr(t[k])) bad(`${p}.${k}`, 'missing');
    if (!SOURCE_KINDS.includes(t.kind)) bad(`${p}.kind`, 'unknown kind');
    if (!isHttpUrl(t.url)) bad(`${p}.url`, 'must be an http(s) url');
  });
  e.noise.forEach((n: any, i: number) => {
    if (!isStr(n?.label) || !Number.isInteger(n?.count)) bad(`noise[${i}]`, 'needs label and count');
  });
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
