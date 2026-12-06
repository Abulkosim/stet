// What the app reads and writes in the data folder: settings over the defaults, the
// pipeline's catalog, status and inbox state (each possibly missing or damaged), the
// inbox it appends to, and saved items merged across devices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSettings, writeSettings, readCatalog, readStatus, readInbox, appendLink, readSaved, syncSaved, configSources } from '../../src/lib/server/data.ts';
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

const item = (id: string, at: string, pad = 0) => ({ id, at, item: { id, kind: 'trim' as const, savedAt: at, edition: { number: 1, date: '2026-12-05' }, title: id, source: 'S', url: `https://example.com/${id}`, ...(pad ? { why: 'x'.repeat(pad) } : {}) } });

test('saved: changes applied in the order the server gets them, each with the next revision', async () => {
  const p = folder();
  const a = await syncSaved(p, 0, [item('a', '2026-12-05T08:00:00Z'), item('b', '2026-12-05T08:00:00Z')], NOW);
  assert.ok(a.ok && a.rev === 2);
  // removed on a device that saw revision 2: the removal wins, whatever the clocks say
  const b = await syncSaved(p, 2, [{ id: 'a', at: '2026-12-05T07:00:00Z' }], NOW);
  assert.ok(b.ok);
  assert.deepEqual(b.ok && b.entries.map((e) => [e.id, !!e.item, e.rev]), [['a', false, 3]]);
  const disk = JSON.parse(readFileSync(join(p.data, 'reader/saved.json'), 'utf8'));
  assert.equal(disk.schema, 2);
  assert.equal(disk.entries.length, 2);
  // a device that saw nothing gets the whole list; one that saw 3 gets nothing new
  const fresh = await syncSaved(p, 0, [], NOW);
  assert.ok(fresh.ok && fresh.entries.length === 2);
  const none = await syncSaved(p, 3, [], NOW);
  assert.ok(none.ok && none.entries.length === 0 && !none.full);
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 4: 2,000 entries on the server and one more: refused, the file kept, nothing lost', async () => {
  const p = folder();
  const many = Array.from({ length: 2000 }, (_, i) => ({ id: `t${i}`, at: '2026-12-05T08:00:00Z' }));
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  writeFileSync(join(p.data, 'reader/saved.json'), JSON.stringify({ schema: 1, entries: many }));
  const before = readFileSync(join(p.data, 'reader/saved.json'), 'utf8');
  const r = await syncSaved(p, 0, [item('new', '2026-12-06T07:00:00Z')], NOW);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error, 'full');
  assert.equal(readFileSync(join(p.data, 'reader/saved.json'), 'utf8'), before);
  assert.equal(readSaved(p, NOW).state, 'ok', 'the file still reads');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 4: the byte limit is on the merged file, final newline included', async () => {
  const p = folder();
  // items near the per-item limit, until the file is close to 6 MiB
  const big = Array.from({ length: 150 }, (_, i) => item(`b${i}`, '2026-12-05T08:00:00Z', 47_000));
  let since = 0;
  let refused = false;
  for (let i = 0; i < big.length; i += 5) {
    const r = await syncSaved(p, since, big.slice(i, i + 5), NOW);
    if (!r.ok) {
      assert.equal(r.error, 'full');
      refused = true;
      break;
    }
    since = r.rev;
  }
  assert.ok(refused, 'refused before the file passed the limit');
  assert.ok(statSync(join(p.data, 'reader/saved.json')).size <= 6 * 1024 * 1024);
  assert.equal(readSaved(p, NOW).state, 'ok');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 4: a damaged server file fails the sync and is never written over', async () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  writeFileSync(join(p.data, 'reader/saved.json'), '{');
  assert.equal(readSaved(p, NOW).state, 'damaged');
  const r = await syncSaved(p, 0, [], NOW);
  assert.deepEqual(r, { ok: false, status: 503, error: 'damaged' });
  const r2 = await syncSaved(p, 0, [item('c', '2026-12-05T10:00:00Z')], NOW);
  assert.equal(r2.ok, false);
  assert.equal(readFileSync(join(p.data, 'reader/saved.json'), 'utf8'), '{');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 13: a device clock in 2036 is refused; removals expire by the server\'s clock', async () => {
  const p = folder();
  const ahead = await syncSaved(p, 0, [{ id: 'x', at: '2036-01-01T00:00:00Z' }], NOW);
  assert.deepEqual(ahead, { ok: false, status: 400, error: 'clock' });
  // a removal sent today, then saved again by another device: the save wins (it came later)
  const rm = await syncSaved(p, 0, [{ id: 'x', at: '2026-12-06T07:00:00Z' }], NOW);
  assert.ok(rm.ok);
  const again = await syncSaved(p, rm.ok ? rm.rev : 0, [item('x', '2026-12-06T07:30:00Z')], NOW);
  assert.ok(again.ok && again.entries.some((e) => e.id === 'x' && e.item));
  // a removal is forgotten 30 days after the server got it
  await syncSaved(p, 0, [{ id: 'gone', at: '2026-12-06T07:00:00Z' }], NOW);
  const later = new Date(NOW.getTime() + 31 * 86_400_000);
  const after = await syncSaved(p, 0, [], later);
  assert.ok(after.ok && !after.entries.some((e) => e.id === 'gone'));
  assert.ok(after.ok && after.full, 'a device behind a forgotten removal gets the whole list');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 14: a damaged last line does not swallow the next link, and a full inbox says so', async () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  writeFileSync(join(p.data, 'reader/links.jsonl'), '{"url":"https://a.example.org/","addedAt":"2026-12-05T10:00:00Z"}\n{"url":"https://b.exa');
  const r = await appendLink(p, { url: 'https://c.example.org/' }, NOW);
  assert.deepEqual(r, { ok: true, duplicate: false });
  assert.deepEqual(readInbox(p).rows.map((x) => x.url).sort(), ['https://a.example.org/', 'https://c.example.org/']);
  const lines = Array.from({ length: 5000 }, (_, i) => JSON.stringify({ url: `https://e${i}.example.org/`, addedAt: '2026-12-05T10:00:00Z' })).join('\n') + '\n';
  writeFileSync(join(p.data, 'reader/links.jsonl'), lines);
  const full = await appendLink(p, { url: 'https://new.example.org/' }, NOW);
  assert.equal(full.ok, false);
  assert.equal(!full.ok && full.full, true, 'full, not "not a public address"');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 9: a config with the wrong shape gives defaults, never a throw', () => {
  const p = folder();
  const cfg = mkdtempSync(join(tmpdir(), 'stet-cfg-'));
  writeFileSync(join(cfg, 'topics.json'), '{"topics":[null, 7, {"name": 3}, {"name": "Agents", "keywords": ["MCP", null, 4]}]}');
  writeFileSync(join(cfg, 'edition.json'), '{"timezone": 5, "time": null, "depth": "six"}');
  writeFileSync(join(cfg, 'sources.json'), '[null, 1, {"id": "a"}, {"id": "b", "name": "B", "type": "rss"}]');
  const s = readSettings({ data: p.data, config: cfg }).settings;
  assert.deepEqual(s.topics, [{ name: 'Agents', keywords: ['mcp'], on: true }]);
  assert.equal(s.timezone, 'UTC');
  assert.equal(s.depth, 6);
  assert.deepEqual(configSources({ data: p.data, config: cfg }).map((x) => x.id), ['b']);
  rmSync(cfg, { recursive: true });
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 9: settings.json over its limit is said and read once, not twice', () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  writeFileSync(join(p.data, 'reader/settings.json'), '{"pad":"' + 'x'.repeat(100_000) + '"}');
  const r = readSettings(p);
  assert.equal(r.from, 'defaults');
  assert.match(r.problems[0], /larger than/);
  assert.notEqual(r.revision, 'none');
  rmSync(p.data, { recursive: true });
});

test('config sources: the list Settings shows before the pipeline has written its catalog', () => {
  const list = configSources({ data: '/nowhere', config: CONFIG });
  assert.ok(list.length > 20);
  assert.ok(list.every((s) => s.id && s.name && s.type));
});
