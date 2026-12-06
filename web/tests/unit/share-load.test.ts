// /share on opening: a preview that never writes, with the true reason when sending is
// off (review 4, finding 7; impeccable review 4, F15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEY = 'share-load-test-key-not-a-secret-77';
const data = mkdtempSync(join(tmpdir(), 'stet-share-load-'));
Object.assign(process.env, { STET_DATA_DIR: data, STET_OWNER_KEY: KEY });
const { newSession } = await import('../../src/lib/server/sessions.ts');
const { shareLoad } = await import('../../src/lib/server/handlers/share.ts');

const load = (q: string, cookie?: string) => {
	const headers: Record<string, string> = {};
	const r = shareLoad({
		url: new URL(`http://127.0.0.1:5311/share?${q}`),
		cookies: { get: (n: string) => (n === 'stet_owner' ? cookie : undefined) } as never,
		setHeaders: (h: Record<string, string>) => void Object.assign(headers, h),
	});
	return { r, headers };
};

test('finding 7: a keyed device opening /share writes nothing; the title comes back as plain text', async () => {
	const id = await newSession({ data }, KEY);
	const { r, headers } = load('url=https%3A%2F%2Fexample.org%2Farticle&title=%3Cb%3EAn%20article%3C%2Fb%3E', id);
	assert.equal(r.owner, 'ok');
	assert.equal(r.sent, null);
	assert.equal(r.title, 'An article', 'D: plain text, tags out');
	assert.equal(existsSync(join(data, 'reader/links.jsonl')), false);
	assert.equal(headers['cache-control'], 'private, no-store');
	assert.deepEqual([r.noData, r.keyTooShort, r.readOnly], [false, false, false]);
});

test('F15: no data folder and a key too short are said as themselves', () => {
	process.env.STET_OWNER_KEY = 'short';
	assert.deepEqual([load('url=https%3A%2F%2Fexample.org%2F').r.keyTooShort, load('url=https%3A%2F%2Fexample.org%2F').r.owner], [true, 'off']);
	process.env.STET_OWNER_KEY = KEY;
	delete process.env.STET_DATA_DIR;
	const r = load('url=https%3A%2F%2Fexample.org%2F').r;
	assert.deepEqual([r.noData, r.owner], [true, 'off']);
	process.env.STET_DATA_DIR = data;
	rmSync(data, { recursive: true });
});
