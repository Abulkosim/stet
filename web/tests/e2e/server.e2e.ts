// The real `node server.js`, in both deployments (review 4, findings 1, 3, 11, 12; the
// coordinator's decision 3). Run against a built copy, never this tree's build:
//   STET_E2E_WEB=/path/to/built/web node --test tests/e2e/server.e2e.ts
// 1. plain http on 127.0.0.1, no ORIGIN: the key form works, the cookie is not Secure.
// 2. behind a small reverse proxy that sets X-Forwarded-Proto and X-Forwarded-For: the
//    cookie is Secure, and two clients have two wrong-key buckets.
// Also: Saved syncs in batches, a body over the 512K limit is refused, and nothing the
// server says or logs holds the key. Ports 5314 to 5316 only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const WEB = process.env.STET_E2E_WEB;
if (!WEB) throw new Error('set STET_E2E_WEB to a built copy of web/');
const KEY = 'e2e-made-up-owner-key-not-a-secret-4417';
const kids: ChildProcess[] = [];
const dirs: string[] = [];
let log = '';
after(() => {
	for (const k of kids) k.kill();
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function start(port: number, env: Record<string, string>): Promise<void> {
	const data = mkdtempSync(join(tmpdir(), 'stet-e2e-'));
	dirs.push(data);
	const kid = spawn(process.execPath, ['server.js'], {
		cwd: WEB,
		env: { PATH: process.env.PATH ?? '', PORT: String(port), HOST: '127.0.0.1', STET_DATA_DIR: data, STET_OWNER_KEY: KEY, STET_CONFIG_DIR: resolve(WEB!, '../config'), ...env },
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	kids.push(kid);
	kid.stdout!.on('data', (b) => (log += b));
	kid.stderr!.on('data', (b) => (log += b));
	for (let i = 0; i < 100; i++) {
		try {
			await fetch(`http://127.0.0.1:${port}/offline`);
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 100));
		}
	}
	throw new Error(`server on ${port} did not start:\n${log}`);
}

const form = (key: string, back = '/settings') => new URLSearchParams({ key, back }).toString();

async function keyForm(base: string, origin: string, key: string, headers: Record<string, string> = {}) {
	return fetch(`${base}/api/owner`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', ...headers }, body: form(key) });
}
const cookieOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('stet_owner='));

test('plain http on 127.0.0.1 with no ORIGIN: the key form signs in; writes and Saved work', async () => {
	const base = 'http://127.0.0.1:5314';
	await start(5314, {});
	const wrong = await keyForm(base, base, 'not-the-key-but-long-enough-000');
	assert.equal(wrong.status, 303);
	assert.match(wrong.headers.get('location')!, /^\/settings\?key=wrong&left=\d+$/);
	const res = await keyForm(base, base, KEY);
	assert.equal(res.status, 303, await res.clone().text());
	assert.equal(res.headers.get('location'), '/settings?key=ok');
	const c = cookieOf(res)!;
	assert.ok(c, 'a session cookie');
	assert.doesNotMatch(c, /;\s*Secure/i, 'plain http: not Secure, or the browser would drop it');
	assert.match(c, /HttpOnly/i);
	const cookie = c.split(';')[0];

	const sent = await fetch(`${base}/api/inbox`, { method: 'POST', headers: { origin: base, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.org/e2e' }) });
	assert.equal(sent.status, 200, await sent.clone().text());
	const cross = await fetch(`${base}/api/inbox`, { method: 'POST', headers: { origin: 'https://evil.example.com', cookie, 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.org/x' }) });
	assert.equal(cross.status, 403);

	// Saved in batches under the body limit, then one body over it
	const item = (i: number) => ({ id: `e${i}`, at: '2026-12-06T07:00:00.000Z', item: { id: `e${i}`, kind: 'trim', savedAt: '2026-12-06T07:00:00.000Z', edition: { number: 1, date: '2026-12-05' }, title: `Item ${i}`, source: 'S', url: `https://example.com/${i}`, why: 'w'.repeat(2000) } });
	const batch = await fetch(`${base}/api/saved`, { method: 'POST', headers: { origin: base, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ since: 0, changes: Array.from({ length: 100 }, (_, i) => item(i)) }) });
	assert.equal(batch.status, 200, await batch.clone().text());
	assert.equal((await batch.json()).rev, 100);
	const big = await fetch(`${base}/api/saved`, { method: 'POST', headers: { origin: base, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ since: 100, changes: [], pad: 'x'.repeat(600 * 1024) }) }).catch(() => null);
	assert.ok(!big || big.status === 413, `over the limit: ${big?.status}`);

	// the Settings page is private and lists this device
	const page = await fetch(`${base}/settings`, { headers: { cookie } });
	assert.equal(page.headers.get('cache-control'), 'private, no-store');
	assert.ok(!(await page.text()).includes(KEY));
});

test('behind a reverse proxy: Secure cookie, and two clients have two buckets', async () => {
	await start(5315, { STET_ORIGIN: 'https://127.0.0.1:5316', PROTOCOL_HEADER: 'x-forwarded-proto', ADDRESS_HEADER: 'x-forwarded-for', XFF_DEPTH: '1' });
	// the proxy: TLS ends here (pretend), Host kept, the client's address in X-Forwarded-For
	const proxy = http.createServer((req, res) => {
		const client = String(req.headers['x-test-client'] ?? req.socket.remoteAddress);
		const up = http.request({ host: '127.0.0.1', port: 5315, path: req.url, method: req.method, headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': client } }, (r) => {
			res.writeHead(r.statusCode!, r.headers);
			r.pipe(res);
		});
		req.pipe(up);
	});
	await new Promise<void>((r) => proxy.listen(5316, '127.0.0.1', r));
	after(() => proxy.close());
	const base = 'http://127.0.0.1:5316';
	const origin = 'https://127.0.0.1:5316';

	// a stranger guesses until refused
	let limited = false;
	for (let i = 0; i < 12 && !limited; i++) {
		const r = await keyForm(base, origin, `stranger-guess-long-enough-${i}-xxxx`, { 'x-test-client': '198.51.100.7' });
		assert.equal(r.status, 303);
		limited = /key=limited&wait=\d+/.test(r.headers.get('location')!);
	}
	assert.ok(limited, 'the stranger is rate-limited');
	// the owner, from another address, is not
	const res = await keyForm(base, origin, KEY, { 'x-test-client': '203.0.113.9' });
	assert.equal(res.headers.get('location'), '/settings?key=ok');
	assert.match(cookieOf(res)!, /;\s*Secure/i, 'https at the proxy: Secure');
	// a page from plain http at the proxy's address is another origin
	const bad = await keyForm(base, base, KEY, { 'x-test-client': '203.0.113.10' });
	assert.equal(bad.status, 403);
});

test('nothing the servers logged holds the key', () => {
	assert.ok(!log.includes(KEY));
});
