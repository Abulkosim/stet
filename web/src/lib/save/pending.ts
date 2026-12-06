// What this device changed in Saved since the server last acknowledged it, and the last
// server revision it saw (sync.ts). Kept in localStorage so a change made offline goes up
// later. Small on purpose: Today carries it (a save marks its id here).

export const SYNC_KEY = 'stet:saved-sync';

export interface SyncState {
  /** the last server revision this device saw; 0: never synced */
  rev: number;
  /** ids changed here and not yet acknowledged, each with a count that grows on every change */
  pending: Record<string, number>;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function loadSync(ls: Store | undefined): SyncState {
  try {
    const v = JSON.parse(ls?.getItem(SYNC_KEY) || '{}');
    const rev = Number.isSafeInteger(v?.rev) && v.rev >= 0 ? v.rev : 0;
    const pending: Record<string, number> = {};
    if (v?.pending && typeof v.pending === 'object') for (const [k, n] of Object.entries(v.pending)) if (Number.isSafeInteger(n)) pending[k] = n as number;
    return { rev, pending };
  } catch {
    return { rev: 0, pending: {} };
  }
}

export function saveSync(ls: Store | undefined, s: SyncState): void {
  try {
    ls?.setItem(SYNC_KEY, JSON.stringify(s));
  } catch {
    /* quota: the change goes up while this page lives */
  }
}

/** A save or a removal on this device: it goes up at the next sync. */
export function markPending(ls: Store | undefined, id: string): void {
  const s = loadSync(ls);
  s.pending[id] = (s.pending[id] ?? 0) + 1;
  saveSync(ls, s);
}
