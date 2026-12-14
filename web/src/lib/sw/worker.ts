// The service worker's logic, apart from SvelteKit's build manifest so it can be tested
// in Node (service-worker/index.ts passes the manifest in).
//
// Offline is a promise: after one visit, Today loads with no network, whichever way the
// reader comes to it; so do The rest of the same edition and the last Settings seen.
// - The shell (scripts, styles, fonts, icons, the prerendered Saved and Offline pages)
//   is precached per build and served from the cache; any build's cache answers, so a page
//   kept by an older build still finds its scripts.
// - Today, The rest and Settings are each network first, as a page (a full load) and as the
//   data the app's router asks for (an in-app visit, /__data.json). The copy kept for
//   offline is fetched without the session (credentials omitted), so it never holds what
//   one signed-in device saw (review 4, finding 15); the page the reader gets online is
//   theirs, private and not stored.
// - Pages are kept per build (review 4, finding 16): an update fills its own page cache;
//   an older build's caches go only when the new one holds every page the old one did, so
//   a failed refresh during an update leaves the old page and the scripts it needs.
// - With no network, the kept copy is served: the page marked so it says it is offline,
//   the data with a word to the page that it came from the device, and when it was kept.
// - With no network and no kept copy: the Offline page for a full load; for an in-app
//   visit, the error page says the device has no copy yet.
// - An older build's shell stays while a tab that loaded with it is open (its lazy scripts),
//   and goes at the first visit after the last such tab closed (Codex app-5, E).
// - The first slice's page cache (stet-pages-1, 0103da9) kept Settings and The rest as the
//   signed-in reader saw them: those copies are deleted on activate and never served (E).
// - The word to the page that its data came from the device or fresh names its route, so
//   one page's fresh data cannot clear another's snapshot (E).

/** What the worker uses of its global scope and events (typed here: this file is checked with the page's libraries). */
interface Waits {
	waitUntil(p: Promise<unknown>): void;
}
interface Fetching extends Waits {
	request: Request;
	clientId: string;
	respondWith(r: Promise<Response>): void;
}
export interface WorkerScope {
	location: { origin: string };
	addEventListener(type: 'install' | 'activate', h: (e: Waits) => void): void;
	addEventListener(type: 'fetch', h: (e: Fetching) => void): void;
	skipWaiting(): Promise<void>;
	clients: {
		claim(): Promise<void>;
		get(id: string): Promise<{ postMessage(m: unknown): void } | null | undefined>;
		matchAll(o?: { type?: 'window'; includeUncontrolled?: boolean }): Promise<readonly { id: string }[]>;
	};
}

export interface Manifest {
	build: string[];
	files: string[];
	prerendered: string[];
	version: string;
}

const TODAY = '/';
const DATA = '/__data.json';
const REST = '/rest';
const REST_DATA = '/rest/__data.json';
const SETTINGS = '/settings';
const SETTINGS_DATA = '/settings/__data.json';
/** The pages kept on the device, and the data the app's router asks for on an in-app visit to each. */
const KEPT: Record<string, string> = { [TODAY]: DATA, [REST]: REST_DATA, [SETTINGS]: SETTINGS_DATA };
const KEPT_DATA: Record<string, string> = { [DATA]: TODAY, [REST_DATA]: REST, [SETTINGS_DATA]: SETTINGS };
/** /share, kept bare (no query) and without the session: offline, it renders from its own URL (impeccable review 4, F11) */
const SHARE = '/share';
const ALL_KEPT = [TODAY, DATA, REST, REST_DATA, SETTINGS, SETTINGS_DATA, SHARE];
const NETWORK_WAIT = 4000;
/** The first slice's page cache, and what it kept as one signed-in reader saw it. */
const LEGACY = 'stet-pages-1';
const LEGACY_PERSONAL = new Set([SETTINGS, SETTINGS_DATA, REST, REST_DATA, SHARE]);
/** Shells of older builds waiting for the tabs that loaded with them to close. */
const META = 'stet-meta';
const RETIRED = '/__stet/retired';
/** The files under /_app/ whose names do not change from build to build. */
const UNVERSIONED_APP = new Set(['/_app/version.json', '/_app/env.js']);

export function startWorker(sw: WorkerScope, m: Manifest, o: { wait?: number } = {}) {
	const SHELL = `stet-shell-${m.version}`;
	const PAGES = `stet-pages-${m.version}`;
	const wait = o.wait ?? NETWORK_WAIT;
	const shell = [...m.build, ...m.files.filter((f) => !f.endsWith('.DS_Store')), ...m.prerendered];
	const shellSet = new Set(shell);

	/** Keeps a response: Today's and The rest's if it carries an edition, Settings' if it came whole. */
	async function keep(key: string, res: Response, cacheName = PAGES): Promise<boolean> {
		const state = res.headers.get('x-stet-state');
		const page = KEPT_DATA[key] ?? key;
		if (!res.ok || (page !== SETTINGS && page !== SHARE && state !== 'ok' && state !== 'stale')) return false;
		await (await caches.open(cacheName)).put(key, res);
		return true;
	}

	/** The kept copy, fetched without the session, into this build's page cache. */
	async function refresh(key: string, cacheName = PAGES): Promise<boolean> {
		try {
			return await keep(key, await fetch(key, { cache: 'no-store', credentials: 'omit' }), cacheName);
		} catch {
			return false;
		}
	}

	/** The page caches, this build's first. */
	async function pageCaches(): Promise<string[]> {
		const all = (await caches.keys()).filter((k) => k.startsWith('stet-pages-'));
		return [PAGES, ...all.filter((k) => k !== PAGES)];
	}

	/** The newest kept copy of `key`, from this build's cache or an older one. */
	async function kept(key: string): Promise<Response | null> {
		for (const name of await pageCaches()) {
			if (name === LEGACY && LEGACY_PERSONAL.has(key)) continue;
			if (!(await caches.has(name))) continue;
			const hit = await (await caches.open(name)).match(key);
			if (hit) return hit;
		}
		return null;
	}

	async function keptEdition(key: string): Promise<string | null> {
		return (await kept(key))?.headers.get('x-stet-edition') ?? null;
	}

	/** Both copies of Today and of The rest, so a full load and an in-app visit each have one. */
	async function refreshToday(): Promise<void> {
		await Promise.all([TODAY, DATA, REST, REST_DATA].map((k) => refresh(k)));
	}

	sw.addEventListener('install', (event) => {
		event.waitUntil(
			(async () => {
				await (await caches.open(SHELL)).addAll(shell);
				// this build's pages; one that cannot be fetched now stays in the older build's cache
				await Promise.all(ALL_KEPT.map((k) => refresh(k)));
				await sw.skipWaiting();
			})(),
		);
	});

	type Retired = { shells: string[]; tabs: string[] };
	async function retired(): Promise<Retired> {
		if (!(await caches.has(META))) return { shells: [], tabs: [] };
		const r = await (await caches.open(META)).match(RETIRED);
		const v = r ? ((await r.json().catch(() => null)) as Retired | null) : null;
		return v && Array.isArray(v.shells) && Array.isArray(v.tabs) ? v : { shells: [], tabs: [] };
	}
	const openTabs = async () => new Set((await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((c) => c.id));

	/** An older build's shell goes, but only once no tab open when it was retired is open still. */
	async function retire(shells: string[]): Promise<void> {
		if (!shells.length) return;
		const r = await retired();
		const next: Retired = { shells: [...new Set([...r.shells, ...shells])], tabs: [...new Set([...r.tabs, ...(await openTabs())])] };
		await (await caches.open(META)).put(RETIRED, new Response(JSON.stringify(next), { headers: { 'content-type': 'application/json' } }));
	}
	async function sweep(): Promise<void> {
		const r = await retired();
		if (!r.shells.length) return;
		const open = await openTabs();
		if (r.tabs.some((id) => open.has(id))) return;
		for (const name of r.shells) if (name !== SHELL) await caches.delete(name);
		await caches.delete(META);
	}

	sw.addEventListener('activate', (event) => {
		event.waitUntil(
			(async () => {
				// the first slice's signed-in copies: gone (lookups skip them already)
				if (await caches.has(LEGACY)) {
					const legacy = await caches.open(LEGACY);
					for (const k of LEGACY_PERSONAL) await legacy.delete(k);
				}
				const mine = await caches.open(PAGES);
				const have = new Set((await mine.keys()).map((r) => new URL(r.url).pathname));
				for (const name of await caches.keys()) {
					if (!name.startsWith('stet-pages-') || name === PAGES) continue;
					const old = await (await caches.open(name)).keys();
					// complete: every page the old build kept is kept by this one
					if (old.every((r) => have.has(new URL(r.url).pathname))) {
						await caches.delete(name);
						await retire([name.replace('stet-pages-', 'stet-shell-')]);
					}
				}
				// shells with no pages left to serve (a page cache from before pages were kept per
				// build, stet-pages-1, does not say which shell it needs: they stay while it does)
				const legacy = await caches.has(LEGACY);
				const unused: string[] = [];
				for (const name of await caches.keys()) {
					if (legacy || !name.startsWith('stet-shell-') || name === SHELL) continue;
					if (!(await caches.has(name.replace('stet-shell-', 'stet-pages-')))) unused.push(name);
				}
				await retire(unused);
				await sweep();
				await sw.clients.claim();
			})(),
		);
	});

	/** A kept page, marked offline: <html data-offline> shows the notice the server wrote into it. */
	async function keptPage(path: string): Promise<Response | null> {
		const res = await kept(path);
		if (!res) return null;
		const html = (await res.text()).replace('<html lang="en"', '<html lang="en" data-offline');
		const headers = new Headers(res.headers);
		headers.delete('content-length');
		return new Response(html, { status: 200, headers });
	}

	/**
	 * A file of the shell. An unversioned path (/saved, /offline, a static file) comes from
	 * this build's shell, never an older one a tab still holds; older shells are searched
	 * only for hashed assets, which name their build (P2 8).
	 */
	async function fromShell(path: string): Promise<Response | undefined> {
		if (path.startsWith('/_app/') && !UNVERSIONED_APP.has(path)) return caches.match(path);
		return (await caches.open(SHELL)).match(path);
	}

	async function offlinePage(): Promise<Response> {
		const res = await fromShell('/offline');
		return res ?? new Response('No connection.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
	}

	/** Offline, a page that is not on the device: with Today kept, the offline page leads to it. */
	async function notKept(): Promise<Response> {
		const page = await offlinePage();
		if (!(await kept(TODAY)) || !page.ok) return page;
		// data-rest: The rest is kept too, so the page can offer it (impeccable review 4, F19)
		const marks = (await kept(REST)) ? ' data-elsewhere data-rest' : ' data-elsewhere';
		const html = (await page.text()).replace('<html lang="en"', `<html lang="en"${marks}`);
		const headers = new Headers(page.headers);
		headers.delete('content-length');
		return new Response(html, { status: 200, headers });
	}

	/** /share: online as it is; offline, the kept bare page, which reads the link from its own URL. */
	async function shareNavigate(event: Fetching): Promise<Response> {
		const { soon, late } = network(event.request);
		const res = await soon;
		if (res) {
			if (res.ok) event.waitUntil(refresh(SHARE).catch(() => false));
			return res;
		}
		return (await keptPage(SHARE)) ?? (await late) ?? (await notKept());
	}

	/** The network's answer, or null when it fails or takes longer than the wait. */
	function network(request: Request): { soon: Promise<Response | null>; late: Promise<Response | null> } {
		const late = fetch(request).then(
			(res) => res,
			() => null,
		);
		const timeout = new Promise<null>((ok) => setTimeout(() => ok(null), wait));
		return { soon: Promise.race([late, timeout]), late };
	}

	/** A new edition seen: keep the other copies of it too, for the next visit offline. */
	async function follow(res: Response, data: string): Promise<void> {
		const named = res.headers.get('x-stet-edition');
		if (!named) return;
		const stale = await Promise.all([DATA, REST_DATA].map(async (k) => k !== data && named !== (await keptEdition(k))));
		if (stale.some(Boolean)) await refreshToday();
	}

	/** After an online answer: the kept copies of this page, fetched without the session. */
	async function afterOnline(page: string, res: Response, key: string): Promise<void> {
		if (page === TODAY) {
			// Today does not depend on the session: the answer itself is kept
			await keep(key, res.clone());
			await follow(res, key === TODAY ? DATA : key);
		} else {
			await Promise.all([refresh(page), refresh(KEPT[page])]);
			if (page === REST) await follow(res, REST_DATA);
		}
	}

	async function keptNavigate(event: Fetching, path: string): Promise<Response> {
		const { soon, late } = network(event.request);
		const res = await soon;
		if (res) {
			if (res.ok) event.waitUntil(afterOnline(path, res, path).catch(() => {}));
			return res;
		}
		return (await keptPage(path)) ?? (await late) ?? (path === TODAY ? await offlinePage() : await notKept());
	}

	/** Tells the page whether the data it asked for came from the device, and when it was kept. */
	async function tell(clientId: string, route: string, isKept: boolean, at: string | null = null): Promise<void> {
		const client = clientId ? await sw.clients.get(clientId) : null;
		client?.postMessage({ stet: 'kept', kept: isKept, at, route });
	}

	async function keptData(event: Fetching, key: string): Promise<Response> {
		const { soon, late } = network(event.request);
		const res = await soon;
		if (res) {
			if (res.ok) {
				event.waitUntil(afterOnline(KEPT_DATA[key], res, key).catch(() => {}));
				event.waitUntil(tell(event.clientId, KEPT_DATA[key], false));
			}
			return res;
		}
		const copy = await kept(key);
		if (copy) {
			const date = copy.headers.get('date');
			event.waitUntil(tell(event.clientId, KEPT_DATA[key], true, date ? new Date(date).toISOString() : null));
			return copy;
		}
		return (await late) ?? Response.error();
	}

	sw.addEventListener('fetch', (event) => {
		const { request } = event;
		if (request.method !== 'GET') return;
		const url = new URL(request.url);
		if (url.origin !== sw.location.origin) return;
		// a visit: an older build's shell may go now, if its last tab has closed
		if (request.mode === 'navigate') event.waitUntil(sweep().catch(() => {}));
		if (request.mode === 'navigate' && url.pathname === SHARE) {
			event.respondWith(shareNavigate(event));
			return;
		}
		if (request.mode === 'navigate' && KEPT[url.pathname]) {
			event.respondWith(keptNavigate(event, url.pathname));
			return;
		}
		if (KEPT_DATA[url.pathname]) {
			event.respondWith(keptData(event, url.pathname));
			return;
		}
		if (shellSet.has(url.pathname) || url.pathname.startsWith('/_app/')) {
			// this build's shell, or an older build's for a page it kept
			event.respondWith(fromShell(url.pathname).then((hit) => hit ?? fetch(request)));
			return;
		}
		if (request.mode === 'navigate') {
			event.respondWith(fetch(request).catch(async () => (await caches.match(url.pathname)) ?? notKept()));
		}
	});
}
