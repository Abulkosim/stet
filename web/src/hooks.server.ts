import type { Handle } from '@sveltejs/kit';
import boot from 'virtual:stet-boot';

// Every page carries the marks engine inline, right after its content (see app.html and
// src/lib/marks/dom.ts), so the marks are on their words in the first painted frame.
const script = `<script id="stet-marks">${boot}</script>`;

export const handle: Handle = async ({ event, resolve }) => {
	const res = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('<!--stet-marks-->', script),
	});
	// Stet is never shown inside another site's frame (Settings can change things), never
	// sniffed as another type, and tells the sources it links to nothing of where the reader came from.
	res.headers.set('x-frame-options', 'DENY');
	res.headers.set('content-security-policy', "frame-ancestors 'none'");
	res.headers.set('x-content-type-options', 'nosniff');
	res.headers.set('referrer-policy', 'same-origin');
	return res;
};
