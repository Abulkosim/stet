// A link the reader sends for the next edition. Checked to be a public web address and
// appended to the inbox; Stet's app never fetches it (the pipeline does, by its own rules).
import type { RequestHandler } from './$types';
import { gate, json } from '$lib/server/guard.ts';
import { appendLink } from '$lib/server/data.ts';

export const POST: RequestHandler = async (event) => {
	const g = await gate(event, 4 * 1024);
	if (!g.ok) return g.response;
	const b = (g.body ?? {}) as { url?: unknown; note?: unknown };
	const r = await appendLink(g.paths, { url: b.url, note: b.note });
	if (!r.ok) {
		const note = r.problems.some((p) => p.startsWith('link.note'));
		return json({ error: 'invalid', field: note ? 'note' : 'url', message: note ? 'A note is at most 200 characters.' : 'That is not a public web address. Give the whole link, starting with https://.' }, 400);
	}
	return json({ ok: true, duplicate: r.duplicate });
};
