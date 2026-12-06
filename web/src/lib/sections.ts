// Which section a path belongs to, and what the loading line calls it.

import type { Section } from './components/Nav.svelte';

export function sectionOf(path: string): Section {
	if (path === '/') return 'today';
	if (path === '/rest') return 'rest';
	if (path === '/saved') return 'saved';
	if (path === '/settings') return 'settings';
	return null;
}

export const SECTION_NAMES: Record<string, string> = { today: 'Today', rest: 'The rest', saved: 'Saved', settings: 'Settings' };
