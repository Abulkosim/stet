// Saved across devices, ordered by the server, not by device clocks (review 4, findings 4,
// 12 and 13). No DOM and no framework here: the server and the page share it, and it is
// tested in Node.
//
// - A device sends only what changed on it since the server last acknowledged it (a saved
//   item, or a removal), in small batches, with the server revision it last saw.
// - The server applies each change in the order it receives them: the change becomes that
//   id's newest version and gets the next server revision and the server's receipt time.
//   A change made on a device that has seen the version before it therefore always wins;
//   two devices that change one id without seeing each other: the one heard last wins.
// - The answer is every version newer than the revision the device sent, so the device
//   learns what the others did. Removals are kept 30 days by the server's clock; a device
//   that was away longer gets the whole list (`full`) and drops what is gone.
// - A device clock more than a day ahead is refused with a word to the reader; the merged
//   file has a limit in entries and in bytes, and a change that would pass it is refused,
//   never written half or over the file.

import type { SavedItem } from './store.ts';

/** One id's change on a device: saved (with the item) or removed (no item), and when, by the device's clock. */
export interface Entry {
  id: string;
  at: string;
  item?: SavedItem;
}

/** A change as the server keeps it: its revision and when the server received it. */
export interface Stored extends Entry {
  rev: number;
  got: string;
}

export interface SavedFile {
  schema: 2;
  /** the newest revision given */
  rev: number;
  /** the newest revision of a removal already forgotten: a device behind it gets the whole list */
  floor: number;
  entries: Stored[];
}

export const TOMB_DAYS = 30;
/** entries in the merged file, saved items and removals together */
export const MAX_ENTRIES = 2000;
/** the merged file, in bytes, with its final newline */
export const MAX_SAVED_BYTES = 6 * 1024 * 1024;
/** changes a device sends at once */
export const MAX_BATCH = 200;
export const MAX_BATCH_BYTES = 256 * 1024;
/** one saved item, as JSON */
export const MAX_ITEM_BYTES = 48 * 1024;
/** a device clock this far ahead of the server is not believed */
export const FUTURE_MS = 86_400_000;
const MAX_ID = 200;

const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));
const isText = (v: unknown, max = 2000) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isHttp = (v: unknown) => typeof v === 'string' && v.length <= 2000 && /^https?:\/\/[^\s]+$/.test(v);
const isRev = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The shape every saved item has, whatever its kind; the Saved page checks the rest before showing it whole. */
export function isSavedItem(v: unknown): v is SavedItem {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const i = v as Record<string, unknown>;
  const ed = i.edition as Record<string, unknown> | undefined;
  return (
    isText(i.id, MAX_ID) &&
    (i.kind === 'story' || i.kind === 'trim' || i.kind === 'rest') &&
    isIso(i.savedAt) &&
    !!ed && typeof ed === 'object' && Number.isInteger(ed.number) && typeof ed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ed.date) &&
    typeof i.title === 'string' && i.title.length <= 2000 &&
    typeof i.source === 'string' && i.source.length <= 500 &&
    isHttp(i.url)
  );
}

const fits = (item: unknown) => JSON.stringify(item).length <= MAX_ITEM_BYTES;

/** Well-formed changes from an untrusted list, or null when it is not a list or longer than `max`. */
export function cleanEntries(v: unknown, max = MAX_ENTRIES): Entry[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: Entry[] = [];
  for (const e of v) {
    if (!e || typeof e !== 'object') continue;
    const { id, at, item } = e as Record<string, unknown>;
    if (!isText(id, MAX_ID) || !isIso(at)) continue;
    if (item === undefined) out.push({ id: id as string, at: at as string });
    else if (isSavedItem(item) && item.id === id && item.savedAt === at && fits(item)) out.push({ id: id as string, at: at as string, item });
  }
  return out;
}

/** Well-formed stored versions from an untrusted list (the server's file, or its answer). */
export function cleanStored(v: unknown, max = MAX_ENTRIES): Stored[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: Stored[] = [];
  for (const e of v) {
    const [one] = cleanEntries([e], 1) ?? [];
    const { rev, got } = (e ?? {}) as Record<string, unknown>;
    if (one && isRev(rev) && isIso(got)) out.push({ ...one, rev, got });
  }
  return out;
}

export const emptyFile = (): SavedFile => ({ schema: 2, rev: 0, floor: 0, entries: [] });

/** The server's file from what is on disk: version 2 as it is, version 1 given revisions in its order; null when neither. */
export function readFile(v: unknown, now = new Date()): SavedFile | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (f.schema === 2) {
    const entries = cleanStored(f.entries);
    if (!entries || !isRev(f.rev) || !isRev(f.floor)) return null;
    return { schema: 2, rev: f.rev as number, floor: f.floor as number, entries };
  }
  if (f.schema === 1) {
    const old = cleanEntries(f.entries);
    if (!old) return null;
    const sorted = [...old].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
    const cap = now.getTime();
    const entries = sorted.map((e, i) => ({ ...e, rev: i + 1, got: new Date(Math.min(Date.parse(e.at), cap)).toISOString() }));
    return { schema: 2, rev: entries.length, floor: 0, entries };
  }
  return null;
}

export type Applied = { ok: true; file: SavedFile } | { ok: false; error: 'clock' | 'full' };

/**
 * The changes a device sent, applied in the order given: each the newest version of its
 * id, with the next revision and the server's time. Removals older than TOMB_DAYS by the
 * server's clock are forgotten. Refused whole when a time is a day or more ahead, or when
 * the file would hold more than MAX_ENTRIES.
 */
export function applyChanges(file: SavedFile, changes: Entry[], now = new Date()): Applied {
  const t = now.getTime();
  if (changes.some((c) => Date.parse(c.at) > t + FUTURE_MS)) return { ok: false, error: 'clock' };
  const got = now.toISOString();
  const byId = new Map(file.entries.map((e) => [e.id, e]));
  let rev = file.rev;
  for (const c of changes) byId.set(c.id, { ...c, rev: ++rev, got });
  let floor = file.floor;
  const cutoff = t - TOMB_DAYS * 86_400_000;
  const entries: Stored[] = [];
  for (const e of byId.values()) {
    if (!e.item && Date.parse(e.got) < cutoff) floor = Math.max(floor, e.rev);
    else entries.push(e);
  }
  if (entries.length > MAX_ENTRIES) return { ok: false, error: 'full' };
  entries.sort((a, b) => b.rev - a.rev);
  return { ok: true, file: { schema: 2, rev, floor, entries } };
}

/** What a device that last saw `since` does not have yet; the whole list when it is too far behind. */
export function changesSince(file: SavedFile, since: number): { rev: number; full: boolean; entries: Stored[] } {
  const full = since < file.floor || since > file.rev;
  return { rev: file.rev, full, entries: full ? file.entries : file.entries.filter((e) => e.rev > since) };
}

/** The file as written: JSON with a final newline. */
export const fileText = (f: SavedFile) => JSON.stringify(f) + '\n';

/** What this device holds, as entries. */
export function localEntries(items: SavedItem[], tombs: Record<string, string>): Entry[] {
  return [
    ...items.map((item) => ({ id: item.id, at: item.savedAt, item })),
    ...Object.entries(tombs)
      .filter(([id]) => !items.some((i) => i.id === id))
      .map(([id, at]) => ({ id, at })),
  ];
}

/** Batches of changes, each within MAX_BATCH entries and MAX_BATCH_BYTES. */
export function batches(changes: Entry[]): Entry[][] {
  const out: Entry[][] = [];
  let cur: Entry[] = [];
  let size = 2;
  for (const c of changes) {
    const n = JSON.stringify(c).length + 1;
    if (cur.length && (cur.length >= MAX_BATCH || size + n > MAX_BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(c);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * What to change on this device for the versions the server sent: put the items, drop the
 * removed. Ids still `pending` here (changed on this device and not yet acknowledged) are
 * left as they are; with `full`, an item the server does not list is gone.
 */
export function toApply(items: SavedItem[], remote: Stored[], pending: Set<string>, full: boolean) {
  const put: SavedItem[] = [];
  const del: string[] = [];
  const seen = new Set<string>();
  for (const e of remote) {
    seen.add(e.id);
    if (pending.has(e.id)) continue;
    const mine = items.find((i) => i.id === e.id);
    if (e.item) {
      if (!mine || mine.savedAt !== e.item.savedAt || JSON.stringify(mine) !== JSON.stringify(e.item)) put.push(e.item);
    } else if (mine) del.push(e.id);
  }
  if (full) for (const i of items) if (!seen.has(i.id) && !pending.has(i.id)) del.push(i.id);
  return { put, del };
}

/**
 * The first sync of a device (it has never been acknowledged): what it holds against the
 * whole list. A change here is sent when the server has no version of it, or when it was
 * made after the server received its version; otherwise the server's version is taken.
 */
export function firstSync(local: Entry[], remote: Stored[]): { send: Entry[] } {
  const server = new Map(remote.map((e) => [e.id, e]));
  const send = local.filter((e) => {
    const s = server.get(e.id);
    if (!s) return !!e.item; // a removal of something the server never had: nothing to say
    if (!!s.item === !!e.item && (!e.item || s.item?.savedAt === e.item.savedAt)) return false;
    return Date.parse(e.at) > Date.parse(s.got);
  });
  return { send };
}
