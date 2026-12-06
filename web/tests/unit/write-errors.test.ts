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
const saved = await import('../../src/lib/server/handlers/saved.ts');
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

test('F1: full is 507 "full" for the inbox and for Saved alike', async () => {
	mkdirSync(join(DATA, 'reader'), { recursive: true });
	writeFileSync(join(DATA, 'reader/links.jsonl'), Array.from({ length: 5000 }, (_, i) => JSON.stringify({ url: `https://e${i}.example.org/`, addedAt: '2026-12-05T10:00:00Z' })).join('\n') + '\n');
	assert.deepEqual(await said(await inbox.POST(ev({ url: 'https://new.example.org/' }))), [507, 'full']);
	writeFileSync(join(DATA, 'reader/saved.json'), JSON.stringify({ schema: 1, entries: Array.from({ length: 2000 }, (_, i) => ({ id: `t${i}`, at: '2026-12-05T08:00:00Z' })) }));
	const one = { id: 'n', at: '2026-12-06T07:00:00Z', item: { id: 'n', kind: 'trim', savedAt: '2026-12-06T07:00:00Z', edition: { number: 1, date: '2026-12-05' }, title: 'n', source: 'S', url: 'https://example.com/n' } };
	assert.deepEqual(await said(await saved.POST(ev({ since: 0, changes: [one] }))), [507, 'full']);
	assert.deepEqual(await said(await saved.POST(ev({ since: 0, changes: [{ id: 'x', at: '2036-01-01T00:00:00Z' }] }))), [400, 'clock']);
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
