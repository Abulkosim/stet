// Saved across devices: the device sends what changed on it since the server revision it
// last saw (in batches, sync.ts); the answer is what it has not seen yet.
import type { RequestEvent } from '@sveltejs/kit';
import { gate, json } from '../guard.ts';
import { syncSaved } from '../data.ts';
import { cleanEntries, MAX_BATCH, MAX_BATCH_BYTES } from '../../save/sync.ts';

/** A batch and its envelope; under adapter-node's default BODY_SIZE_LIMIT (512 KiB), so no change there is needed. */
export const SAVED_LIMIT = MAX_BATCH_BYTES + 64 * 1024;

const SAY = {
	invalid: 'Stet could not read what this device sent.',
	clock: "This device's clock is more than a day ahead, so its changes to Saved were not taken. Set the clock right and they go up.",
	full: 'Saved on the server is at its limit (2,000 saved items and removals, or 6 MB). Remove some items to sync again.',
	damaged: 'The saved list on the server could not be read. It was left as it is and nothing was synced.',
} as const;

export async function POST(event: Pick<RequestEvent, 'request' | 'cookies'>): Promise<Response> {
	const g = await gate(event, SAVED_LIMIT);
	if (!g.ok) return g.response;
	const b = (g.body ?? {}) as { since?: unknown; changes?: unknown };
	const changes = cleanEntries(b.changes, MAX_BATCH);
	if (!changes) return json({ error: 'invalid', message: SAY.invalid }, 400);
	const r = await syncSaved(g.paths, b.since, changes);
	if (!r.ok) return json({ error: r.error, message: SAY[r.error] }, r.status);
	return json({ rev: r.rev, full: r.full, entries: r.entries });
}
