// Saved across devices. Each device sends what it holds (saved items, and removals as
// tombstones); the server merges by id, the newest change wins, and removals are kept for
// 30 days so a device that was away still learns of them. No DOM and no framework here:
// the server and the page share it, and it is tested in Node.

import type { SavedItem } from './store.ts';

/** One id's latest change: saved (with the item) or removed (no item), and when. */
export interface Entry {
  id: string;
  at: string; // ISO; for a saved item, its savedAt
  item?: SavedItem;
}

export const TOMB_DAYS = 30;
export const MAX_ENTRIES = 2000;
const MAX_ID = 200;

const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));
const isText = (v: unknown, max = 2000) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isHttp = (v: unknown) => typeof v === 'string' && v.length <= 2000 && /^https?:\/\/[^\s]+$/.test(v);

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

/** Well-formed entries from an untrusted list, or null when it is not a list or too long. */
export function cleanEntries(v: unknown): Entry[] | null {
  if (!Array.isArray(v) || v.length > MAX_ENTRIES) return null;
  const out: Entry[] = [];
  for (const e of v) {
    if (!e || typeof e !== 'object') continue;
    const { id, at, item } = e as Record<string, unknown>;
    if (!isText(id, MAX_ID) || !isIso(at)) continue;
    if (item === undefined) out.push({ id: id as string, at: at as string });
    else if (isSavedItem(item) && item.id === id && item.savedAt === at) out.push({ id: id as string, at: at as string, item });
  }
  return out;
}

const time = (iso: string) => Date.parse(iso);

/** The newer of two changes to one id; a removal wins a tie. */
function newer(a: Entry, b: Entry): Entry {
  const d = time(a.at) - time(b.at);
  if (d !== 0) return d > 0 ? a : b;
  return !a.item ? a : b;
}

/** Both lists as one: per id the newest change, old removals forgotten, newest first. */
export function merge(a: Entry[], b: Entry[], now = new Date()): Entry[] {
  const m = new Map<string, Entry>();
  for (const e of [...a, ...b]) {
    const has = m.get(e.id);
    m.set(e.id, has ? newer(has, e) : e);
  }
  const cutoff = now.getTime() - TOMB_DAYS * 86_400_000;
  return [...m.values()]
    .filter((e) => e.item || time(e.at) >= cutoff)
    .sort((x, y) => time(y.at) - time(x.at) || x.id.localeCompare(y.id));
}

/** What this device holds, as entries. */
export function localEntries(items: SavedItem[], tombs: Record<string, string>): Entry[] {
  return [
    ...items.map((item) => ({ id: item.id, at: item.savedAt, item })),
    ...Object.entries(tombs)
      .filter(([id]) => !items.some((i) => i.id === id))
      .map(([id, at]) => ({ id, at })),
  ];
}

/**
 * What to change on this device so it holds the merge of what it holds now and what the
 * server sent. A change made here after the server's copy is kept, and goes up next time.
 */
export function reconcile(items: SavedItem[], tombs: Record<string, string>, remote: Entry[], now = new Date()) {
  const final = merge(localEntries(items, tombs), remote, now);
  const put: SavedItem[] = [];
  const del: string[] = [];
  const nextTombs: Record<string, string> = {};
  for (const e of final) {
    const mine = items.find((i) => i.id === e.id);
    if (e.item) {
      if (!mine || mine.savedAt !== e.at) put.push(e.item);
    } else {
      nextTombs[e.id] = e.at;
      if (mine) del.push(e.id);
    }
  }
  return { put, del, tombs: nextTombs };
}
