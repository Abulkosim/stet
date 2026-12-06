// The save store as reactive state for the components. Starts on the client only.
//
// On a device that has the owner key, Saved also syncs through /api/saved: after each
// change, when the page is shown again, and when the connection comes back. The code
// that does it is loaded only on such a device (sync.client.ts), so Today does not carry
// it otherwise. Without the key, Saved stays on this device, as before.

import { createStore, pickBackend, upgrade, IDS_KEY, type SavedItem, type SaveStore } from './store.ts';
import { markPending } from './pending.ts';
import type { Edition } from '$shared/edition.ts';

let store: SaveStore | null = null;
let starting: Promise<void> | null = null;
// raw: the list is replaced, never changed in place, and its items go back to the store
// as they are; the store copies whatever it is handed to plain data as well (store.ts)
let items = $state.raw<SavedItem[]>([]);
let ready = $state(false);
/**
 * Where Saved stands with the other devices: not synced (no key), syncing, synced at, or
 * why not. `reason`, when a sync failed, is the server's word: 'clock' (this device's clock
 * is more than a day ahead), 'full' (the list on the server is at its limit), 'damaged'
 * (the server's file could not be read; it was left as it is), 'read-only' (another Stet
 * writes to the data folder), or 'error'.
 */
let synced = $state<{ state: 'off' | 'syncing' | 'ok' | 'offline' | 'failed'; at?: string; reason?: 'clock' | 'full' | 'damaged' | 'read-only' | 'error' }>({ state: 'off' });

function local(): Storage | undefined {
	try {
		return localStorage;
	} catch {
		return undefined;
	}
}

/** This device was given the owner key (a hint cookie, not the key; see server/owner.ts). */
const keyed = () => /(?:^|;\s*)stet_keyed=1(?:;|$)/.test(document.cookie);

let running: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;

async function syncNow(): Promise<void> {
	if (!store || !keyed()) {
		synced = { state: 'off' };
		return;
	}
	if (running) {
		again = true;
		return running;
	}
	running = (async () => {
		const { pushPull } = await import('./sync.client.ts');
		do {
			again = false;
			synced = { ...synced, state: 'syncing' };
			const r = await pushPull(store!);
			items = store!.list();
			synced = r.pushed === 'ok' ? { state: 'ok', at: new Date().toISOString() } : r.pushed === 'failed' ? { state: 'failed', reason: r.why } : { state: r.pushed === 'no-key' ? 'off' : r.pushed };
		} while (again);
	})().finally(() => {
		running = null;
	});
	return running;
}

export const saved = {
	get items() {
		return items;
	},
	get ready() {
		return ready;
	},
	get synced() {
		return synced;
	},
	has(id: string) {
		return items.some((i) => i.id === id);
	},
	start(): Promise<void> {
		starting ??= (async () => {
			store = await createStore(await pickBackend(), local(), local());
			items = store.list();
			if (keyed()) synced = { state: 'syncing' };
			ready = true;
			// from now on the buttons carry the state; drop the pre-paint hint from app.html
			document.getElementById('stet-prepaint')?.remove();
			// another tab saved something
			addEventListener('storage', async (e) => {
				if (e.key !== IDS_KEY || !store) return;
				await store.refresh();
				items = store.list();
			});
			void syncNow();
		})();
		return starting;
	},
	/** Syncs with the other devices now, if this device has the key. */
	sync(): Promise<void> {
		return this.start().then(syncNow);
	},
	/** Makes items saved by the first version whole, from the edition they came from. */
	async upgrade(edition: Edition): Promise<void> {
		await this.start();
		const next = upgrade(store!.list(), edition);
		if (!next.length) return;
		try {
			await store!.replace(next);
		} catch {
			/* the old item stays as it was; nothing is lost */
		}
		items = store!.list();
	},
	async toggle(item: Omit<SavedItem, 'savedAt'>): Promise<boolean> {
		await this.start();
		const p = store!.toggle(item);
		items = store!.list();
		// it goes up at the next sync, even one after this page is closed
		if (keyed()) markPending(local(), item.id);
		try {
			return await p;
		} finally {
			items = store!.list();
			// a few changes in a row go up together
			clearTimeout(timer);
			if (keyed()) timer = setTimeout(() => void syncNow(), 400);
		}
	},
};
