// What the app reads and writes in the data folder: settings over the defaults, the
// pipeline's catalog, status and inbox state (each possibly missing or damaged), the
// inbox it appends to, and saved items merged across devices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSettings, writeSettings, readCatalog, readStatus, readInbox, appendLink, readSaved, mergeSaved, configSources } from '../../src/lib/server/data.ts';
import { validateCatalog, validateRunStatus, validateInboxState } from '../../src/lib/settings/files.ts';
import { validateSettings, type Settings } from '../../../shared/settings.ts';

const fx = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
const CONFIG = resolve(new URL('../../../config', import.meta.url).pathname);
const NOW = new Date('2026-12-06T08:00:00Z');

function folder() {
  const data = mkdtempSync(join(tmpdir(), 'stet-data-'));
  return { data, config: CONFIG };
}

test('the pipeline\'s files in the fixtures are what the app expects', () => {
  assert.deepEqual(validateCatalog(JSON.parse(fx('catalog.json'))), []);
  assert.deepEqual(validateRunStatus(JSON.parse(fx('status.json'))), []);
  assert.deepEqual(validateRunStatus(JSON.parse(fx('status-failed.json'))), []);
  assert.deepEqual(validateInboxState(JSON.parse(fx('inbox-state.json'))), []);
  const cat = JSON.parse(fx('catalog.json'));
  const kinds = new Set(cat.sources.map((s: { lastError?: string; health?: string; on: boolean; added: boolean }) => (s.added ? 'added' : !s.on ? 'off' : s.health ?? (s.lastError ? 'failed' : 'healthy'))));
  assert.deepEqual([...kinds].sort(), ['added', 'failed', 'failing', 'healthy', 'off', 'quiet']);
  // the pipeline's optional fields: a run that gave up, with a warning
  const failed = JSON.parse(fx('status-failed.json'));
  assert.equal(failed.gaveUp, true);
  assert.deepEqual(failed.warnings, ['settings-invalid']);
  assert.deepEqual(validateCatalog({ ...cat, sources: [{ ...cat.sources[0], health: 'sleepy' }] }), ['catalog.sources[0].health: must be failing or quiet']);
});

test('the validators catch what is wrong, and say where', () => {
  assert.ok(validateCatalog({ sources: 'x' }).length);
  assert.ok(validateCatalog({ generatedAt: '2026-12-05T00:00:00Z', sources: [{ id: 'a' }], limits: [] }).some((p) => /sources\[0\]/.test(p)));
  assert.ok(validateRunStatus({ ok: 'yes' }).length);
  assert.ok(validateRunStatus({ startedAt: 'x', ok: true, date: '2026-12-05' }).some((p) => /startedAt/.test(p)));
  assert.ok(validateInboxState({ links: { 'https://a.example.org/': { status: 'gone' } } }).length);
  assert.ok(validateInboxState(null).length);
  assert.deepEqual(validateInboxState({ links: { 'https://a.example.org/': { status: 'read', where: 'margin' } } }), ['inbox state.links["https://a.example.org/"].where: must be story, cut or rest']);
  assert.ok(validateInboxState({ links: { 'https://a.example.org/': { status: 'read', where: 'story', storyId: 7 } } }).length);
});

test('settings: with no file, the defaults from config/, as the pipeline reads them', () => {
  const p = folder();
  const r = readSettings(p);
  assert.equal(r.from, 'defaults');
  assert.deepEqual(validateSettings(r.settings), []);
  assert.equal(r.settings.timezone, 'Asia/Tashkent');
  assert.equal(r.settings.time, '07:00');
  assert.equal(r.settings.depth, 6);
  assert.ok(r.settings.topics.every((t) => t.on));
  assert.deepEqual(r.problems, []);
  rmSync(p.data, { recursive: true });
});

test('settings: a valid file is read; a damaged or invalid one is reported, never half-applied', () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'));
  writeFileSync(join(p.data, 'reader/settings.json'), fx('settings.json'));
  const ok = readSettings(p);
  assert.equal(ok.from, 'file');
  assert.equal(ok.settings.sourcesAdded.length, 2);
  writeFileSync(join(p.data, 'reader/settings.json'), '{"schemaVersion": 1, "time": ');
  const damaged = readSettings(p);
  assert.equal(damaged.from, 'defaults');
  assert.match(damaged.problems[0], /not valid JSON/);
  writeFileSync(join(p.data, 'reader/settings.json'), JSON.stringify({ ...JSON.parse(fx('settings.json')), depth: 12 }));
  const invalid = readSettings(p);
  assert.equal(invalid.from, 'defaults');
  assert.equal(invalid.settings.depth, 6);
  assert.ok(invalid.problems.some((x) => /depth/.test(x)));
  rmSync(p.data, { recursive: true });
});

test('settings: a write is validated, atomic, and refused when another device changed the file first', async () => {
  const p = folder();
  const first = readSettings(p);
  const next: Settings = { ...first.settings, depth: 8 };
  const w = await writeSettings(p, next, first.revision);
  assert.equal(w.ok, true);
  assert.equal(JSON.parse(readFileSync(join(p.data, 'reader/settings.json'), 'utf8')).depth, 8);
  // the app writes only inside reader/, made private, temp files included
  assert.deepEqual(readdirSync(p.data), ['reader']);
  assert.deepEqual(readdirSync(join(p.data, 'reader')), ['settings.json']);
  assert.equal(statSync(join(p.data, 'reader')).mode & 0o777, 0o700);
  // the same base again: someone else wrote in between
  const stale = await writeSettings(p, { ...first.settings, depth: 4 }, first.revision);
  assert.equal(!stale.ok && stale.status, 409);
  assert.equal(JSON.parse(readFileSync(join(p.data, 'reader/settings.json'), 'utf8')).depth, 8);
  // invalid: nothing written
  const bad = await writeSettings(p, { ...next, depth: 99 } as Settings, w.ok ? w.revision : '');
  assert.equal(!bad.ok && bad.status, 400);
  assert.ok(!bad.ok && bad.problems.some((x) => /depth/.test(x)));
  assert.equal(JSON.parse(readFileSync(join(p.data, 'reader/settings.json'), 'utf8')).depth, 8);
  // extra fields are not written through
  const extra = await writeSettings(p, { ...next, depth: 5, evil: '<script>' } as unknown as Settings, w.ok ? w.revision : '');
  assert.equal(extra.ok, true);
  assert.equal('evil' in JSON.parse(readFileSync(join(p.data, 'reader/settings.json'), 'utf8')), false);
  rmSync(p.data, { recursive: true });
});

test('catalog, status and inbox state: missing, damaged or ok, each said plainly', () => {
  const p = folder();
  assert.equal(readCatalog(p).state, 'missing');
  assert.equal(readStatus(p).state, 'missing');
  writeFileSync(join(p.data, 'catalog.json'), '[]');
  const c = readCatalog(p);
  assert.equal(c.state, 'damaged');
  writeFileSync(join(p.data, 'catalog.json'), fx('catalog.json'));
  assert.equal(readCatalog(p).state, 'ok');
  writeFileSync(join(p.data, 'status.json'), '{oops');
  assert.equal(readStatus(p).state, 'damaged');
  writeFileSync(join(p.data, 'status.json'), fx('status.json'));
  assert.equal(readStatus(p).state, 'ok');
  rmSync(p.data, { recursive: true });
});

test('inbox: a link is appended as one line, checked, and the same address is not sent twice', async () => {
  const p = folder();
  const a = await appendLink(p, { url: 'https://x.com/simonw/status/2125001984029921636', note: 'look' }, NOW);
  assert.deepEqual(a, { ok: true, duplicate: false });
  const again = await appendLink(p, { url: 'https://x.com/simonw/status/2125001984029921636' }, NOW);
  assert.deepEqual(again, { ok: true, duplicate: true });
  for (const url of ['http://localhost:3000/', 'https://10.1.2.3/x', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
    const bad = await appendLink(p, { url }, NOW);
    assert.equal(bad.ok, false, url);
  }
  const long = await appendLink(p, { url: 'https://a.example.org/', note: 'n'.repeat(201) }, NOW);
  assert.equal(long.ok, false);
  const lines = readFileSync(join(p.data, 'reader/links.jsonl'), 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), { url: 'https://x.com/simonw/status/2125001984029921636', addedAt: NOW.toISOString(), note: 'look' });
  rmSync(p.data, { recursive: true });
});

test('inbox: the links read back with the pipeline\'s state; a damaged line or state file is said, not fatal', () => {
  const p = folder();
  mkdirSync(join(p.data, 'inbox'));
  mkdirSync(join(p.data, 'reader'));
  writeFileSync(join(p.data, 'reader/links.jsonl'), fx('links.jsonl') + '{broken\n');
  const r0 = readInbox(p);
  assert.equal(r0.state, 'missing');
  assert.equal(r0.damagedLines, 1);
  assert.ok(r0.rows.every((x) => x.status === 'waiting'));
  writeFileSync(join(p.data, 'inbox/state.json'), fx('inbox-state.json'));
  const r = readInbox(p);
  assert.equal(r.state, 'ok');
  assert.deepEqual(r.rows.map((x) => x.status), ['read', 'read', 'read', 'waiting', 'failed', 'read', 'read']);
  writeFileSync(join(p.data, 'inbox/state.json'), '{"links": 4}');
  assert.equal(readInbox(p).state, 'damaged');
  rmSync(p.data, { recursive: true });
});

test('saved: merged on disk, newest change wins, removals kept as tombstones', async () => {
  const p = folder();
  assert.deepEqual(readSaved(p, NOW).entries, []);
  const item = (id: string, at: string) => ({ id, at, item: { id, kind: 'trim', savedAt: at, edition: { number: 1, date: '2026-12-05' }, title: id, source: 'S', url: `https://example.com/${id}` } });
  const a = await mergeSaved(p, [item('a', '2026-12-05T08:00:00Z'), item('b', '2026-12-05T08:00:00Z')], NOW);
  assert.ok(a.ok);
  const b = await mergeSaved(p, [{ id: 'a', at: '2026-12-05T09:00:00Z' }], NOW);
  assert.ok(b.ok);
  assert.deepEqual(b.ok && b.entries.map((e) => [e.id, !!e.item]), [['a', false], ['b', true]]);
  const disk = JSON.parse(readFileSync(join(p.data, 'reader/saved.json'), 'utf8'));
  assert.equal(disk.schema, 1);
  assert.equal(disk.entries.length, 2);
  // a list that is not a list of entries is refused, and the file is left as it was
  const bad = await mergeSaved(p, 'nope' as unknown as [], NOW);
  assert.equal(bad.ok, false);
  assert.equal(readSaved(p, NOW).entries.length, 2);
  // a damaged file is said, and a merge starts it again from what the device sends
  writeFileSync(join(p.data, 'reader/saved.json'), '{');
  assert.equal(readSaved(p, NOW).state, 'damaged');
  const c = await mergeSaved(p, [item('c', '2026-12-05T10:00:00Z')], NOW);
  assert.ok(c.ok && c.entries.length === 1);
  assert.ok(existsSync(join(p.data, 'reader/saved.json')));
  rmSync(p.data, { recursive: true });
});

test('config sources: the list Settings shows before the pipeline has written its catalog', () => {
  const list = configSources({ data: '/nowhere', config: CONFIG });
  assert.ok(list.length > 20);
  assert.ok(list.every((s) => s.id && s.name && s.type));
});
