// Settings as the reader changes them: each change is a function from the settings to new
// settings (or the reason it cannot be made, said beside the field), checked as the shared
// validator checks them. And the words Settings uses for health, runs and sent links.
// Shared by the server and the page; no DOM.

import { addedSourceProblem, isPublicHttpUrl, validateSettings, type AddedType, type InboxLink, type InboxState, type RunStatus, type Settings, type SourceStatus } from '../../../../shared/settings.ts';
import { plural, dayMonthOf, zonedTime, zoneName, longDate } from '../edition/format.ts';
import { localDateIn, localToUtc } from '../../../../shared/time.ts';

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
  if (n > MAX_ON) return { error: 'At most five can be on. Switch one off first.', field: `topic-${i}` };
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

const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** `user-` and ten random lower-case letters or digits. */
export function opaqueId(): string {
  const b = new Uint8Array(10);
  crypto.getRandomValues(b);
  return `user-${[...b].map((x) => ALNUM[x % 36]).join('')}`;
}


/** The address as Stet stores it for its type, or the reason it will not do. */
const SOURCE_SAYS: Record<string, string> = {
  'Paste a link first.': 'Give the address first.',
  'That address is on a private network or on this computer, which Stet does not read. Send a link to a page on the public web.': 'Stet does not read private or local addresses. Give one on the public web.',
  'That link is longer than 2,000 characters. Send a shorter address for the same page.': 'That address is over 2,000 characters. Give a shorter one.',
};

export function sourceUrl(type: AddedType, raw: string): { url: string; name: string } | { error: string } {
  let text = raw.trim();
  if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  const why = linkProblem(text);
  // said in two lines at most under the field, even at 320 wide (impeccable app-7 d)
  if (why) return { error: SOURCE_SAYS[why] ?? why };
  const u = new URL(text);
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (type === 'feed') {
    // a GitHub feed (releases, commits, tags) is named for its repository, as a GitHub source is (J)
    const repo = host === 'github.com' ? /^\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/.*)?$/.exec(u.pathname) : null;
    return { url: u.href, name: repo ? `${repo[1]}/${repo[2]}` : host };
  }
  if (type === 'github') {
    if (host !== 'github.com') return { error: KIND_WRONG.github };
    const m = /^\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(u.pathname);
    if (!m) return { error: KIND_WRONG.github };
    return { url: `https://github.com/${m[1]}/${m[2]}`, name: `${m[1]}/${m[2]}` };
  }
  if (host !== 'youtube.com') return { error: KIND_WRONG.youtube };
  const ch = /^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/.*)?$/.exec(u.pathname);
  if (ch) return { url: `https://www.youtube.com/channel/${ch[1]}`, name: `YouTube channel ${ch[1]}` };
  const at = /^\/@([A-Za-z0-9._-]{3,30})(?:\/.*)?$/.exec(u.pathname);
  if (at) return { url: `https://www.youtube.com/@${at[1]}`, name: `@${at[1]}` };
  return { error: KIND_WRONG.youtube };
}

const KIND_WRONG: Record<AddedType, string> = {
  feed: 'That address cannot be read as a feed. Give the address of an RSS or Atom feed, or of a blog that has one.',
  github: 'That address is not a GitHub repository. Give it as github.com/owner/repository.',
  youtube: 'That address is not a YouTube channel. Give it as youtube.com/@name or youtube.com/channel/UC….',
};

export function addSource(s: Settings, add: { type: AddedType; url: string; name: string }, now = new Date()): Change {
  if (!['feed', 'github', 'youtube'].includes(add.type)) return { error: 'Pick what kind of source it is.', field: 'url' };
  if (s.sourcesAdded.length >= 40) return { error: 'You can add at most 40 sources. Remove one first.', field: 'url' };
  let text = add.url.trim();
  if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  // the pipeline's own check (shared/settings.ts): what it would refuse is said here, before saving
  const problem = isPublicHttpUrl(text) ? addedSourceProblem({ type: add.type, url: text }) : null;
  if (problem === 'x-not-followable') return { error: 'X accounts cannot be followed. Send single posts as links instead.', field: 'url' };
  const u = sourceUrl(add.type, add.url);
  if ('error' in u) return { error: u.error, field: 'url' };
  if (addedSourceProblem({ type: add.type, url: u.url })) return { error: KIND_WRONG[add.type], field: 'url' };
  if (s.sourcesAdded.some((a) => a.url === u.url)) return { error: 'That address is already in your sources.', field: 'url' };
  const name = add.name.trim().replace(/\s+/g, ' ') || u.name;
  if (name.length > 80) return { error: 'A name is at most 80 characters.', field: 'name' };
  // an opaque id: nothing the reader typed ever goes into it (it is used in file names,
  // element ids and the pipeline's records)
  let id = opaqueId();
  while (s.sourcesAdded.some((a) => a.id === id)) id = opaqueId();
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
/** When the next edition is due: the next time the clock in its zone reads its time (shared/time.ts, as the scheduler reads it). */
export function nextReadyAt(s: Pick<Settings, 'time' | 'timezone'>, now = new Date()): Date {
  const today = localDateIn(now.getTime(), s.timezone);
  const [y, m, d] = today.split('-').map(Number);
  for (let k = 0; k < 3; k++) {
    const day = new Date(Date.UTC(y, m - 1, d + k)).toISOString().slice(0, 10);
    const t = localToUtc(day, s.time, s.timezone);
    if (t > now.getTime()) return new Date(t);
  }
  return new Date(now.getTime() + 86_400_000);
}
export function nextReady(s: Pick<Settings, 'time' | 'timezone'>, now = new Date()): string {
  const t = nextReadyAt(s, now).toISOString();
  const day = localDateIn(Date.parse(t), s.timezone);
  return `${longDate(day).replace(/ (\d+) /, ' $1 ')}, ${zonedTime(t, s.timezone)}`;
}

/** A zone's name in the pieces it may break between: after "/" and "_", never inside a word (J). */
export function zoneParts(label: string): string[] {
  return label.split(/(?<=[/_])/);
}

/** The edition, in one sentence (H): "Next edition Monday 7 December at 07:00 GMT+5, up to 6 stories." */
export function editionSummary(s: Pick<Settings, 'time' | 'timezone' | 'depth'>, now = new Date()): string {
  const [day, time] = nextReady(s, now).split(', ');
  return `Next edition ${day} at ${time}, up to ${s.depth} stories.`;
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
  /** its page's title, when the edition Today shows read it */
  title?: string;
}

/** The edition Today shows, as far as a sent link's place needs it. */
export interface Shown {
  date: string;
  stories: Set<string>;
  trims: Set<string>;
  rest: boolean;
  /** the rest's rows by address, to link a sent link to its own row */
  restIds?: Map<string, string>;
  /** the titles the edition gives addresses it read (cut rows, The rest), to name a sent link by its page */
  titles?: Map<string, string>;
}

/** An address as a short name: its host and the start of its path; the whole address stays the link (app-6, E). */
export function shortAddress(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    return host + (path.length > 28 ? `${path.slice(0, 28)}…` : path);
  } catch {
    return url;
  }
}

const WHERE_WORDS = { story: 'as a story', cut: 'and cut', rest: 'into The rest' } as const;

function placeOf(st: InboxState['links'][string] | undefined, shown: Shown | null, url = ''): LinkRow['place'] {
  if (!st || st.status !== 'read' || !shown || st.edition !== shown.date) return undefined;
  if (st.where === 'story' && st.storyId && shown.stories.has(st.storyId)) return { href: `/#${st.storyId}`, text: "In today's edition" };
  // the row itself, even in the closed list or behind "Show more": Today opens both to reach it
  if (st.where === 'cut' && st.trimId && shown.trims.has(st.trimId)) return { href: `/#trim-${encodeURIComponent(st.trimId)}`, text: 'In the cut list' };
  if (st.where === 'cut' && !st.trimId) return { href: '/#cut', text: 'In the cut list' };
  const row = shown.restIds?.get(url);
  if (st.where === 'rest' && shown.rest) return { href: row ? `/rest#ri-${encodeURIComponent(row)}` : '/rest', text: 'In The rest' };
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
      const place = placeOf(st, shown, l.url);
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
      const title = shown?.titles?.get(l.url);
      return { url: l.url, addedAt: l.addedAt, ...(l.note ? { note: l.note } : {}), status, words, ...(place ? { place } : {}), ...(title ? { title } : {}) };
    });
}

// ------------------------------------------------------------------ needs a look

const SHORT: Record<string, string> = {
  timeout: 'no answer in time',
  'not-a-feed': 'not a feed',
  'not-public': 'address not public',
  dns: 'address leads nowhere',
  'too-big': 'page too large',
  'bad-content': 'reply unreadable',
  'parse-error': 'reply unreadable',
  redirect: 'sent somewhere Stet does not follow',
  tls: 'secure connection failed',
  network: 'network failed',
  unsupported: 'not a kind Stet reads',
};

function shortError(code: string | undefined): string {
  const http = /^http-(\d{3})$/.exec(code ?? '');
  if (http) {
    const n = Number(http[1]);
    return n === 404 || n === 410 ? 'page missing' : n === 401 || n === 403 ? `site refused (${n})` : n === 429 ? 'asked to slow down' : n >= 500 ? `site error (${n})` : `answered ${n}`;
  }
  return (code && SHORT[code]) || 'failed';
}

/**
 * A source that needs a look, in one short line for a list ("page missing on 4 runs"),
 * and its last good read under it; or null when it is fine (or off). Failing and
 * publishing less often are told apart.
 */
export function diagnosis(src: SourceStatus, zone: string, now = new Date()): { kind: 'failing' | 'quiet'; line: string; last: string } | null {
  if (!src.on) return null;
  // a read the same day as now says its time too, so a failure after it reads in order (app-6, E)
  const day = (iso: string) => {
    const d = dayMonthOf(iso, zone).replace(' ', '\u00a0');
    return d === dayMonthOf(now.toISOString(), zone).replace(' ', '\u00a0') ? `${d} at\u00a0${zonedTime(iso, zone).split(' ')[0]}` : d;
  };
  const quiet = src.health === 'quiet' || src.lastError === 'quiet-7-days';
  // lastOk is the last run that read it without trouble, not when it last published
  if (quiet) return { kind: 'quiet', line: 'nothing new for over a week', last: src.lastOk ? `Read without trouble on ${day(src.lastOk)}.` : 'Nothing read yet.' };
  const failing = src.health === 'failing' || !!src.lastError;
  if (!failing) return null;
  const n = src.failures ?? (src.lastError === 'failed-3-runs' ? 3 : 1);
  const what = src.lastError === 'failed-3-runs' ? 'failed' : shortError(src.lastError);
  return { kind: 'failing', line: `${what} on ${n > 1 ? `${n} runs` : 'the last run'}`, last: src.lastOk ? `Last good read ${day(src.lastOk)}.` : 'Never read.' };
}

/** What differs between the settings this page had and the ones another device saved, in plain words. */
export function settingsDiff(was: Settings, now: Settings): string[] {
  const out: string[] = [];
  if (was.depth !== now.depth) out.push(`Stories in an edition: ${now.depth} (was ${was.depth}).`);
  if (was.time !== now.time) out.push(`Ready by: ${now.time} (was ${was.time}).`);
  if (was.timezone !== now.timezone) out.push(`Time zone: ${now.timezone} (was ${was.timezone}).`);
  now.topics.forEach((t, i) => {
    const o = was.topics[i];
    if (!o) return void out.push(`New topic: ${t.name}.`);
    if (o.name !== t.name) out.push(`Topic renamed: ${t.name} (was ${o.name}).`);
    if (o.on !== t.on) out.push(`${t.name}: ${t.on ? 'on' : 'off'}.`);
    if (keywordsText(o.keywords) !== keywordsText(t.keywords)) out.push(`${t.name}: its words changed.`);
  });
  const off = (s: Settings) => new Set(s.sourcesOff);
  const turnedOff = now.sourcesOff.filter((id) => !off(was).has(id)).length;
  const turnedOn = was.sourcesOff.filter((id) => !off(now).has(id)).length;
  if (turnedOff) out.push(`${plural(turnedOff, 'source', 'sources')} switched off.`);
  if (turnedOn) out.push(`${plural(turnedOn, 'source', 'sources')} switched on.`);
  const added = now.sourcesAdded.filter((a) => !was.sourcesAdded.some((b) => b.id === a.id));
  const removed = was.sourcesAdded.filter((a) => !now.sourcesAdded.some((b) => b.id === a.id));
  for (const a of added) out.push(`Added: ${a.name}.`);
  for (const a of removed) out.push(`Removed: ${a.name}.`);
  return out;
}

/**
 * Why a link is not taken, in plain words, or null when it is a public web address
 * (review 4, F15): each cause its own sentence, never "a private network" for a link
 * that is not a web link at all.
 */
export function linkProblem(v: string): string | null {
  if (isPublicHttpUrl(v) && isPublicHttpUrl(new URL(v).href)) return null;
  if (!v.trim()) return 'Paste a link first.';
  // as it is sent: encoded, a path can grow past the limit (P3 11)
  if (v.length > 2000 || (isPublicHttpUrl(v) && new URL(v).href.length > 2000)) return 'That link is longer than 2,000 characters. Send a shorter address for the same page.';
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return 'That is not a whole web address. Give the whole link, starting with https://.';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Stet takes only web links, starting with https:// or http://.';
  if (u.username || u.password) return 'That link has a name or password in it. Send it without them.';
  if (/\s/.test(v)) return 'That is not one web address: it has spaces in it.';
  if (u.port) return 'That link names a port. Stet reads pages on the usual web ports only.';
  return 'That address is on a private network or on this computer, which Stet does not read. Send a link to a page on the public web.';
}
