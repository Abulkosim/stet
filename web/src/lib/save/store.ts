// What the reader saved ("stet"), kept on this device and only here. IndexedDB first;
// localStorage when IndexedDB cannot open (some private modes); memory as the last resort,
// so the control still works for the session. No framework code here, so it can be tested
// in Node.
//
// Every earlier version stored the same records in the same places. A record this version
// cannot understand (a later kind, a damaged one) is kept as it is: it is not listed, and
// nothing is ever written over it or in its place.

import type { DeltaSegment, RestItem, RestKind, Story, Trim } from '$shared/edition.ts';

/** The edition an item was saved from: enough to name it and to show its times. */
export interface SavedEdition {
  number: number;
  date: string;
  timezone?: string;
}

/**
 * One saved item. Since version 2 the whole story (or the whole cut item) is kept, so
 * it reads later and offline, after newer editions have replaced the one it came from.
 * Version 1 kept only the headline; those items are kept as they are and upgraded when
 * the edition they came from is open again (see `upgrade`).
 */
export interface SavedItem {
  id: string;
  kind: 'story' | 'trim' | 'rest';
  /** when it was saved, ISO */
  savedAt: string;
  edition: SavedEdition;
  /** story headline, or trim title */
  title: string;
  source: string;
  url: string;
  /** version 2: the whole story */
  story?: Story;
  /** version 2: the whole cut item */
  trim?: Trim;
  /** a row of the rest, whole, with the section it was in */
  rest?: RestItem & { section: RestKind };
  /** version 1, stories: the delta sentence only */
  delta?: { kind: string; segments: DeltaSegment[] };
  /** version 1, trims: why it was cut */
  why?: string;
}

/** A story as a saved item, whole. */
export function storyItem(story: Story, edition: SavedEdition): Omit<SavedItem, 'savedAt'> {
  return {
    id: story.id,
    kind: 'story',
    edition: { number: edition.number, date: edition.date, ...(edition.timezone ? { timezone: edition.timezone } : {}) },
    title: story.headline,
    source: story.primary.name,
    url: story.primary.url,
    story,
  };
}

/** A cut item as a saved item, whole. */
export function trimItem(trim: Trim, edition: SavedEdition): Omit<SavedItem, 'savedAt'> {
  return {
    id: trim.id,
    kind: 'trim',
    edition: { number: edition.number, date: edition.date, ...(edition.timezone ? { timezone: edition.timezone } : {}) },
    title: trim.title,
    source: trim.source,
    url: trim.url,
    trim,
  };
}

/** True when the item holds its whole text (saved by version 2, or upgraded since). */
export function isWhole(item: SavedItem): boolean {
  return item.kind === 'story' ? !!item.story : item.kind === 'rest' ? !!item.rest : !!item.trim;
}

/**
 * Items saved by version 1 that this edition can make whole: the same id, from the same
 * edition. Returns the upgraded items (with their original save time), nothing else.
 */
export function upgrade(
  items: SavedItem[],
  edition: { number: number; date: string; timezone?: string; stories: Story[]; trims: Trim[] },
): SavedItem[] {
  const out: SavedItem[] = [];
  for (const it of items) {
    if (isWhole(it) || it.edition.number !== edition.number || it.edition.date !== edition.date) continue;
    const story = it.kind === 'story' ? edition.stories.find((s) => s.id === it.id) : undefined;
    const trim = it.kind === 'trim' ? edition.trims.find((t) => t.id === it.id) : undefined;
    const whole = story ? storyItem(story, edition) : trim ? trimItem(trim, edition) : null;
    if (whole) out.push({ ...whole, savedAt: it.savedAt });
  }
  return out;
}

export interface Backend {
  name: 'indexeddb' | 'localstorage' | 'memory';
  all(): Promise<SavedItem[]>;
  put(item: SavedItem): Promise<void>;
  delete(id: string): Promise<void>;
}

export const IDS_KEY = 'stet:saved-ids';
/** What e7acb82 kept to sync Saved across devices; Saved no longer syncs, so these go. */
export const RETIRED_KEYS = ['stet:saved-tombs', 'stet:saved-sync'];
const LS_KEY = 'stet:saved';
const DB = 'stet';
const STORE = 'saved';

export function memoryBackend(): Backend {
  const m = new Map<string, SavedItem>();
  return {
    name: 'memory',
    all: async () => [...m.values()],
    put: async (item) => void m.set(item.id, item),
    delete: async (id) => void m.delete(id),
  };
}

export function localBackend(ls: Storage): Backend {
  /** The stored map, or null when what is stored does not read: then nothing is written over it. */
  const read = (): Record<string, SavedItem> | null => {
    try {
      const v = JSON.parse(ls.getItem(LS_KEY) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  const writable = () => {
    const all = read();
    if (!all) throw new Error('the saves stored on this device could not be read, so they are kept as they are');
    return all;
  };
  return {
    name: 'localstorage',
    all: async () => Object.values(read() ?? {}),
    put: async (item) => {
      const all = writable();
      all[item.id] = item;
      ls.setItem(LS_KEY, JSON.stringify(all));
    },
    delete: async (id) => {
      const all = writable();
      delete all[id];
      ls.setItem(LS_KEY, JSON.stringify(all));
    },
  };
}

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, fail) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });

export async function idbBackend(idb: IDBFactory): Promise<Backend> {
  const open = idb.open(DB, 1);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: 'id' });
  };
  const db = await req(open);
  const tx = (mode: IDBTransactionMode) => db.transaction(STORE, mode).objectStore(STORE);
  const done = (t: IDBObjectStore) =>
    new Promise<void>((ok, fail) => {
      t.transaction.oncomplete = () => ok();
      t.transaction.onerror = () => fail(t.transaction.error);
      t.transaction.onabort = () => fail(t.transaction.error);
    });
  return {
    name: 'indexeddb',
    all: () => req(tx('readonly').getAll()) as Promise<SavedItem[]>,
    put: async (item) => {
      const t = tx('readwrite');
      t.put(item);
      await done(t);
    },
    delete: async (id) => {
      const t = tx('readwrite');
      t.delete(id);
      await done(t);
    },
  };
}

/** The best backend this device offers. */
export async function pickBackend(env: { indexedDB?: IDBFactory; localStorage?: Storage } = globalThis): Promise<Backend> {
  if (env.indexedDB) {
    try {
      return await idbBackend(env.indexedDB);
    } catch {
      /* fall through */
    }
  }
  try {
    if (env.localStorage) {
      const k = 'stet:probe';
      env.localStorage.setItem(k, '1');
      env.localStorage.removeItem(k);
      return localBackend(env.localStorage);
    }
  } catch {
    /* fall through */
  }
  return memoryBackend();
}

/** Newest first. */
export function newestFirst(items: SavedItem[]): SavedItem[] {
  return [...items].sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.id.localeCompare(b.id));
}

export interface SaveStore {
  backend: Backend['name'];
  list(): SavedItem[];
  has(id: string): boolean;
  /** Saves the item if it is not saved, removes it if it is. Returns the new state. */
  toggle(item: Omit<SavedItem, 'savedAt'>, now?: Date): Promise<boolean>;
  /** Re-reads the backend, for changes made in another tab. */
  refresh(): Promise<void>;
  /** Replaces saved items in place (an upgrade); unknown ids are ignored. */
  replace(items: SavedItem[]): Promise<void>;
  /** How many stored records this version cannot understand (kept, not listed). */
  unknown(): number;
}

const KINDS = ['story', 'trim', 'rest'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A stored record this version can list: an item of a known kind, with what the list shows. */
export function understood(v: unknown): v is SavedItem {
  if (!isObj(v)) return false;
  const e = v.edition;
  return (
    typeof v.id === 'string' && !!v.id &&
    typeof v.kind === 'string' && KINDS.includes(v.kind) &&
    typeof v.savedAt === 'string' && !Number.isNaN(Date.parse(v.savedAt)) &&
    isObj(e) && typeof e.number === 'number' && typeof e.date === 'string' &&
    typeof v.title === 'string' && typeof v.source === 'string' && typeof v.url === 'string'
  );
}

/**
 * The store over a backend. Changes apply to the list at once and are written behind;
 * if a write fails the change is rolled back. The ids are mirrored to `mirror` (if given)
 * so the page can show saved state before any script that reads IndexedDB has run.
 */
/**
 * Plain data from whatever the page hands over. Items come back from the page as reactive
 * state (Svelte proxies), which IndexedDB cannot clone; a saved item is JSON by design
 * (strings, numbers, arrays and objects), so a JSON copy is exact and never a proxy.
 */
export function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export async function createStore(backend: Backend, mirror?: Pick<Storage, 'setItem'>): Promise<SaveStore> {
  const load = async () => {
    const all: unknown[] = await backend.all();
    items = newestFirst(all.filter(understood));
    // ids held by records this version cannot read: never saved over
    kept = new Set(all.filter((r) => !understood(r) && isObj(r) && typeof r.id === 'string').map((r) => (r as { id: string }).id));
    odd = all.length - items.length;
  };
  let items: SavedItem[] = [];
  let kept = new Set<string>();
  let odd = 0;
  await load();
  const mirrorIds = () => {
    try {
      mirror?.setItem(IDS_KEY, JSON.stringify(items.map((i) => i.id)));
    } catch {
      /* quota or private mode: the mirror is only a hint */
    }
  };
  mirrorIds();
  return {
    backend: backend.name,
    list: () => items,
    has: (id) => items.some((i) => i.id === id),
    async toggle(item, now = new Date()) {
      if (kept.has(item.id)) throw new Error('a save this version cannot read is kept under the same id');
      const prev = items;
      if (items.some((i) => i.id === item.id)) {
        items = items.filter((i) => i.id !== item.id);
        mirrorIds();
        try {
          await backend.delete(item.id);
        } catch (e) {
          items = prev;
          mirrorIds();
          throw e;
        }
        return false;
      }
      const saved: SavedItem = { ...plain(item), savedAt: now.toISOString() };
      items = newestFirst([saved, ...items]);
      mirrorIds();
      try {
        await backend.put(saved);
      } catch (e) {
        items = prev;
        mirrorIds();
        throw e;
      }
      return true;
    },
    async refresh() {
      await load();
      mirrorIds();
    },
    async replace(next) {
      for (const it of plain(next)) {
        if (!understood(it) || !items.some((i) => i.id === it.id)) continue;
        await backend.put(it);
        items = newestFirst(items.map((i) => (i.id === it.id ? it : i)));
      }
      mirrorIds();
    },
    unknown: () => odd,
  };
}
