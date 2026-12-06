import { loadView, forClient } from '$lib/edition/source.server.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ setHeaders }) => {
	const view = loadView();
	// The service worker keeps a copy of this page only when it holds an edition.
	setHeaders({ 'x-stet-state': view.state, 'cache-control': 'no-cache' });
	return { view: forClient(view) };
};
