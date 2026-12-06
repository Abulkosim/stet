// Whether this device holds the owner key, as the server last said on a live page (app-6,
// impeccable R2). The session cookie cannot be read by the page, and a copy kept for
// offline is fetched without it, so offline the page asks this note instead: a device that
// has the key is told so offline too, and keeps a link in its outbox. The note is no key
// and opens nothing: every write is still checked by the server.

import type { Owner } from './owner.ts';

const K = 'stet:keyed';

/**
 * What a live page (never a kept copy) said about this device. A copy the worker answers
 * with may reach the page before the worker says it was kept, so the page's own word is
 * taken only while the device is online and the answer was made in the last minute.
 */
export function noteOwner(owner: Owner, servedAt?: string, now = Date.now()): void {
	if (servedAt !== undefined) {
		const age = now - Date.parse(servedAt);
		if (!(age >= -60_000 && age < 60_000) || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
	}
	try {
		if (owner === 'ok') localStorage.setItem(K, '1');
		else localStorage.removeItem(K);
	} catch {
		/* storage off: offline, the device reads as without the key */
	}
}

/** True when a live page last said this device has the key. */
export function keyedHere(): boolean {
	try {
		return localStorage.getItem(K) === '1';
	} catch {
		return false;
	}
}
