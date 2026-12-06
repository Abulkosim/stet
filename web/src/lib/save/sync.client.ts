// Saved across devices, the page's half: send what this device holds, take the merge
// back, and change this device to match (sync.ts says how). Loaded only on a device that
// has the owner key (saved.svelte.ts).

import { cleanEntries, localEntries, reconcile } from './sync.ts';
import type { SaveStore } from './store.ts';

export type Pushed = 'ok' | 'offline' | 'no-key' | 'failed';

export async function pushPull(store: SaveStore): Promise<Pushed> {
	if (!navigator.onLine) return 'offline';
	let res: Response;
	try {
		res = await fetch('/api/saved', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ entries: localEntries(store.list(), store.tombs()) }),
		});
	} catch {
		return 'offline';
	}
	if (res.status === 401 || res.status === 503) return 'no-key';
	if (!res.ok) return 'failed';
	try {
		const remote = cleanEntries(((await res.json()) as { entries?: unknown }).entries);
		if (!remote) return 'failed';
		const r = reconcile(store.list(), store.tombs(), remote);
		await store.apply(r.put, r.del, r.tombs);
		return 'ok';
	} catch {
		return 'failed';
	}
}
