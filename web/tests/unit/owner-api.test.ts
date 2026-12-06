// The owner route, called as the server calls it: the native form, concurrent guesses,
// sign out for good, and the origin rules on the plain-http loopback (review 4).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// made up for tests only
const KEY = 'owner-api-test-key-not-a-secret-91c4';
const HOST = '127.0.0.1:5311';
const ORIGIN = `http://${HOST}`;

const data = mkdtempSync(join(tmpdir(), 'stet-owner-api-'));
process.env.STET_DATA_DIR = data;
process.env.STET_OWNER_KEY = KEY;
delete process.env.STET_ORIGIN;
delete process.env.PROTOCOL_HEADER;
delete process.env.HOST_HEADER;

const { POST, DELETE, backPath } = await import('../../src/lib/server/handlers/owner.ts');
const { limiter } = await import('../../src/lib/server/owner.ts');
const { releaseAll } = await import('../../src/lib/server/lock.ts');

type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
function event(o: { method?: string; body?: string; type?: string; headers?: Record<string, string>; jar?: Jar; addr?: string; url?: string; slowBody?: number }) {
	const jar: Jar = o.jar ?? new Map();
	const headers = new Headers({ host: HOST, origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...(o.type ? { 'content-type': o.type } : {}), ...(o.headers ?? {}) });
	let body: BodyInit | undefined = o.body;
	if (o.slowBody !== undefined && o.body !== undefined) {
		const bytes = new TextEncoder().encode(o.body);
		body = new ReadableStream({ async start(c) { await new Promise((r) => setTimeout(r, o.slowBody)); c.enqueue(bytes); c.close(); } });
	}
	// what adapter-node 5.5.8 builds with no ORIGIN or PROTOCOL_HEADER set: an https URL
	const url = new URL(o.url ?? `https://${HOST}/api/owner`);
	const request = new Request(url, { method: o.method ?? 'POST', headers, body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) } as RequestInit);
	return {
		jar,
		ev: {
			request,
			url,
			getClientAddress: () => o.addr ?? '203.0.113.9',
			cookies: {
				get: (n: string) => jar.get(n)?.value,
				set: (n: string, value: string, opts: Record<string, unknown>) => void jar.set(n, { value, opts }),
				delete: (n: string) => void jar.delete(n),
			},
		} as never,
	};
}
const form = (key: string, back = '/settings') => `key=${encodeURIComponent(key)}&back=${encodeURIComponent(back)}`;

beforeEach(() => {
	(limiter as unknown as { constructor: unknown });
	for (const a of ['203.0.113.9', '198.51.100.4', '198.51.100.5']) limiter.succeed(a);
});

test('review 4, finding 3: the login from http://127.0.0.1 with no ORIGIN set works, and its cookie is not Secure', async () => {
	const { ev, jar } = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	const res = await POST(ev);
	assert.equal(res.status, 200, await res.clone().text());
	assert.equal(jar.get('stet_owner')?.opts.secure, false);
	assert.equal(jar.get('stet_owner')?.opts.httpOnly, true);
	assert.equal(jar.get('stet_owner')?.opts.sameSite, 'strict');
});

test('review 4, finding 3: behind an https proxy, as STET_ORIGIN says, the cookie is Secure', async () => {
	process.env.STET_ORIGIN = 'https://stet.example.org';
	try {
		const { ev, jar } = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', headers: { host: 'stet.example.org', origin: 'https://stet.example.org' }, addr: '198.51.100.5' });
		const res = await POST(ev);
		assert.equal(res.status, 200);
		assert.equal(jar.get('stet_owner')?.opts.secure, true);
	} finally {
		delete process.env.STET_ORIGIN;
	}
});

test('review 4, finding 1: the key form posted natively signs in and comes back with no key in the URL', async () => {
	const logs: string[] = [];
	const orig = { log: console.log, warn: console.warn, error: console.error };
	console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a.join(' '));
	try {
		const ok = event({ body: form(KEY), type: 'application/x-www-form-urlencoded', addr: '198.51.100.4' });
		const r1 = await POST(ok.ev);
		assert.equal(r1.status, 303);
		assert.equal(r1.headers.get('location'), '/settings?key=ok');
		assert.ok(ok.jar.get('stet_owner'));
		const wrong = event({ body: form('not-the-key-at-all-wrong-0000'), type: 'application/x-www-form-urlencoded', addr: '198.51.100.4' });
		const r2 = await POST(wrong.ev);
		assert.equal(r2.status, 303);
		assert.match(r2.headers.get('location')!, /^\/settings\?key=wrong&left=4$/);
		// another site's path, or a protocol-relative one, is not followed
		const away = event({ body: form(KEY, '//evil.example.com/x'), type: 'application/x-www-form-urlencoded', addr: '198.51.100.4' });
		assert.equal((await POST(away.ev)).headers.get('location'), '/settings?key=ok');
		for (const r of [r1, r2]) assert.ok(!(r.headers.get('location') ?? '').includes(KEY));
		assert.ok(!logs.join('\n').includes(KEY), 'nothing logged holds the key');
	} finally {
		Object.assign(console, orig);
	}
});

test('review 4, finding 1: a form post from another site is refused', async () => {
	const { ev, jar } = event({ body: form(KEY), type: 'application/x-www-form-urlencoded', headers: { origin: 'https://evil.example.com', 'sec-fetch-site': 'cross-site' } });
	const res = await POST(ev);
	assert.equal(res.status, 403);
	assert.equal(jar.size, 0);
});

test('review 4, finding 6: ten wrong keys at once from one address: five are compared, the rest wait', async () => {
	const addr = '192.0.2.77';
	const all = await Promise.all(Array.from({ length: 10 }, () => POST(event({ body: JSON.stringify({ key: 'wrong-key-wrong-key-wrong-key-0' }), type: 'application/json', addr, slowBody: 30 }).ev)));
	const codes = await Promise.all(all.map(async (r) => (await r.json()).error));
	assert.equal(codes.filter((c) => c === 'wrong-key').length, 4);
	assert.equal(codes.filter((c) => c === 'rate-limited').length, 6, codes.join(','));
	// and the right key, sent with them, waits too
	const late = await POST(event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr }).ev);
	assert.equal(late.status, 429);
});

test('review 4, finding 10: signing out ends the session on the server; a copy of the cookie fails after', async () => {
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(a.ev);
	const id = a.jar.get('stet_owner')!.value;
	assert.ok(!readFileSync(join(data, 'reader/sessions.json'), 'utf8').includes(id));
	const copy: Jar = new Map([['stet_owner', { value: id, opts: {} }]]);
	const out = event({ method: 'DELETE', jar: a.jar });
	assert.equal((await DELETE(out.ev)).status, 200);
	assert.equal(a.jar.get('stet_owner'), undefined);
	const { ownerOf } = await import('../../src/lib/server/owner.ts');
	assert.equal(ownerOf(copy.get('stet_owner')!.value), 'none');
});

test('review 4, finding 10: sign out every device', async () => {
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	const b = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(a.ev);
	await POST(b.ev);
	const { ownerOf } = await import('../../src/lib/server/owner.ts');
	assert.equal(ownerOf(b.jar.get('stet_owner')!.value), 'ok');
	const all = event({ method: 'DELETE', jar: a.jar, url: `https://${HOST}/api/owner?all=1` });
	assert.equal((await DELETE(all.ev)).status, 200);
	assert.equal(ownerOf(b.jar.get('stet_owner')!.value), 'none');
	// a device that is not signed in cannot sign the others out
	const c = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(c.ev);
	const stranger = event({ method: 'DELETE', url: `https://${HOST}/api/owner?all=1` });
	assert.equal((await DELETE(stranger.ev)).status, 401);
	assert.equal(ownerOf(c.jar.get('stet_owner')!.value), 'ok');
});

test('B2: sign-out on a process that only reads is a true failure: the session stays, the cookie stays', async () => {
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(a.ev);
	const id = a.jar.get('stet_owner')!.value;
	// another process holds the writer lock
	releaseAll();
	const { DatabaseSync } = await import('node:sqlite');
	const other = new DatabaseSync(join(data, 'reader/writer.lock.db'));
	other.exec('BEGIN EXCLUSIVE');
	try {
		for (const url of [undefined, `https://${HOST}/api/owner?all=1`]) {
			const out = event({ method: 'DELETE', jar: a.jar, url });
			const res = await DELETE(out.ev);
			assert.equal(res.status, 503, url);
			assert.equal((await res.json()).error, 'read-only');
			assert.equal(a.jar.get('stet_owner')?.value, id, 'the cookie is kept: it still works');
		}
		const { ownerOf } = await import('../../src/lib/server/owner.ts');
		assert.equal(ownerOf(id), 'ok', 'and the session was not ended');
	} finally {
		other.exec('ROLLBACK');
		other.close();
	}
});

test('B4: the key form goes back only to a real route; the share page keeps its link', () => {
	assert.equal(backPath('/settings'), '/settings');
	assert.equal(backPath('/share?url=https%3A%2F%2Fexample.org%2Fa'), '/share?url=https%3A%2F%2Fexample.org%2Fa');
	assert.equal(backPath('/share?url=javascript%3Aalert(1)'), '/share');
	for (const bad of ['/.//evil.example.com/x', '//evil.example.com', '/\\evil.example.com', '/settings/../..//evil.example.com', 'https://evil.example.com/settings', '/api/owner', '/nowhere', '', undefined])
		assert.equal(backPath(bad), '/settings', String(bad));
});

test('the writer lock: the folder holds only reader/, with the sessions and the lock', () => {
	assert.deepEqual(readdirSync(data), ['reader']);
	assert.deepEqual(readdirSync(join(data, 'reader')).sort(), ['sessions.json', 'writer.lock.db']);
	releaseAll();
	rmSync(data, { recursive: true });
});

test('D P1 2: a sessions file that cannot be read is not "no such session": sign-out fails, the cookie stays', async () => {
	const { chmodSync } = await import('node:fs');
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(a.ev);
	const id = a.jar.get('stet_owner')!.value;
	const file = join(data, 'reader/sessions.json');
	chmodSync(file, 0o000);
	try {
		for (const url of [undefined, `https://${HOST}/api/owner?all=1`, `https://${HOST}/api/owner?device=0123456789ab`]) {
			const res = await DELETE(event({ method: 'DELETE', jar: a.jar, url }).ev);
			assert.equal(res.status, 503, url);
			assert.equal((await res.json()).error, 'sessions-unreadable', url);
			assert.equal(a.jar.get('stet_owner')?.value, id, 'the cookie is kept');
		}
	} finally {
		chmodSync(file, 0o600);
	}
	const { ownerOf } = await import('../../src/lib/server/owner.ts');
	assert.equal(ownerOf(id), 'ok', 'the session was never ended, and nothing said it was');
});

test('app-6 E: sign out all other devices: every session but this one ends; this cookie stays and works', async () => {
	const { ownerOf } = await import('../../src/lib/server/owner.ts');
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.7' });
	const b = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.7' });
	await POST(a.ev);
	await POST(b.ev);
	const res = await DELETE(event({ method: 'DELETE', jar: a.jar, url: `https://${HOST}/api/owner?others=1` }).ev);
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { ok: true });
	assert.equal(ownerOf(a.jar.get('stet_owner')!.value), 'ok', 'this device stays signed in');
	assert.ok(a.jar.get('stet_owner'), 'its cookie is kept');
	assert.equal(ownerOf(b.jar.get('stet_owner')!.value), 'none');
	const stranger = await DELETE(event({ method: 'DELETE', url: `https://${HOST}/api/owner?others=1` }).ev);
	assert.equal(stranger.status, 401);
});

test('app-7 2: whichever read of the list of devices fails, sign-out never says yes while the session still works', async () => {
	const { io } = await import('../../src/lib/server/sessions.ts');
	const { ownerOf } = await import('../../src/lib/server/owner.ts');
	const real = io.read;
	for (let k = 1; k <= 4; k++) {
		const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
		await POST(a.ev);
		const id = a.jar.get('stet_owner')!.value;
		// from the k-th read on, the file cannot be read (an I/O error, say)
		let n = 0;
		io.read = (path, max) => (++n >= k ? { state: 'damaged', problems: ['sessions.json: EIO'] } : real(path, max));
		let res: Response;
		try {
			res = await DELETE(event({ method: 'DELETE', jar: a.jar }).ev);
		} finally {
			io.read = real;
		}
		if (res.status === 200) assert.equal(ownerOf(id), 'none', `read ${k} failed: a yes means the session is gone`);
		else {
			assert.equal(res.status, 503, `read ${k}`);
			assert.equal(a.jar.get('stet_owner')?.value, id, `read ${k} failed: the cookie is kept`);
			assert.equal(ownerOf(id), 'ok', `read ${k} failed: and the session is alive`);
		}
	}
});

test('app-7 2: with no data folder set, sign-out cannot reach the list of devices: 503, the cookie kept', async () => {
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(a.ev);
	const id = a.jar.get('stet_owner')!.value;
	const was = process.env.STET_DATA_DIR;
	delete process.env.STET_DATA_DIR;
	try {
		const res = await DELETE(event({ method: 'DELETE', jar: a.jar }).ev);
		assert.equal(res.status, 503);
		assert.equal((await res.json()).error, 'no-data');
		assert.equal(a.jar.get('stet_owner')?.value, id, 'the cookie is kept');
	} finally {
		process.env.STET_DATA_DIR = was;
	}
});

test('app-7 3: two devices signing out "all others" at once never empty the list: one wins, the other is told it is signed out', async () => {
	const { ownerOf } = await import('../../src/lib/server/owner.ts');
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.8' });
	const b = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.8' });
	await POST(a.ev);
	await POST(b.ev);
	const [ra, rb] = await Promise.all([
		DELETE(event({ method: 'DELETE', jar: a.jar, url: `https://${HOST}/api/owner?others=1` }).ev),
		DELETE(event({ method: 'DELETE', jar: b.jar, url: `https://${HOST}/api/owner?others=1` }).ev),
	]);
	const alive = [a, b].filter((x) => x.jar.get('stet_owner') && ownerOf(x.jar.get('stet_owner')!.value) === 'ok');
	assert.equal(alive.length, 1, 'one device keeps the key');
	assert.deepEqual([ra.status, rb.status].sort(), [200, 401], 'one call wins; the other is refused, not told it succeeded');
});

test('app-7 9: a wrong key from /share without JavaScript keeps a 1,200-character address and its title', async () => {
	const { keyBack } = await import('../../src/lib/said.ts');
	const link = `https://example.org/${'path/'.repeat(236)}end`;
	assert.ok(link.length >= 1200);
	const title = 'A title with 語 in it, '.repeat(12).trim();
	const at = new URL(`https://${HOST}/share?url=${encodeURIComponent(link)}&title=${encodeURIComponent(title)}`);
	const back = keyBack(at);
	const res = await POST(event({ body: form('not-the-key-at-all', back), type: 'application/x-www-form-urlencoded', addr: '198.51.100.5' }).ev);
	assert.equal(res.status, 303);
	const to = new URL(res.headers.get('location')!, `https://${HOST}`);
	assert.equal(to.pathname, '/share');
	assert.equal(to.searchParams.get('url'), link, 'the address survives');
	assert.equal(to.searchParams.get('title'), title, 'and its title');
	assert.equal(to.searchParams.get('key'), 'wrong');
});

test('impeccable app-7 a: with the list of devices unreadable, a device that sent its cookie is "not known", not "no key"', async () => {
	const { chmodSync } = await import('node:fs');
	const { devicesUnknown } = await import('../../src/lib/server/owner.ts');
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	await POST(a.ev);
	const id = a.jar.get('stet_owner')!.value;
	assert.equal(devicesUnknown(id), false, 'readable: known');
	const file = join(data, 'reader/sessions.json');
	chmodSync(file, 0o000);
	try {
		assert.equal(devicesUnknown(id), true);
		assert.equal(devicesUnknown(undefined), false, 'no cookie: no key, as before');
	} finally {
		chmodSync(file, 0o600);
	}
});

test('impeccable app-7 b: signing in over a damaged list of devices keeps a copy of it before a new one is written', async () => {
	const { writeFileSync } = await import('node:fs');
	const file = join(data, 'reader/sessions.json');
	writeFileSync(file, '{"schema": 2, "salt": "cut sho');
	const a = event({ body: JSON.stringify({ key: KEY }), type: 'application/json', addr: '198.51.100.4' });
	const res = await POST(a.ev);
	assert.equal(res.status, 200);
	const kept = readdirSync(join(data, 'reader')).filter((f) => /^sessions\.unreadable-.*\.json$/.test(f));
	assert.equal(kept.length, 1, kept.join(' '));
	assert.equal(readFileSync(join(data, 'reader', kept[0]), 'utf8'), '{"schema": 2, "salt": "cut sho', 'the damaged bytes, whole');
	assert.ok(JSON.parse(readFileSync(file, 'utf8')).sessions.length === 1, 'and a new list with this device');
});
