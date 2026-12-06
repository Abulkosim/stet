// The link in what another app hands to /share: the url parameter if it is a public web
// address, or the first such address in the text or title (Android puts it in the text).

import { isPublicHttpUrl } from '../../../shared/settings.ts';

const FIRST_URL = /https?:\/\/[^\s<>"']+/i;

export function linkFrom(params: URLSearchParams): { url: string | null; given: string } {
	const raw = [params.get('url'), params.get('text'), params.get('title')].map((v) => (v ?? '').trim()).filter(Boolean);
	for (const v of raw) {
		if (isPublicHttpUrl(v)) return { url: v, given: v };
		const m = FIRST_URL.exec(v)?.[0]?.replace(/[).,;:!?]+$/, '');
		if (m && isPublicHttpUrl(m)) return { url: m, given: v };
	}
	return { url: null, given: raw[0] ?? '' };
}

