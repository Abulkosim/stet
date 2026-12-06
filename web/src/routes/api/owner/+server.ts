// The owner key, entered once per device. POST checks it (rate limited per address) and
// gives this device a token in an httpOnly, SameSite=Strict cookie; DELETE takes it away.
import type { RequestHandler } from './$types';
import { sameOrigin, readJson } from '$lib/server/request.ts';
import { COOKIE, HINT, TOKEN_MAX_AGE_MS, keyMatches, limiter, serverKey, tokenFor } from '$lib/server/owner.ts';
import { json, SAY, cookieOpts } from '$lib/server/guard.ts';

const minutes = (s: number) => (s <= 60 ? 'a minute' : `${Math.ceil(s / 60)} minutes`);

export const POST: RequestHandler = async (event) => {
	if (!sameOrigin(event.request.headers, event.url.origin)) return json({ error: 'cross-origin', message: SAY.crossOrigin }, 403);
	const key = serverKey();
	if (!key) return json({ error: 'writes-off', message: SAY.writesOff }, 503);
	let addr = 'unknown';
	try {
		addr = event.getClientAddress();
	} catch {
		/* no address: all such requests share one count */
	}
	const may = limiter.check(addr);
	if (!may.ok) return json({ error: 'rate-limited', retryAfter: may.retryAfter, message: `Too many wrong keys. Try again in ${minutes(may.retryAfter)}.` }, 429, { 'retry-after': String(may.retryAfter) });
	const body = await readJson(event.request, 1024);
	if (!body.ok) return json({ error: body.error, message: SAY.notJson }, body.status);
	const given = (body.value as { key?: unknown } | null)?.key;
	if (!keyMatches(given, key)) {
		const f = limiter.fail(addr);
		if (f.retryAfter) return json({ error: 'rate-limited', retryAfter: f.retryAfter, message: `That key is not right, and that was the fifth try this minute. Try again in ${minutes(f.retryAfter)}.` }, 429, { 'retry-after': String(f.retryAfter) });
		return json({ error: 'wrong-key', left: f.left, message: `That key is not right. ${f.left === 1 ? 'One more try' : `${f.left} more tries`} this minute.` }, 403);
	}
	limiter.succeed(addr);
	const opts = { ...cookieOpts(event), maxAge: Math.floor(TOKEN_MAX_AGE_MS / 1000) };
	event.cookies.set(COOKIE, tokenFor(key, Date.now()), { ...opts, httpOnly: true });
	event.cookies.set(HINT, '1', { ...opts, httpOnly: false });
	return json({ ok: true });
};

export const DELETE: RequestHandler = async (event) => {
	if (!sameOrigin(event.request.headers, event.url.origin)) return json({ error: 'cross-origin', message: SAY.crossOrigin }, 403);
	event.cookies.delete(COOKIE, { ...cookieOpts(event), httpOnly: true });
	event.cookies.delete(HINT, { ...cookieOpts(event), httpOnly: false });
	return json({ ok: true });
};
