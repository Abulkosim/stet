import { join, resolve } from 'node:path';
import { loadView } from '$lib/edition/source.server.ts';
import type { Shown } from '$lib/settings/model.ts';
import { paths, readSettings, readCatalog, readStatus, readInbox, configSources, defaults, readInstallation } from '$lib/server/data.ts';
import { ownerOf, devicesUnknown, COOKIE, serverKey, keyTooShort } from '$lib/server/owner.ts';
import { listSessions } from '$lib/server/sessions.ts';
import { lockHolder } from '$lib/server/lock.ts';
import { publicOrigin } from '$lib/server/request.ts';
import { groupSources, zoneList, type SettingsView } from '$lib/settings/view.ts';
import { zoneLabel } from '$lib/settings/model.ts';
import type { PageServerLoad } from './$types';

// Settings reads the data folder on every visit, so it shows what is there now. What it
// says depends on this device's session, so it is private and never stored (review 4,
// finding 15); the service worker keeps a copy fetched without the session for offline.
export const load: PageServerLoad = ({ cookies, setHeaders, request }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const cookie = cookies.get(COOKIE);
	const owner = ownerOf(cookie);
	const origin = publicOrigin(request.headers);
	const short = keyTooShort();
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
				zones: zoneList(settings.timezone, now, zoneLabel), origin, now: now.toISOString(), ...(short ? { keyTooShort: true } : {}),
			} satisfies SettingsView,
		};
	}
	const s = readSettings(p);
	const cat = readCatalog(p);
	const st = readStatus(p);
	// the edition Today shows, so a link read for it can point to where it ended
	const v = loadView(now);
	const ed = v.state === 'ok' || v.state === 'stale' ? v.edition : v.state === 'invalid' ? v.fallback : null;
	const shown: Shown | null = ed ? { date: ed.date, stories: new Set(ed.stories.map((x) => x.id)), trims: new Set(ed.trims.map((x) => x.id)), rest: !!ed.rest?.length, restIds: new Map((ed.rest ?? []).flatMap((x) => x.items.map((i) => [i.url, i.id] as [string, string]))), titles: new Map([...ed.trims.map((x) => [x.url, x.title] as [string, string]), ...(ed.rest ?? []).flatMap((x) => x.items.map((i) => [i.url, i.title] as [string, string]))]) } : null;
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
		origin,
		now: now.toISOString(),
		...(short ? { keyTooShort: true } : {}),
		// with writes on, another live process may hold the folder's writer lock (asked, not taken: a GET writes nothing)
		...(serverKey() && ['other', 'unsafe'].includes(lockHolder(p.data)) ? { readOnlyLock: true } : {}),
		installation: readInstallation(p),
		...(owner === 'ok' ? { devices: listSessions(p, serverKey(), cookie) } : {}),
		...(owner === 'none' && devicesUnknown(cookie) ? { devicesUnknown: true } : {}),
		...(owner === 'ok' && s.from === 'unreadable' ? { settingsFile: join(p.data, 'reader', 'settings.json') } : {}),
	};
	return { view };
};
