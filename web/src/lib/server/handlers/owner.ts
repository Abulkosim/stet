// The owner key, entered once per device. POST checks it (rate limited per address) and
// signs this device in: a session id in an httpOnly, SameSite=Strict cookie. DELETE signs
// out: this device, one listed device (?device=), or every device (?all=1).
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
import { COOKIE, HINT, SESSION_MAX_AGE_S, keyMatches, keyTooShort, limiter, serverKey, ownerOf } from '../owner.ts';
import { newSession, endSession, endAllSessions, endDevice } from '../sessions.ts';
import { takeWriter } from '../lock.ts';
import { paths } from '../data.ts';
import { json, SAY, cookieOpts } from '../guard.ts';

const minutes = (s: number) => (s <= 60 ? 'a minute' : `${Math.ceil(s / 60)} minutes`);

type Ev = Pick<RequestEvent, 'request' | 'url' | 'cookies' | 'getClientAddress'>;

/** A same-origin path to go back to after a form post; Settings when the one given is not. */
export function backPath(v: unknown): string {
	if (typeof v !== 'string' || v.length > 200 || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\') || /[\u0000-\u001f]/.test(v)) return '/settings';
	try {
		const u = new URL(v, 'http://stet.invalid');
		return u.origin === 'http://stet.invalid' ? u.pathname : '/settings';
	} catch {
		return '/settings';
	}
}

const isForm = (req: Request) => /^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') ?? '');

type Outcome =
	| { kind: 'ok' }
	| { kind: 'off' }
	| { kind: 'too-short' }
	| { kind: 'no-data' }
	| { kind: 'read-only' }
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
			return json({ error: 'read-only', message: SAY.readOnly }, 503);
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
		: 'key=bad';
	return new Response(null, { status: 303, headers: { location: `${back}?${q}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

export async function POST(event: Ev): Promise<Response> {
	const form = isForm(event.request);
	if (!sameOrigin(event.request.headers)) return json({ error: 'cross-origin', message: SAY.crossOrigin }, 403);
	const key = serverKey();
	// the body first, within its limit: nothing below waits once the limiter is asked
	let given: unknown;
	let back = '/settings';
	if (form) {
		const f = await readForm(event.request, 1024);
		if (!f.ok) return asRedirect({ kind: 'bad', status: f.status, error: f.error }, back);
		given = f.value.get('key') ?? undefined;
		back = backPath(f.value.get('back'));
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
	if (takeWriter(p.data) !== 'mine') return out({ kind: 'read-only' });
	const id = await newSession(p, key);
	const opts = { ...cookieOpts(event), maxAge: SESSION_MAX_AGE_S };
	event.cookies.set(COOKIE, id, { ...opts, httpOnly: true });
	event.cookies.set(HINT, '1', { ...opts, httpOnly: false });
	return out({ kind: 'ok' });
}

export async function DELETE(event: Ev): Promise<Response> {
	if (!sameOrigin(event.request.headers)) return json({ error: 'cross-origin', message: SAY.crossOrigin }, 403);
	const p = paths();
	const mine = event.cookies.get(COOKIE);
	const all = event.url.searchParams.get('all') === '1';
	const device = event.url.searchParams.get('device');
	if (p && (all || device)) {
		// signing out other devices takes a device that is signed in
		if (ownerOf(mine) !== 'ok') return json({ error: 'no-key', message: SAY.noKey }, 401);
		if (takeWriter(p.data) !== 'mine') return json({ error: 'read-only', message: SAY.readOnly }, 503);
		if (all) await endAllSessions(p);
		else if (device && /^[0-9a-f]{12}$/.test(device)) await endDevice(p, device);
		else return json({ error: 'invalid', message: 'Stet could not tell which device.' }, 400);
	} else if (p && takeWriter(p.data) === 'mine') await endSession(p, mine);
	const signedOut = all || !device || ownerOf(mine) !== 'ok';
	if (signedOut) {
		event.cookies.delete(COOKIE, { ...cookieOpts(event), httpOnly: true });
		event.cookies.delete(HINT, { ...cookieOpts(event), httpOnly: false });
	}
	return json({ ok: true });
}
