// What the reader saved ("stet"), kept on the device. IndexedDB first; localStorage
// when IndexedDB cannot open (some private modes); memory as the last resort, so the
// control still works for the session. No framework code here, so it can be tested in Node.

import type { DeltaSegment } from '$shared/edition.ts';

export interface SavedItem {
  id: string;
  kind: 'story' | 'trim';
  /** when it was saved, ISO */
  savedAt: string;
  edition: { number: number; date: string };
  /** story headline, or trim title */
  title: string;
  /** stories: the delta sentence, to show it as it was edited */
  delta?: { kind: string; segments: DeltaSegment[] };
  /** trims: why it was cut */
  why?: string;
  source: string;
  url: string;
}

export interface Backend {
  name: 'indexeddb' | 'localstorage' | 'memory';
  all(): Promise<SavedItem[]>;
  put(item: SavedItem): Promise<void>;
  delete(id: string): Promise<void>;
}

export const IDS_KEY = 'stet:saved-ids';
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
  const read = (): Record<string, SavedItem> => {
    try {
      return JSON.parse(ls.getItem(LS_KEY) || '{}');
    } catch {
      return {};
    }
  };
  return {
    name: 'localstorage',
    all: async () => Object.values(read()),
    put: async (item) => {
      const all = read();
      all[item.id] = item;
      ls.setItem(LS_KEY, JSON.stringify(all));
    },
    delete: async (id) => {
      const all = read();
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
}

/**
 * The store over a backend. Changes apply to the list at once and are written behind;
 * if a write fails the change is rolled back. The ids are mirrored to `mirror` (if given)
 * so the page can show saved state before any script that reads IndexedDB has run.
 */
export async function createStore(backend: Backend, mirror?: Pick<Storage, 'setItem'>): Promise<SaveStore> {
  let items = newestFirst(await backend.all());
  const sync = () => {
    try {
      mirror?.setItem(IDS_KEY, JSON.stringify(items.map((i) => i.id)));
    } catch {
      /* quota or private mode: the mirror is only a hint */
    }
  };
  sync();
  return {
    backend: backend.name,
    list: () => items,
    has: (id) => items.some((i) => i.id === id),
    async toggle(item, now = new Date()) {
      const prev = items;
      if (items.some((i) => i.id === item.id)) {
        items = items.filter((i) => i.id !== item.id);
        sync();
        try {
          await backend.delete(item.id);
        } catch (e) {
          items = prev;
          sync();
          throw e;
        }
        return false;
      }
      const saved: SavedItem = { ...item, savedAt: now.toISOString() };
      items = newestFirst([saved, ...items]);
      sync();
      try {
        await backend.put(saved);
      } catch (e) {
        items = prev;
        sync();
        throw e;
      }
      return true;
    },
    async refresh() {
      items = newestFirst(await backend.all());
      sync();
    },
  };
}
