// The rest (the deeper layer of an edition): what a row says at a glance and how the
// sections read. Shared by the server and the page; no DOM.

import type { RestItem, RestKind, RestSection } from '$shared/edition.ts';
import type { SavedEdition, SavedItem } from '$lib/save/store.ts';
import { plural, dayMonthOf, clock, dayMonth } from '../edition/format.ts';

export const REST_ORDER: RestKind[] = ['threads', 'videos', 'changelogs', 'repos'];

const NAMES: Record<RestKind, string> = { threads: 'Threads', videos: 'Videos', changelogs: 'Changelogs', repos: 'Repositories' };
const NOUNS: Record<RestKind, [string, string]> = {
  threads: ['thread', 'threads'],
  videos: ['video', 'videos'],
  changelogs: ['changelog', 'changelogs'],
  repos: ['repository', 'repositories'],
};

export function sectionName(kind: RestKind): string {
  return NAMES[kind];
}

export interface Shown {
  kind: RestKind;
  name: string;
  items: RestItem[];
  more: number;
  /** everything seen of this kind: listed and not */
  total: number;
}

/** The four sections in a fixed order (a kind the edition left out is empty), or null when the edition has no rest. */
export function restSections(e: { rest?: RestSection[] }): Shown[] | null {
  if (!Array.isArray(e.rest)) return null;
  return REST_ORDER.map((kind) => {
    const s = e.rest!.find((x) => x.kind === kind);
    const items = s?.items ?? [];
    const more = s?.more ?? 0;
    return { kind, name: NAMES[kind], items, more, total: items.length + more };
  });
}

/** "40 threads, 8 videos, 17 changelogs and 11 repositories". */
export function restSummary(sections: Shown[]): string {
  const parts = sections.map((s) => plural(s.total, NOUNS[s.kind][0], NOUNS[s.kind][1]));
  if (sections.every((s) => s.total === 0)) return 'nothing of any kind';
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** When it was published, in the edition's zone: the time on the edition's day, a day and time before it. */
export function when(iso: string | undefined, zone: string, editionDate: string): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  const day = dayMonthOf(iso, zone);
  const t = clock(iso, zone);
  return day === dayMonth(editionDate) ? t : `${day}, ${t}`;
}

export interface Meta {
  /** in Threads only: a single post or a thread */
  what: string;
  who: string;
  when: string;
  count: string;
  note: string;
}

/** What a row says under its title: what it is (where the section does not say), who, when, how many, its note. */
export function rowMeta(item: RestItem, kind: RestKind, zone: string, editionDate: string): Meta {
  const by = item.by?.trim() ?? '';
  const name = item.source.trim();
  const bare = (s: string) => s.replace(/^@/, '').toLowerCase();
  const who = by ? (bare(name) === bare(by) ? by : `${name} ${by}`) : name;
  const count =
    item.count === undefined
      ? ''
      : kind === 'repos'
        ? `Linked by ${plural(item.count, 'item', 'items')}`
        : kind === 'changelogs'
          ? `${plural(item.count, 'release', 'releases')}${item.versions?.trim() ? `, ${item.versions.trim()}` : ''}`
          : '';
  // a changelog whose title already names it ("Gemini API changelog, 5 December") is not named twice
  const named = kind === 'changelogs' && !by && item.title.toLowerCase().includes(name.toLowerCase());
  return {
    what: kind === 'threads' ? (item.kind === 'thread' ? 'Thread' : 'Post') : '',
    who: named ? '' : who,
    when: when(item.published, zone, editionDate),
    count,
    note: item.note?.trim() ?? '',
  };
}

/**
 * How the sections are ordered, in words that are true of this edition: newest first when
 * every section runs from the newest down, else in the order the run ranked them.
 */
export function orderWords(sections: { items: RestItem[] }[]): string {
  const t = (i: RestItem) => (i.published ? Date.parse(i.published) : NaN);
  const newest = sections.every((s) => s.items.every((it, i) => i === 0 || !(t(it) > t(s.items[i - 1]))));
  if (newest) return 'newest first';
  // rows already in today's edition come last in every section that has any
  const linkedLast = sections.some((s) => s.items.some((i) => i.storyId)) && sections.every((s) => s.items.every((it, i) => !s.items[i - 1]?.storyId || !!it.storyId));
  return linkedLast ? "in the order the run ranked them, with those already in today's edition last" : 'in the order the run ranked them';
}

/** What an empty section says. */
export function emptyLine(kind: RestKind, hours: number): string {
  const span = `in the ${plural(hours, 'hour', 'hours')} before this edition`;
  if (kind === 'threads') return `No posts from X ${span}.`;
  if (kind === 'videos') return `No new videos from the channels Stet follows ${span}.`;
  if (kind === 'changelogs') return `No product shipped a release ${span}.`;
  return `No repository shipped or was linked twice ${span}.`;
}

/** The line under a section that lists fewer than it saw. */
export function moreLine(s: { more: number }): string {
  if (s.more <= 0) return '';
  // why they are not here, and no further: the run lists at most 40 of each kind (docs/widen.md)
  return `${plural(s.more, 'more', 'more')} ${s.more === 1 ? 'was' : 'were'} seen. The rest lists the first 40 of each kind.`;
}

/** A row of the rest as a saved item, whole: it reads on Saved after newer editions. */
export function restItem(item: RestItem, section: RestKind, edition: SavedEdition): Omit<SavedItem, 'savedAt'> {
  return {
    id: item.id,
    kind: 'rest',
    edition: { number: edition.number, date: edition.date, ...(edition.timezone ? { timezone: edition.timezone } : {}) },
    title: item.title,
    source: item.source,
    url: item.url,
    rest: { ...item, section },
  };
}
