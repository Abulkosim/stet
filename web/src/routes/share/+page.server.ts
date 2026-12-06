import { linkFrom } from '$lib/share.ts';
import { appendLink, paths } from '$lib/server/data.ts';
import { COOKIE, ownerOf } from '$lib/server/owner.ts';
import type { PageServerLoad } from './$types';

// What another app or a bookmarklet hands to /share: hostile until shown. The link is
// taken only if it is a public web address, shown as text, and sent when the reader says
// so. It is sent at once only when this device has the key AND the reader opened the page
// themselves (a share sheet, a shortcut, the address bar: Sec-Fetch-Site "none"), never
// for a page another site sent here or a prefetch.

export const load: PageServerLoad = async ({ url, cookies, request, setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	const { url: link, given } = linkFrom(url.searchParams);
	const p = paths();
	const owner = p ? ownerOf(cookies.get(COOKIE)) : 'off';
	const h = request.headers;
	const own = h.get('sec-fetch-site') === 'none' && h.get('sec-fetch-user') !== '?0' && !/prefetch|prerender/i.test(`${h.get('sec-purpose') ?? ''} ${h.get('purpose') ?? ''}`);
	let sent: 'sent' | 'duplicate' | null = null;
	if (link && p && owner === 'ok' && own) {
		const r = await appendLink(p, { url: link });
		if (r.ok) sent = r.duplicate ? 'duplicate' : 'sent';
	}
	// what came, as text, cut short: it is shown, never followed or rendered as HTML
	return { link, given: given.slice(0, 300), owner, sent };
};
