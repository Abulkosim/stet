// The owner key, entered once per device. POST checks it (rate limited per address) and
// signs this device in: a session id in an httpOnly, SameSite=Strict cookie. DELETE signs
// out: this device, one listed device (?device=), every other device (?others=1), or every device (?all=1).
//
// POST takes JSON from the page's script, or the key form posted natively (no script yet,
// or none at all): then the answer is a 303 back to the page, with the outcome in the
// query and never the key (review 4, finding 1).
//
// The body is read first, within its limit; then the limiter is asked, the key compared
// and the outcome counted with no await in between, so requests that arrive together
// cannot all slip past the fifth wrong key (review 4, finding 6).
import type { RequestEvent } from '@sveltejs/kit';
import { sameOrigin, readJson, readForm } from '../request.ts';
import { COOKIE, SESSION_MAX_AGE_S, keyMatches, keyTooShort, limiter, serverKey, ownerOf } from '../owner.ts';
import { newSession, endSession, endAllSessions, endOtherSessions, endDevice, NotSignedIn, sessionsReadable, SessionsUnreadable } from '../sessions.ts';
import { takeWriter } from '../lock.ts';
import { paths } from '../data.ts';
import { json, SAY, cookieOpts, notWriter } from '../guard.ts';
import { linkFrom, titleFrom } from '../../share.ts';

const minutes = (s: number) => (s <= 60 ? 'a minute' : `${Math.ceil(s / 60)} minutes`);

type Ev = Pick<RequestEvent, 'request' | 'url' | 'cookies' | 'getClientAddress'>;

/**
 * Where a form post goes back to (B4): one of the pages that hold the key form, never a
 * path made from what was sent. Settings by default; the share page with its link, when
 * the link is still one Stet takes.
 */
/**
 * The key form's way back has its own room, apart from the key's (app-7 9): a shared address
 * of 2,000 characters and its title, encoded, fit in it.
 */
export const BACK_MAX = 12 * 1024;
const KEY_FORM_MAX = 1024 + 3 * BACK_MAX;

export function backPath(v: unknown): string {
	if (typeof v !== 'string' || v.length > BACK_MAX || !/^\/(settings|share)(\?|$)/.test(v)) return '/settings';
	if (v === '/settings' || v.startsWith('/settings?')) return '/settings';
	const q = new URLSearchParams(v.slice('/share'.length));
	const { url } = linkFrom(q);
	const title = titleFrom(q);
	return url ? `/share?url=${encodeURIComponent(url)}${title && title !== url ? `&title=${encodeURIComponent(title)}` : ''}` : '/share';
}

const isForm = (req: Request) => /^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') ?? '');

type Outcome =
	| { kind: 'ok' }
	| { kind: 'off' }
	| { kind: 'too-short' }
	| { kind: 'no-data' }
	| { kind: 'read-only' }
	| { kind: 'unsafe' }
	| { kind: 'wrong'; left: number }
	| { kind: 'limited'; wait: number; fifth: boolean }
	| { kind: 'bad'; status: 400 | 413 | 415; error: string };

function asJson(o: Outcome): Response {
	switch (o.kind) {
		case 'ok':
			return json({ ok: true });
		case 'off':
			return json({ error: 'writes-off', message: SAY.writesOff }, 503);
		case 'too-short':
			return json({ error: 'key-too-short', message: SAY.keyTooShort }, 503);
		case 'no-data':
			return json({ error: 'no-data', message: SAY.noData }, 503);
		case 'read-only':
			return notWriter('other');
		case 'unsafe':
			return notWriter('unsafe');
		case 'wrong':
			return json({ error: 'wrong-key', left: o.left, message: `That key is not right. ${o.left === 1 ? 'One more try' : `${o.left} more tries`} this minute.` }, 403);
		case 'limited':
			return json(
				{ error: 'rate-limited', retryAfter: o.wait, message: o.fifth ? `That key is not right, and that was the fifth try this minute. Try again in ${minutes(o.wait)}.` : `Too many wrong keys. Try again in ${minutes(o.wait)}.` },
				429,
				{ 'retry-after': String(o.wait) },
			);
		case 'bad':
			return json({ error: o.error, message: SAY.notJson }, o.status);
	}
}

function asRedirect(o: Outcome, back: string): Response {
	const q =
		o.kind === 'ok' ? 'key=ok'
		: o.kind === 'wrong' ? `key=wrong&left=${o.left}`
		: o.kind === 'limited' ? `key=limited&wait=${o.wait}`
		: o.kind === 'off' ? 'key=off'
		: o.kind === 'too-short' ? 'key=too-short'
		: o.kind === 'no-data' ? 'key=no-data'
		: o.kind === 'read-only' ? 'key=read-only'
		: o.kind === 'unsafe' ? 'key=unsafe'
		: 'key=bad';
	return new Response(null, { status: 303, headers: { location: `${back}${back.includes('?') ? '&' : '?'}${q}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

export async function POST(event: Ev): Promise<Response> {
	const form = isForm(event.request);
	if (!sameOrigin(event.request.headers)) return json({ error: 'cross-origin', message: SAY.crossOrigin }, 403);
	const key = serverKey();
	// the body first, within its limit: nothing below waits once the limiter is asked
	let given: unknown;
	let back = '/settings';
	if (form) {
		const f = await readForm(event.request, KEY_FORM_MAX);
		if (!f.ok) return asRedirect({ kind: 'bad', status: f.status, error: f.error }, back);
		back = backPath(f.value.get('back'));
		given = f.value.get('key') ?? undefined;
		// the key itself keeps its own limit
		if (typeof given === 'string' && given.length > 1024) return asRedirect({ kind: 'bad', status: 413, error: 'too-big' }, back);
	} else {
		const body = await readJson(event.request, 1024);
		if (!body.ok) return asJson({ kind: 'bad', status: body.status, error: body.error });
		given = (body.value as { key?: unknown } | null)?.key;
	}
	const out = (o: Outcome) => (form ? asRedirect(o, back) : asJson(o));
	const p = paths();
	if (!p) return out({ kind: 'no-data' });
	if (keyTooShort()) return out({ kind: 'too-short' });
	if (!key) return out({ kind: 'off' });
	let addr = 'unknown';
	try {
		addr = event.getClientAddress();
	} catch {
		/* no address: all such requests share one count */
	}
	// ask, compare and count together: no await from here until the outcome is known
	const may = limiter.check(addr);
	if (!may.ok) return out({ kind: 'limited', wait: may.retryAfter, fifth: false });
	if (!keyMatches(given, key)) {
		const f = limiter.fail(addr);
		return out(f.retryAfter ? { kind: 'limited', wait: f.retryAfter, fifth: true } : { kind: 'wrong', left: f.left });
	}
	limiter.succeed(addr);
	const w = takeWriter(p.data);
	if (w !== 'mine') return out({ kind: w === 'unsafe' ? 'unsafe' : 'read-only' });
	const id = await newSession(p, key);
	const opts = { ...cookieOpts(event), maxAge: SESSION_MAX_AGE_S };
	event.cookies.set(COOKIE, id, { ...opts, httpOnly: true });
	return out({ kind: 'ok' });
}

const SAY_NO_DATA = 'Not signed out: this Stet has no data folder set (STET_DATA_DIR), so it cannot reach its list of signed-in devices. Set it and start Stet again.';
const SAY_UNREADABLE = "Not signed out: Stet could not read its list of signed-in devices, so it cannot make sure the device is signed out. Try again; if it goes on, Stet's log says why.";

export async function DELETE(event: Ev): Promise<Response> {
	if (!sameOrigin(event.request.headers)) return json({ error: 'cross-origin', message: SAY.crossOrigin }, 403);
	const p = paths();
	const mine = event.cookies.get(COOKIE);
	const all = event.url.searchParams.get('all') === '1';
	const others = event.url.searchParams.get('others') === '1';
	const device = event.url.searchParams.get('device');
	if (device !== null && !/^[0-9a-f]{12}$/.test(device)) return json({ error: 'invalid', message: 'Stet could not tell which device.' }, 400);
	// no data folder: the list of devices cannot be reached, so no sign-out can be confirmed (app-7 2)
	if (!p) return json({ error: 'no-data', message: SAY_NO_DATA }, 503);
	{
		// a list of devices that cannot be read cannot confirm anyone is signed out (D P1 2)
		if (!sessionsReadable(p)) return json({ error: 'sessions-unreadable', message: SAY_UNREADABLE }, 503);
		// signing out other devices takes a device that is signed in
		if ((all || others || device) && ownerOf(mine) !== 'ok') return json({ error: 'no-key', message: SAY.noKey }, 401);
		// a session is ended only by the writer, and the answer says so only once it is gone (B2)
		const w = takeWriter(p.data);
		if (w !== 'mine') return notWriter(w);
		try {
			if (all) await endAllSessions(p);
			else if (others) await endOtherSessions(p, mine);
			else if (device) await endDevice(p, device);
			else await endSession(p, mine);
		} catch (e) {
			if (e instanceof SessionsUnreadable) return json({ error: 'sessions-unreadable', message: SAY_UNREADABLE }, 503);
			if (e instanceof NotSignedIn) return json({ error: 'no-key', message: SAY.noKey }, 401);
			throw e;
		}
	}
	const signedOut = all || (!device && !others) || ownerOf(mine) !== 'ok';
	if (signedOut) event.cookies.delete(COOKIE, { ...cookieOpts(event), httpOnly: true });
	return json({ ok: true });
}
