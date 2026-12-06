// Review 4, finding 2: what the app writes through its routes, the pipeline reads. Each
// write goes through the app's own handlers into a temp data folder; then the pipeline's
// own readers (pipeline/src/config.ts settingsState, pipeline/src/inbox.ts scanInbox and
// inboxState) read that folder, imported read-only from the pipeline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'stet-pipeline-reads-'));
const KEY = 'pipeline-reads-test-key-not-a-secret';
Object.assign(process.env, { STET_DATA_DIR: DATA, STET_OWNER_KEY: KEY, STET_CONFIG_DIR: resolve(import.meta.dirname, '../../../config') });
delete process.env.STET_ORIGIN;

const { newSession } = await import('../../src/lib/server/sessions.ts');
const settingsApi = await import('../../src/lib/server/handlers/settings.ts');
const inboxApi = await import('../../src/lib/server/handlers/inbox.ts');
const { readSettings, paths } = await import('../../src/lib/server/data.ts');
const { releaseAll } = await import('../../src/lib/server/lock.ts');
// the pipeline, as it runs: the same STET_DATA_DIR
const config = await import('../../../pipeline/src/config.ts');
const inbox = await import('../../../pipeline/src/inbox.ts');

const session = await newSession({ data: DATA }, KEY);
const ev = (method: string, body: unknown) => ({
	request: new Request('http://127.0.0.1:5311/api/x', { method, headers: { host: '127.0.0.1:5311', origin: 'http://127.0.0.1:5311', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(body) }),
	cookies: { get: (n: string) => (n === 'stet_owner' ? session : undefined), set() {}, delete() {} },
}) as never;

test('a depth change and a sent link, written through the app, are what the pipeline reads', async () => {
	const p = paths()!;
	const now = readSettings(p);
	const put = await settingsApi.PUT(ev('PUT', { settings: { ...now.settings, depth: 8 }, base: now.revision }));
	assert.equal(put.status, 200, await put.clone().text());
	const sent = await inboxApi.POST(ev('POST', { url: 'https://example.org/a-post-the-reader-sent' }));
	assert.equal(sent.status, 200, await sent.clone().text());

	config.resetSettings();
	const st = config.settingsState();
	assert.equal(st.problem, null);
	assert.equal(st.settings?.depth, 8, 'the pipeline sees the new depth');

	const scan = inbox.scanInbox();
	assert.deepEqual({ valid: scan.valid, bad: scan.bad }, { valid: 1, bad: 0 });
	const state = inbox.inboxState();
	assert.equal(state.links['https://example.org/a-post-the-reader-sent']?.status, 'waiting', 'the pipeline holds the link, waiting for a run');
	releaseAll();
	rmSync(DATA, { recursive: true });
});
