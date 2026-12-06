// Settings as the reader changes them: each change is a function from the settings to new
// settings (or the reason it cannot be made, said beside the field), checked as the shared
// validator checks them. And the words Settings uses for health, runs and sent links.
// Shared by the server and the page; no DOM.

import { isPublicHttpUrl, validateSettings, type AddedType, type InboxLink, type InboxState, type RunStatus, type Settings, type SourceStatus } from '../../../../shared/settings.ts';
import { plural, dayMonthOf, zonedTime, zoneName, longDate } from '../edition/format.ts';

export type Change = { settings: Settings; error?: undefined; field?: undefined } | { settings?: undefined; error: string; field?: string };

const MAX_ON = 5;

function done(next: Settings, field?: string): Change {
  const p = validateSettings(next);
  if (!p.length) return { settings: next };
  const f = fieldProblems(p);
  const [k, v] = Object.entries(f)[0];
  return { error: v, field: field ?? k };
}

// ------------------------------------------------------------------ edition

export function setTime(s: Settings, time: string): Change {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: 'Give a time as hours and minutes, like 07:00.', field: 'time' };
  return done({ ...s, time }, 'time');
}

export function setZone(s: Settings, timezone: string): Change {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    return { error: 'Pick a time zone from the list.', field: 'timezone' };
  }
  return done({ ...s, timezone }, 'timezone');
}

export function setDepth(s: Settings, depth: number): Change {
  if (!Number.isInteger(depth) || depth < 3 || depth > 9) return { error: 'An edition has 3 to 9 stories.', field: 'depth' };
  return done({ ...s, depth }, 'depth');
}

// ------------------------------------------------------------------ topics

export function parseKeywords(text: string): string[] {
  const out: string[] = [];
  for (const w of text.split(',')) {
    const k = w.trim().replace(/\s+/g, ' ').toLowerCase();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

export function keywordsText(list: string[]): string {
  return list.join(', ');
}

const withTopic = (s: Settings, i: number, f: (t: Settings['topics'][number]) => Settings['topics'][number]) => ({ ...s, topics: s.topics.map((t, j) => (j === i ? f(t) : t)) });

export function setTopicOn(s: Settings, i: number, on: boolean): Change {
  if (!s.topics[i]) return { error: 'There is no such topic.', field: `topic-${i}` };
  const n = s.topics.filter((t, j) => (j === i ? on : t.on)).length;
  if (n > MAX_ON) return { error: 'At most five topics can be on. Switch one off first.', field: `topic-${i}` };
  if (n < 1) return { error: 'At least one topic stays on.', field: `topic-${i}` };
  return done(withTopic(s, i, (t) => ({ ...t, on })), `topic-${i}`);
}

export function renameTopic(s: Settings, i: number, raw: string): Change {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'A topic needs a name.', field: `topic-${i}` };
  if (name.length > 28) return { error: 'A topic name is at most 28 characters.', field: `topic-${i}` };
  if (s.topics.some((t, j) => j !== i && t.name.toLowerCase() === name.toLowerCase())) return { error: 'Another topic already has that name.', field: `topic-${i}` };
  return done(withTopic(s, i, (t) => ({ ...t, name })), `topic-${i}`);
}

export function setKeywords(s: Settings, i: number, text: string): Change {
  const keywords = parseKeywords(text);
  if (keywords.length > 40) return { error: 'At most 40 words for a topic.', field: `words-${i}` };
  if (keywords.some((k) => k.length > 40)) return { error: 'Each word or phrase is at most 40 characters.', field: `words-${i}` };
  return done(withTopic(s, i, (t) => ({ ...t, keywords })), `words-${i}`);
}

// ------------------------------------------------------------------ sources

export function setSourceOn(s: Settings, id: string, on: boolean): Change {
  const rest = s.sourcesOff.filter((x) => x !== id);
  return done({ ...s, sourcesOff: on ? rest : [...rest, id] }, `source-${id}`);
}

const slug = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'source';

/** The address as Stet stores it for its type, or the reason it will not do. */
export function sourceUrl(type: AddedType, raw: string): { url: string; name: string } | { error: string } {
  let text = raw.trim();
  if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  if (!isPublicHttpUrl(text)) return { error: 'Give a public web address, starting with https://. Addresses on a private network are not read.' };
  const u = new URL(text);
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (type === 'feed') return { url: u.href, name: host };
  if (type === 'github') {
    if (host !== 'github.com') return { error: 'A GitHub repository lives on github.com.' };
    const m = /^\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(u.pathname);
    if (!m) return { error: 'Give the repository address, as github.com/owner/repository.' };
    return { url: `https://github.com/${m[1]}/${m[2]}`, name: `${m[1]}/${m[2]}` };
  }
  if (host !== 'youtube.com') return { error: 'A YouTube channel lives on youtube.com.' };
  const ch = /^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/.*)?$/.exec(u.pathname);
  if (ch) return { url: `https://www.youtube.com/channel/${ch[1]}`, name: `YouTube channel ${ch[1]}` };
  const at = /^\/@([A-Za-z0-9._-]{3,30})(?:\/.*)?$/.exec(u.pathname);
  if (at) return { url: `https://www.youtube.com/@${at[1]}`, name: `@${at[1]}` };
  return { error: 'Give the channel address, as youtube.com/@name or youtube.com/channel/UC…, not a video.' };
}

export function addSource(s: Settings, add: { type: AddedType; url: string; name: string }, now = new Date()): Change {
  if (!['feed', 'github', 'youtube'].includes(add.type)) return { error: 'Pick what kind of source it is.', field: 'add-type' };
  if (s.sourcesAdded.length >= 40) return { error: 'You can add at most 40 sources. Remove one first.', field: 'add-url' };
  const u = sourceUrl(add.type, add.url);
  if ('error' in u) return { error: u.error, field: 'url' };
  if (s.sourcesAdded.some((a) => a.url === u.url)) return { error: 'That address is already in your sources.', field: 'url' };
  const name = add.name.trim().replace(/\s+/g, ' ') || u.name;
  if (name.length > 80) return { error: 'A name is at most 80 characters.', field: 'name' };
  const stem = `user-${slug(`${add.type}-${name}`)}`;
  let id = stem;
  for (let n = 2; s.sourcesAdded.some((a) => a.id === id); n++) id = `${stem}-${n}`;
  return done({ ...s, sourcesAdded: [...s.sourcesAdded, { id, name, type: add.type, url: u.url, addedAt: now.toISOString() }] }, 'url');
}

export function removeSource(s: Settings, id: string): Change {
  if (!s.sourcesAdded.some((a) => a.id === id)) return { error: 'Only a source you added can be removed. Switch it off instead.', field: `source-${id}` };
  return done({ ...s, sourcesAdded: s.sourcesAdded.filter((a) => a.id !== id), sourcesOff: s.sourcesOff.filter((x) => x !== id) }, `source-${id}`);
}

// ------------------------------------------------------------------ the validator's problems, beside their fields

const WORDS: [RegExp, string, string][] = [
  [/^time:/, 'time', 'Give a time as hours and minutes, like 07:00.'],
  [/^timezone:/, 'timezone', 'Pick a time zone from the list.'],
  [/^depth:/, 'depth', 'An edition has 3 to 9 stories.'],
  [/^topics\[(\d+)\]\.name: duplicate/, 'topic-$1', 'Another topic already has that name.'],
  [/^topics\[(\d+)\]\.name/, 'topic-$1', 'A topic needs a name of at most 28 characters.'],
  [/^topics\[(\d+)\]\.keywords/, 'words-$1', 'At most 40 words, each at most 40 characters.'],
  [/^topics: one to five/, 'topics', 'One to five topics are on at a time.'],
  [/^topics:/, 'topics', 'At most 12 topics.'],
  [/^sourcesAdded\[(\d+)\]\.url/, 'added-$1', 'Its address is not a public web address.'],
  [/^sourcesAdded\[(\d+)\]/, 'added-$1', 'This added source is not whole.'],
  [/^sourcesAdded:/, 'url', 'At most 40 added sources.'],
  [/^sourcesOff:/, 'sources', 'The list of sources switched off is not whole.'],
];

/** Each problem from validateSettings in plain words, keyed by the field it belongs to; the rest under "form". */
export function fieldProblems(problems: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of problems) {
    const hit = WORDS.find(([re]) => re.test(p));
    if (hit) {
      const key = p.replace(new RegExp(`${hit[0].source}.*$`), hit[1]);
      out[key] ??= hit[2];
    } else out.form = out.form ? `${out.form} ${p}.` : `Stet could not use these settings: ${p}.`;
  }
  return out;
}

// ------------------------------------------------------------------ words

const CODES: Record<string, string> = {
  timeout: 'it did not answer in time',
  'not-a-feed': 'the address is not a feed',
  'not-public': 'the address is not public, so Stet does not read it',
  dns: 'the address does not lead to a server',
  'too-big': 'the page was too large to read',
  'bad-content': 'what came back could not be read',
  'parse-error': 'what came back could not be read',
  redirect: 'the address sent Stet somewhere it does not follow',
  'tls': 'its secure connection failed',
  'writer-timeout': 'the writer took too long',
  'writer-failed': 'the writer failed',
  'verifier-failed': 'the fact check could not run',
  'invalid-edition': 'the edition it made failed its checks',
  'no-items': 'there was nothing new to read',
  locked: 'another run was still going',
  'failed-3-runs': 'it failed three runs in a row',
  'quiet-7-days': 'nothing new for seven days, though it used to publish every week',
  unsupported: 'Stet cannot read this kind of link yet',
  network: 'the network failed on the way',
};

const WARNINGS: Record<string, string> = {
  'settings-invalid': 'Your last change could not be used; the defaults ran.',
};

export function errorWords(code: string): string {
  const http = /^http-(\d{3})$/.exec(code);
  if (http) {
    const n = Number(http[1]);
    if (n === 404 || n === 410) return `the page was not found (${n})`;
    if (n === 401 || n === 403) return `the site refused (${n})`;
    if (n === 429) return `the site asked Stet to slow down (${n})`;
    if (n >= 500) return `the site had an error (${n})`;
    return `the site answered ${n}`;
  }
  return CODES[code] ?? `an error Stet has no words for yet ("${code}")`;
}

const FLAGS = new Set(['failed-3-runs', 'quiet-7-days']);

export function healthWords(src: SourceStatus, zone: string, _now = new Date()): { state: 'ok' | 'failed' | 'flagged' | 'off' | 'new'; text: string } {
  const last = src.lastOk ? `Last read ${dayMonthOf(src.lastOk, zone).replace(' ', ' ')}.` : 'Never read yet.';
  if (!src.on) return { state: 'off', text: 'Off. The next edition leaves it out.' };
  const n = src.failures ?? 0;
  if (src.health === 'failing') return { state: 'flagged', text: `Failed the last ${n > 1 ? `${n} runs` : 'three runs'}${src.lastError ? `: ${errorWords(src.lastError)}` : ''}. ${last}` };
  if (src.health === 'quiet') return { state: 'flagged', text: `Nothing new for a week, though it used to publish every week. ${src.lastOk ? `Read at ${zonedTime(src.lastOk, zone).split(' ')[0]}.` : last}` };
  if (src.lastError && n > 1) return { state: 'failed', text: `Failed the last ${n} runs: ${errorWords(src.lastError)}. ${last}` };
  if (src.lastError && FLAGS.has(src.lastError)) return { state: 'flagged', text: `Flagged: ${errorWords(src.lastError)}. ${last}` };
  if (src.lastError) return { state: 'failed', text: `Failed on the last run: ${errorWords(src.lastError)}. ${last}` };
  if (src.lastOk) return { state: 'ok', text: `Read at ${zonedTime(src.lastOk, zone).split(' ')[0]}, ${plural(src.itemsInWindow, 'item', 'items')} in the window.` };
  return { state: 'new', text: 'Not read yet. The next run reads it.' };
}

const at = (iso: string, zone: string) => `${zonedTime(iso, zone)} on ${dayMonthOf(iso, zone).replace(' ', ' ')}`;

export function runWords(s: RunStatus, zone: string): string {
  if (!s.finishedAt) return `A run started at ${at(s.startedAt, zone)} and has not finished.`;
  const warned = (s.warnings ?? []).map((w) => WARNINGS[w] ?? `A warning Stet has no words for yet ("${w}").`);
  const tail = warned.length ? ` ${warned.join(' ')}` : '';
  if (s.ok) return `The last run finished at ${at(s.finishedAt, zone)}${s.number ? ` and made No. ${s.number}` : ''}.${tail}`;
  const next = s.gaveUp
    ? "Today's edition failed three times. It will try again tomorrow."
    : s.attempts
      ? `That was try ${s.attempts} of 3; the next check tries again.`
      : 'It is tried again at the next check, at most twice.';
  return `The last run failed at ${at(s.finishedAt, zone)}: ${errorWords(s.error ?? 'unknown')}. ${next}${tail}`;
}

/** The offset of a zone at an instant, in minutes east of UTC. */
function offset(zone: string, t: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(t / 60_000) * 60_000) / 60_000);
}

/** When the next edition should be ready: the next time the clock in the reader's zone reads the edition time. */
export function nextReadyAt(s: Pick<Settings, 'time' | 'timezone'>, now = new Date()): Date {
  const [hh, mm] = s.time.split(':').map(Number);
  const local = new Date(now.getTime() + offset(s.timezone, now.getTime()) * 60_000);
  for (let d = 0; d < 3; d++) {
    const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + d, hh, mm);
    const t = guess - offset(s.timezone, guess) * 60_000;
    if (t > now.getTime()) return new Date(t);
  }
  return new Date(now.getTime() + 86_400_000);
}

/** "Monday 7 December, 07:00 GMT+5". */
export function nextReady(s: Pick<Settings, 'time' | 'timezone'>, now = new Date()): string {
  const t = nextReadyAt(s, now).toISOString();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  return `${longDate(day).replace(/ (\d+) /, ' $1 ')}, ${zonedTime(t, s.timezone)}`;
}

/** "Asia/Tashkent, GMT+5" for the time zone list; UTC is just "UTC". */
export function zoneLabel(zone: string, now = new Date()): string {
  const n = zoneName(now.toISOString(), zone);
  return n === zone ? zone : `${zone}, ${n}`;
}

export interface LinkRow {
  url: string;
  addedAt: string;
  note?: string;
  status: 'waiting' | 'read' | 'failed';
  words: string;
  /** where a read link ended, while that edition is the one Today shows */
  place?: { href: string; text: string };
}

/** The edition Today shows, as far as a sent link's place needs it. */
export interface Shown {
  date: string;
  stories: Set<string>;
  trims: Set<string>;
  rest: boolean;
}

const WHERE_WORDS = { story: 'as a story', cut: 'and cut', rest: 'into The rest' } as const;

function placeOf(st: InboxState['links'][string] | undefined, shown: Shown | null): LinkRow['place'] {
  if (!st || st.status !== 'read' || !shown || st.edition !== shown.date) return undefined;
  if (st.where === 'story' && st.storyId && shown.stories.has(st.storyId)) return { href: `/#${st.storyId}`, text: "In today's edition" };
  // the row itself may sit in the closed list or behind "Show more": the list is the place
  if (st.where === 'cut' && (!st.trimId || shown.trims.has(st.trimId))) return { href: '/#cut', text: 'In the cut list' };
  if (st.where === 'rest' && shown.rest) return { href: '/rest', text: 'In The rest' };
  return undefined;
}

/** Links the reader sent, newest first, one row per address, with the pipeline's word on each. */
export function linkRows(links: InboxLink[], state: InboxState | null, shown: Shown | null = null): LinkRow[] {
  const latest = new Map<string, InboxLink>();
  for (const l of links) {
    const had = latest.get(l.url);
    if (!had || Date.parse(l.addedAt) > Date.parse(had.addedAt)) latest.set(l.url, had ? { ...l, note: l.note ?? had.note } : l);
  }
  return [...latest.values()]
    .sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt))
    .map((l) => {
      const st = state?.links[l.url];
      const status = st?.status ?? 'waiting';
      const place = placeOf(st, shown);
      // said in words only when it cannot be linked
      const where = !place && st?.where && st.where in WHERE_WORDS ? `, ${WHERE_WORDS[st.where]}` : '';
      const words =
        status === 'read'
          ? st?.edition && /^\d{4}-\d{2}-\d{2}$/.test(st.edition)
            ? `Read for the edition of ${longDate(st.edition).replace(/^\S+ /, '').replace(' ', ' ')}${where}.`
            : `Read for an edition${where}.`
          : status === 'failed'
            ? `Could not be read: ${errorWords(st?.error ?? 'unknown')}.`
            : 'Waiting for the next edition.';
      return { url: l.url, addedAt: l.addedAt, ...(l.note ? { note: l.note } : {}), status, words, ...(place ? { place } : {}) };
    });
}
