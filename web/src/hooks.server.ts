import type { Handle } from '@sveltejs/kit';
import boot from 'virtual:stet-boot';

// Every page carries the marks engine inline, right after its content (see app.html and
// src/lib/marks/dom.ts), so the marks are on their words in the first painted frame.
const script = `<script id="stet-marks">${boot}</script>`;

export const handle: Handle = ({ event, resolve }) =>
	resolve(event, {
		transformPageChunk: ({ html }) => html.replace('<!--stet-marks-->', script),
	});
