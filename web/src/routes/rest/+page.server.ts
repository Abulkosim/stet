import { loadView } from '#lib/edition/source.server.ts';
import { restSections } from '#lib/rest/rest.ts';
import { ownerOf, COOKIE } from '#lib/server/owner.ts';
import { paths, readInstallation } from '#lib/server/data.ts';
import type { PageServerLoad } from './$types';

// The rest is read from the same edition file as Today, and is not part of Today's page
// data: only the edition's name, its window and its deeper layer come here.
export const load: PageServerLoad = ({ setHeaders, cookies }) => {
	const view = loadView();
	const edition = view.state === 'ok' || view.state === 'stale' ? view.edition : view.state === 'invalid' ? view.fallback : null;
	// the service worker keeps this page with Today, named by the same edition (service-worker/index.ts)
	const keep = view.state === 'ok' || view.state === 'stale';
	setHeaders({ 'x-stet-state': view.state, 'cache-control': 'no-cache', ...(keep ? { 'x-stet-edition': `${view.edition.number}/${view.edition.date}/${view.edition.generatedAt}` } : {}) });
	return {
		state: view.state,
		servedAt: view.servedAt,
		problems: view.state === 'invalid' ? { problems: view.problems, file: view.file } : null,
		edition: edition && { number: edition.number, date: edition.date, timezone: edition.timezone, window: edition.window, stories: edition.stories.map((s) => ({ id: s.id, headline: s.headline })) },
		sections: edition ? restSections(edition) : null,
		owner: ownerOf(cookies.get(COOKIE)),
		installation: (() => {
			const p = paths();
			return p ? readInstallation(p) : null;
		})(),
	};
};
