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

function scope() {
	const handlers = new Map<string, (e: unknown) => void>();
	const messages: unknown[] = [];
	const sw = {
		location: new URL(ORIGIN + '/service-worker.js'),
		addEventListener: (t: string, h: (e: unknown) => void) => handlers.set(t, h),
		skipWaiting: async () => {},
		clients: { claim: async () => {}, get: async () => ({ postMessage: (m: unknown) => messages.push(m) }) },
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
	assert.deepEqual(s.messages.at(-1), { stet: 'kept', kept: true, at: '2026-12-06T08:00:00.000Z' });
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
