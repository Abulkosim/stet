// Svelte attachment: {@attach marks()} on a block with data-marks="<key>" that holds an
// empty <svg class="marks">. The engine itself is the inline script (see dom.ts).

import type { Engine } from './dom.ts';

export function marks() {
	return (host: HTMLElement) => (window as unknown as { __stetMarks?: Engine }).__stetMarks?.observe(host);
}

/** {@attach outbound()} on a cut title: its outbound mark stays in view when the title is cut off. */
export function outbound() {
	return (title: HTMLElement) => (window as unknown as { __stetMarks?: Engine }).__stetMarks?.clamp(title);
}
