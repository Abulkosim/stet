// The service worker, run in Node over a fake cache store: kept copies never hold a
// session's view, and an update that cannot refresh Settings keeps the old page and the
// scripts it needs (review 4, findings 15 and 16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, type WorkerScope } from '../../src/lib/sw/worker.ts';

const ORIGIN = 'http://127.0.0.1:5311';
const path = (k: RequestInfo | URL) => (typeof k === 'string' ? new URL(k, ORIGIN).pathname : k instanceof URL ? k.pathname : new URL(k.url).pathname);

class FakeCache {
	m = new Map<string, Response>();
	async put(k: RequestInfo, r: Response) { this.m.set(path(k), r.clone()); }
	async match(k: RequestInfo) { return this.m.get(path(k))?.clone(); }
	async keys() { return [...this.m.keys()].map((p) => new Request(ORIGIN + p)); }
	async delete(k: RequestInfo) { return this.m.delete(path(k)); }
	async addAll(ks: string[]) { for (const k of ks) this.m.set(path(k), new Response(`asset ${k}`, { headers: { 'content-type': 'text/javascript' } })); }
}
class FakeStorage {
	c = new Map<string, FakeCache>();
	async open(n: string) { if (!this.c.has(n)) this.c.set(n, new FakeCache()); return this.c.get(n)!; }
	async has(n: string) { return this.c.has(n); }
	async keys() { return [...this.c.keys()]; }
	async delete(n: string) { return this.c.delete(n); }
	async match(k: RequestInfo) { for (const c of this.c.values()) { const r = await c.match(k); if (r) return r; } return undefined; }
}

const page = (name: string, build: string) => `<!doctype html><html lang="en"><head><script src="/_app/${build}.js"></script></head><body>${name}</body></html>`;

/** The server, as the worker sees it through fetch; `down` paths fail, `offline` fails everything. */
function net(build: { v: string }) {
	const calls: { path: string; credentials?: RequestCredentials }[] = [];
	const ctl = { offline: false, down: new Set<string>() };
	const f = async (input: RequestInfo | URL, init?: RequestInit) => {
		const p = path(input);
		const credentials = init?.credentials ?? (input instanceof Request ? input.credentials : undefined);
		calls.push({ path: p, credentials });
		if (ctl.offline || ctl.down.has(p)) throw new TypeError('network');
		const personal = credentials !== 'omit' && (input instanceof Request ? input.headers.get('cookie') : null);
		const body = p.endsWith('__data.json') ? JSON.stringify({ page: p, owner: personal ? 'ok' : 'none' }) : page(`${p} owner=${personal ? 'ok' : 'none'}`, build.v);
		return new Response(body, { headers: { 'content-type': p.endsWith('.json') ? 'application/json' : 'text/html', 'x-stet-state': 'ok', 'x-stet-edition': '7/2026-12-06/x', date: new Date('2026-12-06T08:00:00Z').toUTCString() } });
	};
	return { f, calls, ctl };
}

/** The open tabs, shared by every worker scope (they outlive a worker update). */
const tabs = new Set<string>();

function scope() {
	const handlers = new Map<string, (e: unknown) => void>();
	const messages: unknown[] = [];
	const sw = {
		location: new URL(ORIGIN + '/service-worker.js'),
		addEventListener: (t: string, h: (e: unknown) => void) => handlers.set(t, h),
		skipWaiting: async () => {},
		clients: {
			claim: async () => {},
			get: async () => ({ postMessage: (m: unknown) => messages.push(m) }),
			matchAll: async () => [...tabs].map((id) => ({ id })),
		},
	};
	const run = async (type: string, extra: Record<string, unknown> = {}) => {
		const waits: Promise<unknown>[] = [];
		let responded: Promise<Response> | undefined;
		handlers.get(type)!({ ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => (responded = p) });
		const res = responded ? await responded : undefined;
		await Promise.all(waits);
		await Promise.all(waits);
		return res;
	};
	return { sw: sw as unknown as WorkerScope, run, messages };
}

const nav = (p: string, cookie = true) => ({ request: new Request(ORIGIN + p, { headers: cookie ? { cookie: 'stet_owner=abc' } : {} }), clientId: 'c1' });
const asNavigate = (r: { request: Request }) => {
	Object.defineProperty(r.request, 'mode', { value: 'navigate' });
	return r;
};

test('review 4, finding 15: the kept Settings is fetched without the session; the signed-in page is not kept', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	const build = { v: 'v1' };
	const n = net(build);
	globalThis.fetch = n.f as typeof fetch;
	const s = scope();
	startWorker(s.sw, { build: ['/_app/v1.js'], files: [], prerendered: ['/offline'], version: 'v1' }, { wait: 50 });
	await s.run('install');
	await s.run('activate');
	const online = await s.run('fetch', asNavigate(nav('/settings')));
	assert.match(await online!.text(), /owner=ok/, 'the reader gets their own page online');
	const keptCalls = n.calls.filter((c) => c.path.startsWith('/settings') && c.credentials === 'omit');
	assert.ok(keptCalls.length >= 2, 'both kept copies fetched without the session');
	n.ctl.offline = true;
	const off = await s.run('fetch', asNavigate(nav('/settings')));
	const html = await off!.text();
	assert.match(html, /owner=none/, 'the kept copy is the neutral one');
	assert.match(html, /data-offline/);
	const data = await s.run('fetch', nav('/settings/__data.json'));
	assert.equal(JSON.parse(await data!.text()).owner, 'none');
	assert.deepEqual(s.messages.at(-1), { stet: 'kept', kept: true, at: '2026-12-06T08:00:00.000Z', route: '/settings' });
});

test('review 4, finding 16: an update whose Settings refresh fails keeps the old page and its scripts', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	const build = { v: 'v1' };
	const n = net(build);
	globalThis.fetch = n.f as typeof fetch;
	const one = scope();
	startWorker(one.sw, { build: ['/_app/v1.js'], files: [], prerendered: ['/offline'], version: 'v1' }, { wait: 50 });
	await one.run('install');
	await one.run('activate');
	// a new build; Settings cannot be fetched while it installs
	build.v = 'v2';
	n.ctl.down = new Set(['/settings', '/settings/__data.json']);
	const two = scope();
	startWorker(two.sw, { build: ['/_app/v2.js'], files: [], prerendered: ['/offline'], version: 'v2' }, { wait: 50 });
	await two.run('install');
	await two.run('activate');
	assert.ok(await storage.has('stet-pages-v1'), 'the old pages stay: the new build lacks Settings');
	assert.ok(await storage.has('stet-shell-v1'), 'and the scripts they point at');
	// offline: the old Settings page loads, and its script is there
	n.ctl.offline = true;
	const html = await (await two.run('fetch', asNavigate(nav('/settings'))))!.text();
	assert.match(html, /\/_app\/v1\.js/);
	const script = await two.run('fetch', nav('/_app/v1.js'));
	assert.equal(await script!.text(), 'asset /_app/v1.js');
	// Today comes from the new build's cache, with the new scripts
	assert.match(await (await two.run('fetch', asNavigate(nav('/'))))!.text(), /\/_app\/v2\.js/);
	// once a later build holds every page, the older ones go
	n.ctl.offline = false;
	n.ctl.down.clear();
	build.v = 'v3';
	const three = scope();
	startWorker(three.sw, { build: ['/_app/v3.js'], files: [], prerendered: ['/offline'], version: 'v3' }, { wait: 50 });
	await three.run('install');
	await three.run('activate');
	assert.deepEqual((await storage.keys()).sort(), ['stet-pages-v3', 'stet-shell-v3']);
});

test('F11, F19: /share?… offline is the kept bare /share page; the offline page says The rest is kept', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	const n = net({ v: 'v1' });
	globalThis.fetch = n.f as typeof fetch;
	const s = scope();
	startWorker(s.sw, { build: ['/_app/v1.js'], files: [], prerendered: ['/offline'], version: 'v1' }, { wait: 50 });
	await s.run('install');
	await s.run('activate');
	await (await storage.open('stet-shell-v1')).put('/offline', new Response('<!doctype html><html lang="en"><body>offline</body></html>'));
	assert.ok(n.calls.some((c) => c.path === '/share' && c.credentials === 'omit'), 'kept without the session');
	n.ctl.offline = true;
	const html = await (await s.run('fetch', asNavigate(nav('/share?url=https%3A%2F%2Fexample.org%2Fa'))))!.text();
	assert.match(html, /\/share owner=none/);
	assert.match(html, /data-offline/);
	const other = await (await s.run('fetch', asNavigate(nav('/elsewhere'))))!.text();
	assert.match(other, /data-elsewhere data-rest/);
});

test('E: the first slice\'s signed-in copies are deleted on activate and never served, even when the new refresh fails', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	// what 0103da9 kept: fetched with the session
	const legacy = await storage.open('stet-pages-1');
	for (const k of ['/settings', '/rest']) await legacy.put(k, new Response(page(`${k} owner=ok`, 'v0'), { headers: { 'content-type': 'text/html', 'x-stet-state': 'ok' } }));
	for (const k of ['/settings/__data.json', '/rest/__data.json']) await legacy.put(k, new Response(JSON.stringify({ page: k, owner: 'ok' }), { headers: { 'content-type': 'application/json', 'x-stet-state': 'ok' } }));
	await legacy.put('/', new Response(page('/ owner=none', 'v0'), { headers: { 'content-type': 'text/html', 'x-stet-state': 'ok' } }));
	const n = net({ v: 'v1' });
	globalThis.fetch = n.f as typeof fetch;
	n.ctl.down = new Set(['/settings', '/settings/__data.json', '/rest', '/rest/__data.json']);
	const s = scope();
	startWorker(s.sw, { build: ['/_app/v1.js'], files: [], prerendered: ['/offline'], version: 'v1' }, { wait: 50 });
	// before activate (an install still waiting), lookups already skip them
	await s.run('install');
	n.ctl.offline = true;
	for (const k of ['/settings', '/rest']) assert.doesNotMatch(await (await s.run('fetch', asNavigate(nav(k))))!.text(), /owner=ok/, k);
	const d = await s.run('fetch', nav('/settings/__data.json'));
	assert.ok(!d || d.type === 'error' || !(await d.text()).includes('"owner":"ok"'));
	await s.run('activate');
	const left = (await legacy.keys()).map((r) => new URL(r.url).pathname).sort();
	assert.deepEqual(left, ['/'], 'only what never depended on the session is left');
});

test('E: an open tab keeps the shell it loaded with across an update; the shell goes once no tab uses it', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	const build = { v: 'v1' };
	const n = net(build);
	globalThis.fetch = n.f as typeof fetch;
	tabs.clear();
	const one = scope();
	startWorker(one.sw, { build: ['/_app/v1.js'], files: [], prerendered: ['/offline'], version: 'v1' }, { wait: 50 });
	await one.run('install');
	await one.run('activate');
	tabs.add('old-tab');
	build.v = 'v2';
	const two = scope();
	startWorker(two.sw, { build: ['/_app/v2.js'], files: [], prerendered: ['/offline'], version: 'v2' }, { wait: 50 });
	await two.run('install');
	await two.run('activate');
	assert.ok(!(await storage.has('stet-pages-v1')), 'the new build holds every page: the old pages go');
	assert.ok(await storage.has('stet-shell-v1'), 'but the old tab still has its scripts');
	n.ctl.offline = true;
	assert.equal(await (await two.run('fetch', nav('/_app/v1.js')))!.text(), 'asset /_app/v1.js', 'a lazy script the old tab asks for, offline');
	// the old tab closes; the next visit lets the old shell go
	tabs.delete('old-tab');
	tabs.add('new-tab');
	n.ctl.offline = false;
	await two.run('fetch', asNavigate(nav('/')));
	assert.ok(!(await storage.has('stet-shell-v1')));
	tabs.clear();
});

test('E: the word that data came fresh or kept names its route, so one page\'s refresh cannot clear another\'s snapshot', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	const n = net({ v: 'v1' });
	globalThis.fetch = n.f as typeof fetch;
	const s = scope();
	startWorker(s.sw, { build: ['/_app/v1.js'], files: [], prerendered: ['/offline'], version: 'v1' }, { wait: 50 });
	await s.run('install');
	await s.run('activate');
	await s.run('fetch', nav('/rest/__data.json'));
	assert.deepEqual(s.messages.at(-1), { stet: 'kept', kept: false, at: null, route: '/rest' });
	const { KeptRoutes } = await import('../../src/lib/kept-routes.ts');
	const k = new KeptRoutes();
	k.mark('/settings', true, '2026-12-06T08:00:00.000Z');
	k.mark('/rest', false, null);
	assert.equal(k.kept('/settings'), true, 'The rest coming fresh leaves Settings a snapshot');
	k.mark('/settings', false, null);
	assert.equal(k.kept('/settings'), false);
});

test('D P2 8: a new tab opened while an old one is open gets this build\'s shell for /saved and /offline; older shells serve only hashed assets', async () => {
	const storage = new FakeStorage();
	globalThis.caches = storage as unknown as CacheStorage;
	const build = { v: 'v1' };
	const n = net(build);
	globalThis.fetch = n.f as typeof fetch;
	tabs.clear();
	const one = scope();
	startWorker(one.sw, { build: ['/_app/immutable/v1.js'], files: [], prerendered: ['/offline', '/saved'], version: 'v1' }, { wait: 50 });
	await one.run('install');
	await one.run('activate');
	tabs.add('old-tab');
	build.v = 'v2';
	const two = scope();
	startWorker(two.sw, { build: ['/_app/immutable/v2.js'], files: [], prerendered: ['/offline', '/saved'], version: 'v2' }, { wait: 50 });
	await two.run('install');
	await two.run('activate');
	for (const v of ['v1', 'v2']) for (const p of ['/saved', '/offline']) await (await storage.open(`stet-shell-${v}`)).put(p, new Response(`${v} ${p}`, { headers: { 'content-type': 'text/html' } }));
	n.ctl.offline = true;
	assert.equal(await (await two.run('fetch', asNavigate(nav('/saved'))))!.text(), 'v2 /saved');
	assert.equal(await (await two.run('fetch', asNavigate(nav('/nowhere'))))!.text(), 'v2 /offline', 'the offline page too');
	assert.equal(await (await two.run('fetch', nav('/_app/immutable/v1.js')))!.text(), 'asset /_app/immutable/v1.js', 'the old tab still gets its hashed scripts');
	tabs.clear();
});
