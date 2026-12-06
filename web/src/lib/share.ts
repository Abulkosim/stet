// The link in what another app hands to /share. The `url` parameter, when given, is read
// as one address: a public web address or nothing. Only when there is no `url` is the
// `text` used (Android puts the link there), and only when it is, whole, one public web
// address. Nothing is searched for an address inside other text (review 4, F2): a link
// pulled out of junk is a link nobody chose.

import { isPublicHttpUrl } from '../../../shared/settings.ts';

export function linkFrom(params: URLSearchParams): { url: string | null; given: string } {
	const url = (params.get('url') ?? '').trim();
	const text = (params.get('text') ?? '').trim();
	const given = url || text || (params.get('title') ?? '').trim();
	const v = url || text;
	return { url: v && isPublicHttpUrl(v) ? v : null, given };
}
