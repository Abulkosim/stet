// Sending a link to the inbox from the page (the paste box, /share, the outbox). One place
// that turns the server's answer into what happened and the words for it, so every way of
// sending says the same true thing (review 4, F1, F15). With no connection, or no answer,
// or no key on the device yet, the link is kept on the device and sent later (F11).

import { Outbox, type Tried } from './outbox.ts';
import { failure, refusal } from './said.ts';

export type Sent =
	| { kind: 'sent' | 'duplicate'; said: string }
	| { kind: 'kept'; said: string; why: 'offline' | 'no-answer' | 'no-key' }
	| { kind: 'refused'; said: string; field?: string; error?: string };

export const outbox = (): Outbox | null => {
	try {
		return typeof localStorage === 'undefined' ? null : new Outbox(localStorage);
	} catch {
		return null;
	}
};

async function post(url: string): Promise<{ res: Response; body: { duplicate?: boolean; error?: string; field?: string; message?: string } | null } | null> {
	try {
		const res = await fetch('/api/inbox', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ url }) });
		return { res, body: await res.json().catch(() => null) };
	} catch {
		return null;
	}
}

export async function sendLink(url: string): Promise<Sent> {
	const box = outbox();
	const r = navigator.onLine ? await post(url) : null;
	if (!r) {
		const offline = !navigator.onLine;
		if (box) {
			box.keep(url);
			return { kind: 'kept', why: offline ? 'offline' : 'no-answer', said: offline ? 'No connection. The link is kept on this device and sent when the connection is back.' : 'Stet did not answer. The link is kept on this device and sent the next time Stet is open with a connection.' };
		}
		return { kind: 'refused', said: failure('Not sent', !offline) };
	}
	const { res, body } = r;
	if (res.ok) {
		box?.drop(url);
		return body?.duplicate ? { kind: 'duplicate', said: 'Sent before. It is read once; what became of it is in Settings.' } : { kind: 'sent', said: 'Sent. It waits for the next edition.' };
	}
	if (res.status === 401 && box) {
		box.keep(url);
		return { kind: 'kept', why: 'no-key', said: 'This device does not have the owner key yet. The link is kept here and sent once the key is entered.' };
	}
	return { kind: 'refused', said: refusal('Not sent', res.status, body, location.origin), field: body?.field, error: body?.error };
}

/** Sends what the outbox kept, when there is a connection; says nothing if there is nothing. */
export async function flushOutbox(): Promise<{ sent: number; refused: { url: string; why: string }[] } | null> {
	const box = outbox();
	if (!box || !navigator.onLine || !box.list().length) return null;
	return box.flush(async (url): Promise<Tried> => {
		const r = await post(url);
		if (r?.res.ok) return { status: 'sent' };
		// only a refusal of the address itself drops it; anything else may pass later
		if (!r || r.res.status !== 400) return { status: 'later' };
		return { status: 'refused', why: refusal('Not sent', r.res.status, r.body, location.origin) };
	});
}
