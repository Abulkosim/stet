// What another app or a bookmarklet hands to /share: hostile until shown. The link is
// taken only if it is a public web address, and shown as text with its title. Opening the
// page never sends it (review 4, finding 7): a GET is a preview, whoever opened it; the
// reader sends it with the button, which posts to /api/inbox through the guarded route.
import type { RequestEvent } from '@sveltejs/kit';
import { linkFrom } from '../../share.ts';
import { paths } from '../data.ts';
import { COOKIE, ownerOf, keyTooShort, serverKey } from '../owner.ts';
import { lockHolder } from '../lock.ts';

export function shareLoad({ url, cookies, setHeaders }: Pick<RequestEvent, 'url' | 'cookies' | 'setHeaders'>) {
	setHeaders({ 'cache-control': 'private, no-store' });
	const { url: link, given } = linkFrom(url.searchParams);
	const p = paths();
	const owner = p ? ownerOf(cookies.get(COOKIE)) : 'off';
	// the title another app sent, as plain text, cut short: shown, never rendered as HTML
	const t = (url.searchParams.get('title') ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300);
	return {
		link,
		given: given.slice(0, 300),
		owner,
		sent: null as 'sent' | 'duplicate' | null,
		title: t && t !== link ? t : null,
		// why sending is off, when it is: each its own reason (impeccable review 4, F15)
		noData: !p,
		keyTooShort: keyTooShort(),
		readOnly: !!p && !!serverKey() && lockHolder(p.data) === 'other',
	};
}
