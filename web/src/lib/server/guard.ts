// The gate every write passes, in order: from Stet's own page, a data folder to write to,
// this process the folder's one writer, an owner key on the server and a signed-in device,
// then a JSON body within its limit. Answers are JSON with a fixed error code and a
// sentence for the reader; none echoes what was sent, and nothing here is logged.

import type { RequestEvent } from '@sveltejs/kit';
import { sameOrigin, readJson, readForm, secureRequest } from './request.ts';
import { COOKIE, ownerOf, keyTooShort, serverKey } from './owner.ts';
import { paths, type Paths } from './data.ts';
import { takeWriter, type Writer } from './lock.ts';
import { touchSession } from './sessions.ts';

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

export const SAY = {
	crossOrigin: "Changes are taken only from Stet's own pages.",
	noData: 'This server has no data folder set, so nothing can be changed.',
	writesOff: 'Changes are off: this server has no owner key set.',
	keyTooShort: 'Changes are off: the owner key set on this server is shorter than 24 characters.',
	readOnly: 'Changes are off: another Stet is writing to this data folder, so this one only reads.',
	unsafe: "Changes are off: the data folder's reader/ is a link or belongs to another user, so Stet does not write there. Its log says which.",
	noKey: 'This device does not have the owner key yet. Enter it in Settings.',
	notJson: 'Stet could not read that request.',
	tooBig: 'That is more than Stet takes at once.',
} as const;

/** Why this process does not write: another one does, or reader/ is not safe to write in. */
export function notWriter(w: Exclude<Writer, 'mine'>): Response {
	return w === 'unsafe' ? json({ error: 'unsafe-folder', message: SAY.unsafe }, 503) : json({ error: 'read-only', message: SAY.readOnly }, 503);
}

export type Gate = { ok: true; body: unknown; paths: Paths } | { ok: false; response: Response };

export function cookieOpts(event: Pick<RequestEvent, 'request'>) {
	return { path: '/', sameSite: 'strict' as const, secure: secureRequest(event.request.headers) };
}

type Ev = Pick<RequestEvent, 'request' | 'cookies'>;

/** Checks a write: origin, data folder, key, writer; then reads its JSON body (or, with `form`, a native form post). */
export async function gate(event: Ev, limit: number, o: { form?: boolean; body?: unknown } = {}): Promise<Gate> {
	if (!sameOrigin(event.request.headers)) return { ok: false, response: json({ error: 'cross-origin', message: SAY.crossOrigin }, 403) };
	const p = paths();
	if (!p) return { ok: false, response: json({ error: 'no-data', message: SAY.noData }, 503) };
	const owner = ownerOf(event.cookies.get(COOKIE));
	if (owner === 'off') return { ok: false, response: keyTooShort() ? json({ error: 'key-too-short', message: SAY.keyTooShort }, 503) : json({ error: 'writes-off', message: SAY.writesOff }, 503) };
	if (owner === 'none') return { ok: false, response: json({ error: 'no-key', message: SAY.noKey }, 401) };
	const w = takeWriter(p.data);
	if (w !== 'mine') return { ok: false, response: notWriter(w) };
	// the writer notes that this device was used, now and then (sessions.ts)
	await touchSession({ data: p.data }, serverKey(), event.cookies.get(COOKIE)).catch(() => {});
	// a body the caller read already, through the same bounded parser (P2 10)
	if (o.body !== undefined) return { ok: true, body: o.body, paths: p };
	if (o.form) {
		const f = await readForm(event.request, limit);
		if (!f.ok) return { ok: false, response: json({ error: f.error, message: f.status === 413 ? SAY.tooBig : SAY.notJson }, f.status) };
		return { ok: true, body: Object.fromEntries(f.value), paths: p };
	}
	const body = await readJson(event.request, limit);
	if (!body.ok) return { ok: false, response: json({ error: body.error, message: body.status === 413 ? SAY.tooBig : SAY.notJson }, body.status) };
	return { ok: true, body: body.value, paths: p };
}
