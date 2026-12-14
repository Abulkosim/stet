// What a refused or failed write says: the true cause, in plain words (review 4, F1, F15).
// The server's answer carries a sentence for each cause; it is said as it is. What the
// server cannot say (no answer, no connection, a failure with no sentence) is said here.

import { linkFrom, titleFrom, type Query } from './share.ts';

export type Answer = { error?: string; message?: string } | null;

/** A write the server answered and refused. `did` is what did not happen: "Not sent". */
export function refusal(did: string, status: number, body: Answer, origin: string): string {
	if (body?.error === 'cross-origin')
		return `${did}. Stet takes changes only from its own address, and this page was opened at ${origin}. If that is Stet's address, the server's STET_ORIGIN names another; open Stet at that address, or change it.`;
	// a message that already says what did not happen is said once (impeccable app-7 a)
	if (body?.message) return body.message.startsWith(`${did}:`) || body.message.startsWith(`${did}.`) ? body.message : `${did}. ${body.message}`;
	if (status === 502 || status === 503 || status === 504) return `${did}: Stet did not answer (error ${status}). Try again.`;
	if (status >= 500) return `${did}: Stet failed on its side (error ${status}). Try again; if it keeps failing, its log says why.`;
	return `${did}: Stet refused it (error ${status}).`;
}

/** A write that got no answer at all. */
export function failure(did: string, online: boolean): string {
	return online ? `${did}: Stet did not answer. Try again.` : `${did}: no connection.`;
}

/**
 * What the key form says after a post made without JavaScript (?key=wrong&left=3 and so on),
 * from the address alone, so the server renders it into the page (B4). Null for anything else.
 */
export function keyNotice(q: Query): string | null {
	const k = q.get('key');
	const n = Number(q.get('left') ?? q.get('wait') ?? '');
	switch (k) {
		case 'wrong':
			return Number.isFinite(n) && n > 0 ? `That key is not right. ${n === 1 ? 'One more try' : `${n} more tries`} this minute.` : 'That key is not right.';
		case 'limited':
			return `Too many wrong keys. Try again in ${Number.isFinite(n) && n > 60 ? `${Math.ceil(n / 60)} minutes` : 'a minute'}.`;
		case 'off':
			return 'Changes are off: this server has no owner key set.';
		case 'too-short':
			return 'Changes are off: the owner key set on this server is shorter than 24 characters, so it is not used.';
		case 'no-data':
			return 'This server has no data folder set, so nothing can be changed.';
		case 'read-only':
			return 'Changes are off: another Stet is writing to this data folder, so this one only reads.';
		case 'unsafe':
			return "Changes are off: the data folder's reader/ is a link or belongs to another user, so Stet does not write there.";
		case 'bad':
			return 'Stet could not read that. Enter the key again.';
		default:
			return null;
	}
}

/** Where the key form on this page goes back to: the page itself; the share page with its link and its title (app-7 9). */
export function keyBack(url: { pathname: string; searchParams: Query }): string {
	if (url.pathname !== '/share') return url.pathname;
	const { url: link } = linkFrom(url.searchParams);
	const title = titleFrom(url.searchParams);
	return link ? `/share?url=${encodeURIComponent(link)}${title && title !== link ? `&title=${encodeURIComponent(title)}` : ''}` : '/share';
}
