// The save store as reactive state for the components. Starts on the client only.
// Saved is kept on this device only: saving takes one gesture and works offline.

import { createStore, pickBackend, upgrade, IDS_KEY, RETIRED_KEYS, type SavedItem, type SaveStore } from './store.ts';
import type { Edition } from '$shared/edition.ts';

let store: SaveStore | null = null;
let starting: Promise<void> | null = null;
// raw: the list is replaced, never changed in place, and its items go back to the store
// as they are; the store copies whatever it is handed to plain data as well (store.ts)
let items = $state.raw<SavedItem[]>([]);
let ready = $state(false);
let unknown = $state(0);

function local(): Storage | undefined {
	try {
		return localStorage;
	} catch {
		return undefined;
	}
}

export const saved = {
	get items() {
		return items;
	},
	get ready() {
		return ready;
	},
	/** Stored records this version cannot read: kept on the device, not listed. */
	get unknown() {
		return unknown;
	},
	has(id: string) {
		return items.some((i) => i.id === id);
	},
	start(): Promise<void> {
		starting ??= (async () => {
			// what an earlier version kept to sync Saved across devices; it no longer syncs. First,
			// before anything that waits: a store that is slow to open must not keep them (app-6)
			try {
				for (const k of RETIRED_KEYS) local()?.removeItem(k);
			} catch {
				/* private mode: nothing to clear */
			}
			store = await createStore(await pickBackend(), local());
			items = store.list();
			unknown = store.unknown();
			ready = true;
			// from now on the buttons carry the state; drop the pre-paint hint from app.html
			document.getElementById('stet-prepaint')?.remove();
			// another tab saved something
			addEventListener('storage', async (e) => {
				if (e.key !== IDS_KEY || !store) return;
				await store.refresh();
				items = store.list();
				unknown = store.unknown();
			});
		})();
		return starting;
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
		try {
			return await p;
		} finally {
			items = store!.list();
		}
	},
};
