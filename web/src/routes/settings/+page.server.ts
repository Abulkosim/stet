import { resolve } from 'node:path';
import { loadView } from '$lib/edition/source.server.ts';
import type { Shown } from '$lib/settings/model.ts';
import { paths, readSettings, readCatalog, readStatus, readInbox, configSources, defaults } from '$lib/server/data.ts';
import { ownerOf, COOKIE } from '$lib/server/owner.ts';
import { groupSources, zoneList, type SettingsView } from '$lib/settings/view.ts';
import { zoneLabel } from '$lib/settings/model.ts';
import type { PageServerLoad } from './$types';

// Settings reads the data folder on every visit (no-cache), so it shows what is there now.
// The service worker keeps the last copy, shown read-only when there is no connection.
export const load: PageServerLoad = ({ cookies, setHeaders, url }) => {
	setHeaders({ 'cache-control': 'no-cache' });
	const owner = ownerOf(cookies.get(COOKIE));
	const p = paths();
	const now = new Date();
	if (!p) {
		// no data folder: the defaults from config, read-only
		const fake = { data: '', config: process.env.STET_CONFIG_DIR ? resolve(process.env.STET_CONFIG_DIR) : resolve(process.cwd(), '../config') };
		const settings = defaults(fake);
		return {
			view: {
				owner, noData: true, settings, revision: 'none', from: 'defaults', settingsProblems: [],
				catalog: { state: 'missing', limits: [] }, groups: groupSources(configSources(fake), settings),
				status: { state: 'missing' }, links: { rows: [], state: 'missing', damagedLines: 0 },
				zones: zoneList(settings.timezone, now, zoneLabel), origin: url.origin, now: now.toISOString(),
			} satisfies SettingsView,
		};
	}
	const s = readSettings(p);
	const cat = readCatalog(p);
	const st = readStatus(p);
	// the edition Today shows, so a link read for it can point to where it ended
	const v = loadView(now);
	const ed = v.state === 'ok' || v.state === 'stale' ? v.edition : v.state === 'invalid' ? v.fallback : null;
	const shown: Shown | null = ed ? { date: ed.date, stories: new Set(ed.stories.map((x) => x.id)), trims: new Set(ed.trims.map((x) => x.id)), rest: !!ed.rest?.length } : null;
	const inbox = readInbox(p, shown);
	const view: SettingsView = {
		owner,
		noData: false,
		settings: s.settings,
		revision: s.revision,
		from: s.from,
		settingsProblems: s.problems,
		catalog: cat.state === 'ok' ? { state: 'ok', generatedAt: cat.value.generatedAt, limits: cat.value.limits } : cat.state === 'damaged' ? { state: 'damaged', limits: [], problems: cat.problems } : { state: 'missing', limits: [] },
		groups: groupSources(cat.state === 'ok' ? cat.value.sources : configSources(p), s.settings),
		status: st.state === 'ok' ? { state: 'ok', value: st.value } : st.state === 'damaged' ? { state: 'damaged', problems: st.problems } : { state: 'missing' },
		links: { rows: inbox.rows.slice(0, 50), state: inbox.state, damagedLines: inbox.damagedLines },
		zones: zoneList(s.settings.timezone, now, zoneLabel),
		origin: url.origin,
		now: now.toISOString(),
	};
	return { view };
};
