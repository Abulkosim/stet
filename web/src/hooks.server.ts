import type { Handle, ServerInit } from '@sveltejs/kit';
import { building } from '$app/environment';
import boot from 'virtual:stet-boot';
import { keyTooShort, serverKey } from '$lib/server/owner.ts';
import { paths, ensureInstallation } from '$lib/server/data.ts';
import { takeWriter } from '$lib/server/lock.ts';
import { originOf } from '$lib/server/request.ts';
import { MISDIRECTED } from '$lib/server/origins.ts';

// At start: one line when the owner key is too short to trust (never the key), and, with
// writes on, this process takes the data folder's writer lock; another live process
// holding it leaves this one read-only, and Settings says so (review 4, findings 10, 18).
// The lock is an exclusive SQLite transaction the kernel drops with the process (lock.ts).
export const init: ServerInit = () => {
	if (building) return;
	if (keyTooShort()) console.warn('stet: STET_OWNER_KEY is shorter than 24 characters, so changes are off. Set a longer key and start Stet again.');
	const p = paths();
	if (!p || !serverKey()) return;
	const w = takeWriter(p.data);
	if (w === 'other') console.warn('stet: another Stet process is writing to this data folder, so this one only reads.');
	else if (w === 'unsafe') console.warn(`stet: ${p.data}/reader is a link, not a folder, or belongs to another user, so this Stet does not write there.`);
	// which Stet this is, made once by the writer (links kept on a device are bound to it)
	else return ensureInstallation(p).then(() => {});
};

// Every page carries the marks engine inline, right after its content (see app.html and
// src/lib/marks/dom.ts), so the marks are on their words in the first painted frame.
const script = `<script id="stet-marks">${boot}</script>`;

// Pages whose answer depends on this device's session: never stored by a cache, shared or
// not; the service worker keeps its own copy, fetched without the session (review 4, finding 15).
const PERSONAL = /^\/(rest|settings|share)(\/__data\.json)?$/;

export const handle: Handle = async ({ event, resolve }) => {
	// a host this Stet does not answer at (a rebound name, a mistyped proxy): refused, reads too
	// (pages made at build time are made by SvelteKit itself, at no address)
	if (!building && !originOf(event.request.headers)) return new Response(MISDIRECTED, { status: 421, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
	const res = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('<!--stet-marks-->', script),
	});
	// Stet is never shown inside another site's frame (Settings can change things), never
	// sniffed as another type, and tells the sources it links to nothing of where the reader came from.
	res.headers.set('x-frame-options', 'DENY');
	res.headers.set('content-security-policy', "frame-ancestors 'none'");
	res.headers.set('x-content-type-options', 'nosniff');
	res.headers.set('referrer-policy', 'same-origin');
	if (PERSONAL.test(event.url.pathname)) res.headers.set('cache-control', 'private, no-store');
	return res;
};
