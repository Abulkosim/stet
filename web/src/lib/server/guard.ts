// The gate every write passes, in order: from Stet's own page, a data folder to write to,
// an owner key on the server and on this device, then a JSON body within its limit.
// Answers are JSON with a fixed error code and a sentence for the reader; none echoes
// what was sent, and nothing here is logged.

import type { RequestEvent } from '@sveltejs/kit';
import { sameOrigin, readJson } from './request.ts';
import { COOKIE, HINT, ownerOf } from './owner.ts';
import { paths, type Paths } from './data.ts';

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

export const SAY = {
	crossOrigin: "Changes are taken only from Stet's own pages.",
	noData: 'This server has no data folder set, so nothing can be changed.',
	writesOff: 'Changes are off: this server has no owner key set.',
	noKey: 'This device does not have the owner key yet. Enter it in Settings.',
	notJson: 'Stet could not read that request.',
	tooBig: 'That is more than Stet takes at once.',
} as const;

export type Gate = { ok: true; body: unknown; paths: Paths } | { ok: false; response: Response };

export function cookieOpts(event: RequestEvent) {
	return { path: '/', sameSite: 'strict' as const, secure: event.url.protocol === 'https:' };
}

export async function gate(event: RequestEvent, limit: number): Promise<Gate> {
	if (!sameOrigin(event.request.headers, event.url.origin)) return { ok: false, response: json({ error: 'cross-origin', message: SAY.crossOrigin }, 403) };
	const p = paths();
	if (!p) return { ok: false, response: json({ error: 'no-data', message: SAY.noData }, 503) };
	const owner = ownerOf(event.cookies.get(COOKIE));
	if (owner === 'off') return { ok: false, response: json({ error: 'writes-off', message: SAY.writesOff }, 503) };
	if (owner === 'none') {
		// the hint said this device had the key; it does not (any more): stop the page from trying
		if (event.cookies.get(HINT)) event.cookies.delete(HINT, { ...cookieOpts(event), httpOnly: false });
		return { ok: false, response: json({ error: 'no-key', message: SAY.noKey }, 401) };
	}
	const body = await readJson(event.request, limit);
	if (!body.ok) return { ok: false, response: json({ error: body.error, message: body.status === 413 ? SAY.tooBig : SAY.notJson }, body.status) };
	return { ok: true, body: body.value, paths: p };
}
