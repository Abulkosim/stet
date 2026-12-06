// A link the reader sends for the next edition. Checked to be a public web address and
// appended to the inbox; Stet's app never fetches it (the pipeline does, by its own rules).
// Each refusal says its own reason, by field (impeccable review 4, F15).
import type { RequestEvent } from '@sveltejs/kit';
import { gate, json } from '../guard.ts';
import { appendLink, MAX_LINKS } from '../data.ts';
import { isPublicHttpUrl } from '../../../../../shared/settings.ts';

export type LinkProblem = 'too-long' | 'not-public-web-address' | 'private-address';

/** Why a link is not taken, or null when it is a public web address. */
export function classifyLink(v: unknown): LinkProblem | null {
	if (isPublicHttpUrl(v)) return null;
	if (typeof v !== 'string') return 'not-public-web-address';
	if (v.length > 2000) return 'too-long';
	let u: URL;
	try {
		u = new URL(v);
	} catch {
		return 'not-public-web-address';
	}
	if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || /\s/.test(v)) return 'not-public-web-address';
	// an http(s) address whose host is not on the public web: a name or number of a private network
	return 'private-address';
}

const SAY: Record<LinkProblem | 'note-too-long', string> = {
	'too-long': 'That link is longer than 2,000 characters. Send a shorter address for the same page.',
	'not-public-web-address': 'That is not a public web address. Give the whole link, starting with https://, with no name or password in it.',
	'private-address': 'Addresses on a private network, or on this computer, are not read. Send a link to a page on the public web.',
	'note-too-long': 'A note is at most 200 characters.',
};

export async function POST(event: Pick<RequestEvent, 'request' | 'cookies'>): Promise<Response> {
	const g = await gate(event, 4 * 1024);
	if (!g.ok) return g.response;
	const b = (g.body ?? {}) as { url?: unknown; note?: unknown };
	const url = typeof b.url === 'string' ? b.url.trim() : b.url;
	const problem = classifyLink(url);
	if (problem) return json({ error: problem, field: 'url', message: SAY[problem] }, 400);
	const r = await appendLink(g.paths, { url, note: b.note });
	if (!r.ok) {
		// a distinct answer at capacity: the address is fine, there is no room (review 4, finding 14)
		if (r.full) return json({ error: 'full', field: 'url', message: `The inbox is full: ${MAX_LINKS.toLocaleString('en-GB')} links are waiting to be read. Links go as the next runs read them.` }, 507);
		if (r.problems.some((p) => p.startsWith('link.note'))) return json({ error: 'note-too-long', field: 'note', message: SAY['note-too-long'] }, 400);
		return json({ error: 'not-public-web-address', field: 'url', message: SAY['not-public-web-address'] }, 400);
	}
	return json({ ok: true, duplicate: r.duplicate });
}
