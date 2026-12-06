// Every write says its true reason, as a fixed code the page turns into words (impeccable
// review 4, F1 and F15): another site, no data folder, writes off, a key too short, no
// key on this device, another writer, bad input by field, and full.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'stet-write-errors-'));
const KEY = 'write-errors-test-key-not-a-secret-0';
Object.assign(process.env, { STET_DATA_DIR: DATA, STET_OWNER_KEY: KEY });
delete process.env.STET_ORIGIN;

const { newSession } = await import('../../src/lib/server/sessions.ts');
const inbox = await import('../../src/lib/server/handlers/inbox.ts');
const settings = await import('../../src/lib/server/handlers/settings.ts');
const { classifyLink } = await import('../../src/lib/server/handlers/inbox.ts');
const { releaseAll } = await import('../../src/lib/server/lock.ts');
const session = await newSession({ data: DATA }, KEY);

const ev = (body: unknown, o: { origin?: string; cookie?: string | null; type?: string } = {}) => ({
	request: new Request('http://127.0.0.1:5311/api/x', {
		method: 'POST',
		headers: { host: '127.0.0.1:5311', origin: o.origin ?? 'http://127.0.0.1:5311', 'content-type': o.type ?? 'application/json' },
		body: typeof body === 'string' ? body : JSON.stringify(body),
	}),
	cookies: { get: (n: string) => (n === 'stet_owner' ? (o.cookie === undefined ? session : o.cookie ?? undefined) : undefined), set() {}, delete() {} },
}) as never;
const said = async (r: Response) => [r.status, (await r.json()).error];

test('F1: each refusal has its own status and code', async () => {
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://example.org/' }, { origin: 'https://evil.example.com' }))), [403, 'cross-origin']);
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://example.org/' }, { cookie: null }))), [401, 'no-key']);
	assert.deepEqual(await said(await inbox.POST(ev('{"url":', {}))), [400, 'not-parseable']);
	assert.deepEqual(await said(await inbox.POST(ev('url=x', { type: 'text/plain' }))), [415, 'not-json']);
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'x'.repeat(5000) }))), [413, 'too-big']);
	process.env.STET_OWNER_KEY = 'short';
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://example.org/' }))), [503, 'key-too-short']);
	process.env.STET_OWNER_KEY = '';
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://example.org/' }))), [503, 'writes-off']);
	process.env.STET_OWNER_KEY = KEY;
	const dir = process.env.STET_DATA_DIR;
	delete process.env.STET_DATA_DIR;
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://example.org/' }))), [503, 'no-data']);
	process.env.STET_DATA_DIR = dir;
});

test('F15: a bad link says why: too long, not a public web address, or a private network, each with its field', async () => {
	const r = async (url: unknown) => {
		const res = await inbox.POST(ev({ url }));
		const b = await res.json();
		return [res.status, b.error, b.field];
	};
	assert.deepEqual(await r('https://example.org/' + 'a'.repeat(2100)), [400, 'too-long', 'url']);
	assert.deepEqual(await r('https://user:pw@example.org/'), [400, 'not-public-web-address', 'url']);
	assert.deepEqual(await r('javascript:alert(1)'), [400, 'not-public-web-address', 'url']);
	assert.deepEqual(await r('not a link'), [400, 'not-public-web-address', 'url']);
	assert.deepEqual(await r('http://localhost:5310/'), [400, 'private-address', 'url']);
	assert.deepEqual(await r('http://192.168.1.1/'), [400, 'private-address', 'url']);
	const note = await inbox.POST(ev({ url: 'https://example.org/n', note: 'n'.repeat(201) }));
	assert.deepEqual([note.status, (await note.json()).error], [400, 'note-too-long']);
	assert.equal(classifyLink('https://example.org/ok'), null);
});

test('D: the inbox knows which Stet it is; a link kept for another Stet is refused, not sent there', async () => {
	const { readInstallation } = await import('../../src/lib/server/data.ts');
	releaseAll();
	rmSync(join(DATA, 'reader/install.json'), { force: true });
	assert.equal(readInstallation({ data: DATA, config: '' }), null, 'reading makes nothing');
	const first = await inbox.POST(ev({ url: 'https://example.org/d1' }));
	const body = await first.json();
	assert.equal(first.status, 200);
	assert.match(body.installation, /^[a-z0-9]{16}$/, 'a random id, not a secret, handed out with the answer');
	assert.equal(readInstallation({ data: DATA, config: '' }), body.installation, 'kept in data/reader');
	const mine = await inbox.POST(ev({ url: 'https://example.org/d2', installation: body.installation }));
	assert.equal(mine.status, 200);
	const other = await inbox.POST(ev({ url: 'https://example.org/d3', installation: 'zzzzzzzzzzzzzzzz' }));
	assert.deepEqual([other.status, (await other.json()).error], [409, 'other-installation']);
	const { readInbox } = await import('../../src/lib/server/data.ts');
	assert.ok(!readInbox({ data: DATA, config: '' }).rows.some((r) => r.url === 'https://example.org/d3'), 'nothing appended');
});

test('F: a full inbox says what makes room, truly', async () => {
	mkdirSync(join(DATA, 'reader'), { recursive: true });
	writeFileSync(join(DATA, 'reader/links.jsonl'), Array.from({ length: 5000 }, (_, i) => JSON.stringify({ url: `https://f${i}.example.org/`, addedAt: '2026-12-05T10:00:00Z' })).join('\n') + '\n');
	const r = await inbox.POST(ev({ url: 'https://new.example.org/f' }));
	assert.equal(r.status, 507);
	const m = (await r.json()).message as string;
	assert.match(m, /keeps every link ever sent/);
	assert.doesNotMatch(m, /as the next runs read them/, 'a run reading them frees nothing');
});

test('F1: a full inbox is 507 "full"', async () => {
	mkdirSync(join(DATA, 'reader'), { recursive: true });
	writeFileSync(join(DATA, 'reader/links.jsonl'), Array.from({ length: 5000 }, (_, i) => JSON.stringify({ url: `https://e${i}.example.org/`, addedAt: '2026-12-05T10:00:00Z' })).join('\n') + '\n');
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://new.example.org/' }))), [507, 'full']);
	assert.deepEqual(await said(await settings.PUT(ev({ settings: {}, base: 'nope' }))), [400, 'invalid']);
	releaseAll();
	rmSync(DATA, { recursive: true });
});

test('F1, F15: the key route says no data folder, a key too short, and writes off apart', async () => {
	const owner = await import('../../src/lib/server/handlers/owner.ts');
	const post = (body: unknown) => owner.POST({ ...(ev(body) as object), url: new URL('http://127.0.0.1:5311/api/owner'), getClientAddress: () => '192.0.2.200' } as never);
	const dir = process.env.STET_DATA_DIR;
	const d2 = mkdtempSync(join(tmpdir(), 'stet-write-errors-2-'));
	process.env.STET_DATA_DIR = d2;
	process.env.STET_OWNER_KEY = 'short';
	assert.deepEqual(await said(await post({ key: 'short' })), [503, 'key-too-short']);
	process.env.STET_OWNER_KEY = '';
	assert.deepEqual(await said(await post({ key: 'x' })), [503, 'writes-off']);
	process.env.STET_OWNER_KEY = KEY;
	delete process.env.STET_DATA_DIR;
	assert.deepEqual(await said(await post({ key: KEY })), [503, 'no-data']);
	process.env.STET_DATA_DIR = dir;
	rmSync(d2, { recursive: true });
});

test('N15: Send on /share works as a plain form post: a 303 back to /share with the link and what happened', async () => {
	process.env.STET_OWNER_KEY = KEY;
	const fresh = await newSession({ data: DATA }, KEY);
	const r = await inbox.POST(ev('url=https%3A%2F%2Fexample.org%2Fn15', { type: 'application/x-www-form-urlencoded', cookie: fresh }));
	assert.equal(r.status, 303);
	assert.equal(r.headers.get('location'), '/share?url=https%3A%2F%2Fexample.org%2Fn15&sent=sent');
	const again = await inbox.POST(ev('url=https%3A%2F%2Fexample.org%2Fn15', { type: 'application/x-www-form-urlencoded', cookie: fresh }));
	assert.equal(again.headers.get('location'), '/share?url=https%3A%2F%2Fexample.org%2Fn15&sent=duplicate');
	const nokey = await inbox.POST(ev('url=https%3A%2F%2Fexample.org%2Fn15b', { type: 'application/x-www-form-urlencoded', cookie: null }));
	assert.equal(nokey.headers.get('location'), '/share?url=https%3A%2F%2Fexample.org%2Fn15b&sent=no-key');
	const cross = await inbox.POST(ev('url=https%3A%2F%2Fexample.org%2Fn15c', { type: 'application/x-www-form-urlencoded', origin: 'https://evil.example.com', cookie: fresh }));
	assert.equal(cross.headers.get('location'), '/share?url=https%3A%2F%2Fexample.org%2Fn15c&sent=cross-origin');
	const { shareLoad } = await import('../../src/lib/server/handlers/share.ts');
	const load = (q: string) => shareLoad({ url: new URL(`http://127.0.0.1:5311/share?${q}`), cookies: { get: () => undefined } as never, setHeaders: () => {} });
	assert.equal(load('url=https%3A%2F%2Fexample.org%2Fn15&sent=sent').sent, 'sent');
	assert.equal(load('url=https%3A%2F%2Fexample.org%2Fn15&sent=%3Cscript%3E').sent, null);
});

test('D P1 1: a settings file that cannot be read: a change is refused as "unreadable" (423); "Start again from the defaults" keeps the old file and then changes work', async () => {
	const { readSettings, paths } = await import('../../src/lib/server/data.ts');
	const { readdirSync, readFileSync } = await import('node:fs');
	mkdirSync(join(DATA, 'reader'), { recursive: true, mode: 0o700 });
	const mine = await newSession({ data: DATA }, KEY);
	const e = (body: unknown, o: { cookie?: string | null } = {}) => ev(body, { cookie: o.cookie === undefined ? mine : o.cookie });
	const file = join(DATA, 'reader/settings.json');
	writeFileSync(file, '{"schemaVersion": 1, "time": ');
	const now = readSettings(paths()!);
	const put = await settings.PUT(e({ settings: { ...now.settings, depth: 4 }, base: now.revision }));
	const b = await put.json();
	assert.deepEqual([put.status, b.error], [423, 'unreadable']);
	assert.match(b.message, /could not be read/);
	assert.equal(readFileSync(file, 'utf8'), '{"schemaVersion": 1, "time": ');
	const stale = await settings.POST(e({ reset: 'defaults', base: 'another' }));
	assert.equal(stale.status, 409);
	const reset = await settings.POST(e({ reset: 'defaults', base: now.revision }));
	const rb = await reset.json();
	assert.equal(reset.status, 200, JSON.stringify(rb));
	assert.match(rb.keptAs, /^settings\.unreadable-.+\.json$/);
	assert.ok(readdirSync(join(DATA, 'reader')).includes(rb.keptAs));
	const again = await settings.PUT(e({ settings: { ...rb.settings, depth: 4 }, base: rb.revision }));
	assert.equal(again.status, 200);
	// nothing to start again from once the file reads
	assert.equal((await settings.POST(e({ reset: 'defaults', base: (await again.json()).revision }))).status, 409);
	assert.equal((await settings.POST(e({ reset: 'defaults', base: rb.revision }, { cookie: null }))).status, 401);
});

test('D P2 10: the native share form is read once, through the bounded parser; the title and the installation travel with it', async () => {
	process.env.STET_OWNER_KEY = KEY;
	const fresh = await newSession({ data: DATA }, KEY);
	const { readInstallation, paths } = await import('../../src/lib/server/data.ts');
	// a 100 KiB form: refused at the limit, and no more than that is pulled from the body
	let pulled = 0;
	const chunk = new TextEncoder().encode('x'.repeat(1024));
	let left = 100;
	const body = new ReadableStream({ pull(c) { if (!left--) return c.close(); pulled += chunk.length; c.enqueue(chunk); } }, { highWaterMark: 0 });
	const big = {
		request: new Request('http://127.0.0.1:5311/api/inbox', { method: 'POST', headers: { host: '127.0.0.1:5311', origin: 'http://127.0.0.1:5311', 'content-type': 'application/x-www-form-urlencoded' }, body, duplex: 'half' } as RequestInit),
		cookies: { get: () => fresh, set() {}, delete() {} },
	} as never;
	const r = await inbox.POST(big);
	assert.equal(r.status, 303);
	assert.equal(r.headers.get('location'), '/share?sent=too-big');
	assert.ok(pulled <= 6 * 1024, `pulled ${pulled} bytes`);
	// the title comes back with the link; the installation is checked
	const install = readInstallation(paths()!);
	const t = await inbox.POST(ev(`url=https%3A%2F%2Fexample.org%2Fp10&title=${encodeURIComponent('A <b>title</b>')}&installation=${install}`, { type: 'application/x-www-form-urlencoded', cookie: fresh }));
	assert.equal(t.headers.get('location'), '/share?url=https%3A%2F%2Fexample.org%2Fp10&title=A%20title&sent=sent');
	const other = await inbox.POST(ev('url=https%3A%2F%2Fexample.org%2Fp10b&installation=inst000000000999', { type: 'application/x-www-form-urlencoded', cookie: fresh }));
	assert.equal(other.headers.get('location'), '/share?url=https%3A%2F%2Fexample.org%2Fp10b&sent=other-installation');
});

test('D P2 10: a wrong key on /share without JavaScript goes back to /share with the link, its title and the reason', async () => {
	const { backPath } = await import('../../src/lib/server/handlers/owner.ts');
	assert.equal(backPath('/share?url=https%3A%2F%2Fexample.org%2Fa&title=The%20%3Cb%3Etitle%3C%2Fb%3E'), '/share?url=https%3A%2F%2Fexample.org%2Fa&title=The%20title');
	const { shareLoad } = await import('../../src/lib/server/handlers/share.ts');
	const load = (q: string) => shareLoad({ url: new URL(`http://127.0.0.1:5311/share?${q}`), cookies: { get: () => undefined } as never, setHeaders: () => {} });
	assert.equal(load('url=https%3A%2F%2Fexample.org%2Fa&key=wrong&left=3').keyCame, 'wrong');
	assert.equal(load('url=https%3A%2F%2Fexample.org%2Fa&key=limited&wait=60').keyCame, 'limited');
	assert.equal(load('url=https%3A%2F%2Fexample.org%2Fa&key=ok').keyCame, 'ok');
	assert.equal(load('url=https%3A%2F%2Fexample.org%2Fa&key=%3Cx%3E').keyCame, null);
});
