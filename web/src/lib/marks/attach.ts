// Svelte attachment: {@attach marks({ key })} on a block that holds an empty <svg class="marks">.

import { observe } from './dom.ts';

export function marks(opts: { key: string; animate?: () => boolean }) {
	return (host: HTMLElement) => observe(host, { key: opts.key, animate: opts.animate?.() ?? false });
}

/**
 * The opener draws once per edition per device: true the first time this edition is
 * opened here (and motion is allowed), false after.
 */
export function firstLook(edition: { number: number; date: string }): boolean {
	const id = `${edition.number}/${edition.date}`;
	try {
		if (localStorage.getItem('stet:drawn') === id) return false;
		localStorage.setItem('stet:drawn', id);
	} catch {
		return false;
	}
	return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}
