import { loadView, forClient } from '$lib/edition/source.server.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ setHeaders }) => {
	const view = loadView();
	// The service worker keeps a copy of this page, and of its data for in-app visits, only
	// when it holds an edition; it names the edition so a kept copy is refreshed when a new one is out.
	const ed = view.state === 'ok' || view.state === 'stale' ? view.edition : null;
	setHeaders({ 'x-stet-state': view.state, 'cache-control': 'no-cache', ...(ed ? { 'x-stet-edition': `${ed.number}/${ed.date}/${ed.generatedAt}` } : {}) });
	return { view: forClient(view) };
};
