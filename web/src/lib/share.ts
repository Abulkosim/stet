// What another app or a bookmarklet hands to /share: hostile until shown.
//
// The link: the `url` parameter, when it is there, is read as one address: a whole http(s)
// address that starts with its scheme and is on the public web, or nothing. An empty `url`
// is nothing too. Only when there is no `url` at all is the `text` used (Android puts the
// link there), and only when it is, whole, one such address. Nothing is searched for an
// address inside other text (review 4, F2): a link pulled out of junk is a link nobody
// chose. The page links to the parsed href, never to what was sent (Codex app-5).
//
// The title: plain text, with anything that looks like a tag taken out; shown as text.

import { isPublicHttpUrl } from '../../../shared/settings.ts';

/** `v` as a parsed href when it is a whole public http(s) address starting with its scheme; otherwise null. */
export function wholeLink(v: string): string | null {
	if (!/^https?:\/\//i.test(v) || !isPublicHttpUrl(v)) return null;
	try {
		// the href is what is sent: it must pass the inbox's own check too (a path of 語 grows when encoded, P3 11)
		const href = new URL(v).href;
		return isPublicHttpUrl(href) ? href : null;
	} catch {
		return null;
	}
}

/** What these readers need of an address's query: the page's own is read-only (SvelteKit 3). */
export type Query = Pick<URLSearchParams, 'get' | 'has'>;

export function linkFrom(params: Query): { url: string | null; given: string } {
	const hasUrl = params.has('url');
	const url = (params.get('url') ?? '').trim();
	const text = (params.get('text') ?? '').trim();
	const v = hasUrl ? url : text;
	const given = v || (params.get('title') ?? '').trim();
	return { url: v ? wholeLink(v) : null, given };
}

/** The title another app sent, as plain text: tags out, control characters out, cut short; null when nothing is left. */
export function titleFrom(params: Query): string | null {
	const t = (params.get('title') ?? '')
		.replace(/<\/?[a-z][^<>]*>/gi, ' ')
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 300);
	return t || null;
}

/** The most the native Send form may post, encoded (the inbox reads no more: inbox.ts). */
export const NATIVE_FORM_LIMIT = 4 * 1024;

/**
 * The fields the native Send form posts: the link, the installation, and the title only
 * when all of it, encoded, stays within the limit; the title is the one to go (app-7 8).
 */
export function formFields(url: string, title: string | null, installation: string | null): { url: string; title?: string; installation?: string } {
  const base: { url: string; title?: string; installation?: string } = { url, ...(installation ? { installation } : {}) };
  if (!title) return base;
  const withTitle = { ...base, title };
  return new URLSearchParams(withTitle).toString().length <= NATIVE_FORM_LIMIT ? withTitle : base;
}
