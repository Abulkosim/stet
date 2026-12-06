// A link the reader sends for the next edition. Checked to be a public web address and
// appended to the inbox; Stet's app never fetches it (the pipeline does, by its own rules).
// Each refusal says its own reason, by field (impeccable review 4, F15).
import type { RequestEvent } from '@sveltejs/kit';
import { gate, json } from '../guard.ts';
import { readForm } from '../request.ts';
import { appendLink, ensureInstallation, readInstallation, paths, MAX_LINKS } from '../data.ts';
import { isPublicHttpUrl } from '../../../../../shared/settings.ts';
import { linkFrom, titleFrom, NATIVE_FORM_LIMIT } from '../../share.ts';

const isForm = (req: Request) => /^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') ?? '');
/** What a native form post from /share may be told, as a code in the address it goes back to (N15). */
export const SHARE_OUTCOMES = ['sent', 'duplicate', 'no-key', 'read-only', 'unsafe-folder', 'writes-off', 'key-too-short', 'no-data', 'full', 'cross-origin', 'not-public-web-address', 'private-address', 'too-long', 'too-big', 'other-installation', 'failed'] as const;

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

/**
 * The Send button on /share works without JavaScript too (N15): its form posts here, and
 * the answer is a 303 back to /share with the link and what happened, as a fixed code.
 */
export async function POST(event: Pick<RequestEvent, 'request' | 'cookies'>): Promise<Response> {
	if (!isForm(event.request)) return answer(event);
	// read once, within the limit, and that one reading used for the link and for the way back (P2 10)
	const f = await readForm(event.request, LIMIT);
	const go = (code: string, q = '') => new Response(null, { status: 303, headers: { location: `/share?${q}sent=${code}`, 'cache-control': 'no-store' } });
	if (!f.ok) return go(f.status === 413 ? 'too-big' : 'failed');
	const { url } = linkFrom(f.value);
	const title = titleFrom(f.value);
	const res = await answer(event, Object.fromEntries(f.value));
	const b = (await res.clone().json().catch(() => null)) as { duplicate?: boolean; error?: string } | null;
	const code = res.ok ? (b?.duplicate ? 'duplicate' : 'sent') : (SHARE_OUTCOMES as readonly string[]).includes(b?.error ?? '') ? b!.error! : 'failed';
	// the link and its title come back, so the page is the one the reader left (partly fixed, app-6)
	return go(code, url ? `url=${encodeURIComponent(url)}&${title && title !== url ? `title=${encodeURIComponent(title)}&` : ''}` : '');
}

const LIMIT = NATIVE_FORM_LIMIT;

async function answer(event: Pick<RequestEvent, 'request' | 'cookies'>, form?: Record<string, string>): Promise<Response> {
	const g = await gate(event, LIMIT, form ? { body: form } : {});
	if (!g.ok) return g.response;
	const b = (g.body ?? {}) as { url?: unknown; note?: unknown; installation?: unknown };
	const installation = await ensureInstallation(g.paths);
	// a link a device kept for another Stet (another installation at this address): not sent here (D)
	if (typeof b.installation === 'string' && b.installation !== installation) return json({ error: 'other-installation', installation, message: 'This link was kept for another Stet, not this one, so it was not sent.' }, 409);
	const url = typeof b.url === 'string' ? b.url.trim() : b.url;
	const problem = classifyLink(url);
	if (problem) return json({ error: problem, field: 'url', message: SAY[problem] }, 400);
	const r = await appendLink(g.paths, { url, note: b.note });
	if (!r.ok) {
		// a distinct answer at capacity: the address is fine, there is no room (review 4, finding 14)
		if (r.full) return json({ error: 'full', field: 'url', message: `Stet's list of sent links is full. It keeps every link ever sent, read or not, up to ${MAX_LINKS.toLocaleString('en-GB')} links or 8 MB. Whoever runs this Stet can move data/reader/links.jsonl aside once the next run has read what is waiting.` }, 507);
		if (r.problems.some((p) => p.startsWith('link.note'))) return json({ error: 'note-too-long', field: 'note', message: SAY['note-too-long'] }, 400);
		return json({ error: 'not-public-web-address', field: 'url', message: SAY['not-public-web-address'] }, 400);
	}
	return json({ ok: true, duplicate: r.duplicate, installation });
}

/**
 * Which Stet answers at this address (P2 5): a page asks before it sends a link it kept, so
 * an address kept for another Stet never leaves the device. Reads only; the id is no secret.
 */
export function GET(): Response {
	const p = paths();
	return json({ installation: p ? readInstallation(p) : null });
}
