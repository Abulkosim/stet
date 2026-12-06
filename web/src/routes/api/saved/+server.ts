// Saved across devices: the device sends what it holds (items and removals); the answer
// is the merge of that and what the server holds, newest change first.
import type { RequestHandler } from './$types';
import { gate, json } from '$lib/server/guard.ts';
import { mergeSaved } from '$lib/server/data.ts';

export const POST: RequestHandler = async (event) => {
	const g = await gate(event, 6 * 1024 * 1024);
	if (!g.ok) return g.response;
	const r = await mergeSaved(g.paths, (g.body as { entries?: unknown } | null)?.entries);
	if (!r.ok) return json({ error: 'invalid', message: 'Stet could not read what this device sent.' }, r.status);
	return json({ entries: r.entries });
};
