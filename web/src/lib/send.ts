// Sending a link to the inbox from the page (the paste box, /share, the outbox). One place
// that turns the server's answer into what happened and the words for it, so every way of
// sending says the same true thing (review 4, F1, F15). With no connection, or no answer,
// or no key on the device yet, the link is kept on the device and sent later (F11).

import { Outbox, type Tried, type KeepResult, type Done } from './outbox.ts';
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

type Body = { ok?: unknown; duplicate?: boolean; error?: string; field?: string; message?: string; installation?: unknown } | null;

async function post(url: string, installation: string | null): Promise<{ res: Response; body: Body } | null> {
	try {
		const res = await fetch('/api/inbox', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', redirect: 'manual', body: JSON.stringify(installation ? { url, installation } : { url }) });
		return { res, body: await res.clone().json().catch(() => null) };
	} catch {
		return null;
	}
}

/**
 * The inbox's own acknowledgement (D): a 200 in JSON from /api/inbox saying ok, from the
 * Stet the link was kept for. A sign-in page from a captive portal, a proxy's error page
 * or a redirect is no acknowledgement, and the link stays.
 */
export async function ackOf(res: Response, installation: string | null): Promise<boolean> {
	if (res.status !== 200 || !/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) return false;
	const b = (await res.clone().json().catch(() => null)) as Body;
	if (!b || b.ok !== true || typeof b.installation !== 'string') return false;
	return !installation || b.installation === installation;
}

/** The refusals that are about the address itself, as the inbox says them: field "url". */
const ADDRESS_ERRORS = ['too-long', 'not-public-web-address', 'private-address'];

/**
 * What one replayed send came to (P2 6): sent only on the inbox's own acknowledgement;
 * refused only on Stet's own JSON refusal of that address; anything else (a tunnel's error
 * page, a redirect, another Stet, no key yet) may pass later, and the link stays.
 */
export async function triedOf(res: Response, installation: string | null): Promise<Tried> {
	if (await ackOf(res, installation)) return { status: 'sent' };
	if (res.status !== 400 || !/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) return { status: 'later' };
	const b = (await res.clone().json().catch(() => null)) as Body;
	if (!b || b.field !== 'url' || !ADDRESS_ERRORS.includes(String(b.error))) return { status: 'later' };
	return { status: 'refused', why: refusal('Not sent', 400, b, globalThis.location?.origin ?? '') };
}

/** Which Stet answers at this address now, or null when that cannot be told (P2 5). */
async function answering(): Promise<string | null> {
	try {
		const res = await fetch('/api/inbox', { method: 'GET', credentials: 'same-origin', redirect: 'manual', headers: { accept: 'application/json' } });
		if (res.status !== 200 || !/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) return null;
		const b = (await res.json().catch(() => null)) as Body;
		return b && typeof b.installation === 'string' ? b.installation : null;
	} catch {
		return null;
	}
}

/** What keeping a link said, in words: never "kept" unless it was (D). */
function kept(r: KeepResult, why: 'offline' | 'no-answer' | 'no-key', fail: string): Sent {
	if (r === 'kept')
		return {
			kind: 'kept',
			why,
			said:
				why === 'offline' ? 'No connection. The link is kept on this device and sent when the connection is back.'
				: why === 'no-answer' ? 'Stet did not answer. The link is kept on this device and sent the next time Stet is open with a connection.'
				: 'This device does not have the owner key yet. The link is kept here and sent once the key is entered.',
		};
	return { kind: 'refused', said: `${fail} ${r === 'full' ? 'This device already keeps 50 links waiting to be sent, so it did not keep this one; send or remove those in Settings first.' : 'This device could not keep it either (its storage is full or off). Copy the address and send it again later.'}` };
}

/** Sends one link the reader gave on this page, to this Stet (`installation`, from the page). */
export async function sendLink(url: string, installation: string | null): Promise<Sent> {
	const box = outbox();
	// the Stet this page was opened for goes with the link: another one refuses it (P2 5)
	const r = navigator.onLine ? await post(url, installation) : null;
	if (!r) {
		const offline = !navigator.onLine;
		if (box) return kept(box.keep(url, installation), offline ? 'offline' : 'no-answer', offline ? 'No connection, so it is not sent.' : 'Stet did not answer, so it is not sent.');
		return { kind: 'refused', said: failure('Not sent', !offline) };
	}
	const { res, body } = r;
	if (await ackOf(res, installation)) {
		box?.drop(url, installation);
		return body?.duplicate ? { kind: 'duplicate', said: 'Sent before. It is read once; what became of it is in Settings.' } : { kind: 'sent', said: 'Sent. It waits for the next edition.' };
	}
	if (res.status === 401 && box) return kept(box.keep(url, installation), 'no-key', 'This device does not have the owner key yet, so it is not sent.');
	if (res.status === 409 && body?.error === 'other-installation') return { kind: 'refused', error: 'other-installation', said: 'Not sent: this page was opened for another Stet than the one at this address now. Reload the page, then send again.' };
	if (res.ok) return { kind: 'refused', said: failure('Not sent', true) };
	return { kind: 'refused', said: refusal('Not sent', res.status, body, location.origin), field: body?.field, error: body?.error };
}

/**
 * Sends what the outbox kept for this Stet, when there is a connection; says nothing if there
 * is nothing. A page opened for another Stet than the one answering now sends nothing: the
 * addresses never leave the device (`stale`, P2 5).
 */
/**
 * What the replay did with one link: the one /share shows, never the batch's total (app-7 7).
 * Sent only when it went and was let go; null while it waits.
 */
export function ownResult(r: { done: Done[] } | null, url: string, installation: string | null): 'sent' | { refused: string } | null {
	const d = r?.done.find((x) => x.url === url && x.installation === installation);
	if (!d || !d.removed) return null;
	return d.outcome === 'sent' ? 'sent' : { refused: d.why ?? 'Not sent.' };
}

export async function flushOutbox(installation: string | null): Promise<{ sent: number; refused: { url: string; why: string }[]; ask: number; done: Done[]; stale?: boolean } | null> {
	const box = outbox();
	if (!box || !navigator.onLine || !box.list().length) return null;
	if (installation && box.list().some((k) => k.installation === installation)) {
		const now = await answering();
		if (now !== installation) return { sent: 0, refused: [], ask: box.list().length, done: [], ...(now ? { stale: true } : {}) };
	}
	const r = await box.flush(installation, async (k): Promise<Tried> => {
		const t = await post(k.url, k.installation);
		return t ? triedOf(t.res, k.installation) : { status: 'later' };
	});
	return { sent: r.sent, refused: r.refused, ask: r.ask.length, done: r.done };
}
