// Saved across devices, the page's half (sync.ts says how): send what changed here since
// the server last acknowledged it, in small batches, and take what the other devices
// changed. Loaded only on a device that has the owner key (saved.svelte.ts).

import { batches, cleanStored, firstSync, localEntries, toApply, type Entry, type Stored } from './sync.ts';
import { loadSync, saveSync, type SyncState } from './pending.ts';
import type { SaveStore } from './store.ts';

export type Pushed = 'ok' | 'offline' | 'no-key' | 'failed';
/** why a sync failed, in the server's fixed codes, when it said */
export type Why = 'clock' | 'full' | 'damaged' | 'read-only' | 'error';

export interface Deps {
	fetch: typeof fetch;
	storage: Pick<Storage, 'getItem' | 'setItem'> | undefined;
	online: () => boolean;
}

const browser = (): Deps => ({
	fetch: (...a) => fetch(...a),
	storage: (() => {
		try {
			return localStorage;
		} catch {
			return undefined;
		}
	})(),
	online: () => navigator.onLine,
});

type Answer = { ok: true; rev: number; full: boolean; entries: Stored[] } | { ok: false; pushed: Pushed; why?: Why };

async function post(d: Deps, since: number, changes: Entry[]): Promise<Answer> {
	let res: Response;
	try {
		res = await d.fetch('/api/saved', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ since, changes }) });
	} catch {
		return { ok: false, pushed: 'offline' };
	}
	if (res.status === 401) return { ok: false, pushed: 'no-key' };
	let body: { rev?: unknown; full?: unknown; entries?: unknown; error?: unknown } = {};
	try {
		body = await res.json();
	} catch {
		/* not JSON */
	}
	if (!res.ok) {
		if (body.error === 'writes-off' || body.error === 'no-data' || body.error === 'key-too-short') return { ok: false, pushed: 'no-key' };
		const why = (['clock', 'full', 'damaged', 'read-only'] as const).find((w) => w === body.error) ?? 'error';
		return { ok: false, pushed: 'failed', why };
	}
	const entries = cleanStored(body.entries);
	if (!entries || !Number.isSafeInteger(body.rev)) return { ok: false, pushed: 'failed', why: 'error' };
	return { ok: true, rev: body.rev as number, full: body.full === true, entries };
}

/** Ids still pending now that were not changed again since `snap` was taken. */
function settle(d: Deps, sent: Record<string, number>, rev: number): SyncState {
	const now = loadSync(d.storage);
	for (const [id, n] of Object.entries(sent)) if (now.pending[id] === n) delete now.pending[id];
	now.rev = rev;
	saveSync(d.storage, now);
	return now;
}

async function take(store: SaveStore, d: Deps, a: { full: boolean; entries: Stored[] }, fullDrops: boolean): Promise<void> {
	const pending = new Set(Object.keys(loadSync(d.storage).pending));
	const { put, del } = toApply(store.list(), a.entries, pending, a.full && fullDrops);
	// removals still to go up keep their time; the others are the server's now
	const tombs = Object.fromEntries(Object.entries(store.tombs()).filter(([id]) => pending.has(id)));
	await store.apply(put, del, tombs);
}

export async function pushPull(store: SaveStore, deps: Partial<Deps> = {}): Promise<{ pushed: Pushed; why?: Why }> {
	const d = { ...browser(), ...deps };
	if (!d.online()) return { pushed: 'offline' };
	let state = loadSync(d.storage);

	if (state.rev === 0) {
		// never acknowledged: see the whole list first, then send what is newer here
		const all = await post(d, 0, []);
		if (!all.ok) return { pushed: all.pushed, why: all.why };
		const { send } = firstSync(localEntries(store.list(), store.tombs()), all.entries);
		const s = loadSync(d.storage);
		s.pending = Object.fromEntries(send.map((e) => [e.id, (s.pending[e.id] ?? 0) + 1]));
		saveSync(d.storage, s);
		await take(store, d, all, false);
		state = settle(d, {}, all.rev);
		if (all.rev === 0 && !send.length) return { pushed: 'ok' };
	}

	// what changed here, in batches; then at least one call, to hear from the other devices
	for (let round = 0; round < 50; round++) {
		state = loadSync(d.storage);
		const ids = Object.keys(state.pending);
		const local = new Map(localEntries(store.list(), store.tombs()).map((e) => [e.id, e]));
		const changes = ids.map((id) => local.get(id) ?? { id, at: new Date().toISOString() });
		const batch = batches(changes)[0] ?? [];
		const sent = Object.fromEntries(batch.map((e) => [e.id, state.pending[e.id]]));
		const a = await post(d, state.rev, batch);
		if (!a.ok) return { pushed: a.pushed, why: a.why };
		state = settle(d, sent, a.rev);
		await take(store, d, a, true);
		if (!Object.keys(state.pending).length || !batch.length) return { pushed: 'ok' };
	}
	return { pushed: 'ok' };
}
