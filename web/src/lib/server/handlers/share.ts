// What another app or a bookmarklet hands to /share: hostile until shown. The link is
// taken only if it is a public web address, and shown as text with its title. Opening the
// page never sends it (review 4, finding 7): a GET is a preview, whoever opened it; the
// reader sends it with the button, which posts to /api/inbox through the guarded route.
import type { RequestEvent } from '@sveltejs/kit';
import { linkFrom, titleFrom } from '../../share.ts';
import { paths, readInstallation } from '../data.ts';
import { COOKIE, ownerOf, keyTooShort, serverKey } from '../owner.ts';
import { lockHolder } from '../lock.ts';
import { SHARE_OUTCOMES } from './inbox.ts';

const KEY_OUTCOMES = ['ok', 'wrong', 'limited', 'off', 'too-short', 'no-data', 'read-only', 'unsafe', 'bad'] as const;

export function shareLoad({ url, cookies, setHeaders }: Pick<RequestEvent, 'url' | 'cookies' | 'setHeaders'>) {
	setHeaders({ 'cache-control': 'private, no-store' });
	const { url: link, given } = linkFrom(url.searchParams);
	const p = paths();
	const owner = p ? ownerOf(cookies.get(COOKIE)) : 'off';
	// the title another app sent, as plain text, tags out: shown as text, never rendered as HTML
	const t = titleFrom(url.searchParams);
	return {
		link,
		given: given.slice(0, 300),
		owner,
		// what a Send made without JavaScript came back with (N15): a fixed code, or nothing
		sent: ((SHARE_OUTCOMES as readonly string[]).includes(url.searchParams.get('sent') ?? '') ? url.searchParams.get('sent') : null) as (typeof SHARE_OUTCOMES)[number] | null,
		title: t && t !== link ? t : null,
		// what the key form said, when it was posted without JavaScript (P2 10): a fixed word, or nothing
		keyCame: (KEY_OUTCOMES.find((k) => k === url.searchParams.get('key')) ?? null) as (typeof KEY_OUTCOMES)[number] | null,
		// why sending is off, when it is: each its own reason (impeccable review 4, F15)
		noData: !p,
		keyTooShort: keyTooShort(),
		readOnly: !!p && !!serverKey() && ['other', 'unsafe'].includes(lockHolder(p.data)),
		// which Stet this is: a link kept on the device is bound to it (D)
		installation: p ? readInstallation(p) : null,
	};
}
