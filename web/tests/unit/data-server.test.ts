// What the app reads and writes in the data folder: settings over the defaults, the
// pipeline's catalog, status and inbox state (each possibly missing or damaged), the
// inbox it appends to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSettings, writeSettings, resetSettings, SETTINGS_READ_LIMIT, readCatalog, readStatus, readInbox, appendLink, configSources, MAX_SETTINGS_BYTES, LINKS_MAX_BYTES } from '../../src/lib/server/data.ts';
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
  assert.equal(damaged.from, 'unreadable');
  assert.match(damaged.problems[0], /not valid JSON/);
  writeFileSync(join(p.data, 'reader/settings.json'), JSON.stringify({ ...JSON.parse(fx('settings.json')), depth: 12 }));
  const invalid = readSettings(p);
  assert.equal(invalid.from, 'unreadable');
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
  writeFileSync(join(p.data, 'reader/settings.json'), '{"pad":"' + 'x'.repeat(SETTINGS_READ_LIMIT) + '"}');
  const r = readSettings(p);
  assert.equal(r.from, 'unreadable');
  assert.match(r.problems[0], /larger than/);
  assert.notEqual(r.revision, 'none');
  rmSync(p.data, { recursive: true });
});

/** The largest settings the validator takes, every string at its limit, in three-byte characters where it allows. */
function largest(): Settings {
  const w = (n: number, i: number) => (`語${i}`.repeat(n)).slice(0, n);
  return {
    schemaVersion: 1, timezone: 'America/Argentina/ComodRivadavia', time: '07:00', depth: 9,
    topics: Array.from({ length: 12 }, (_, i) => ({ name: w(28, i), keywords: Array.from({ length: 40 }, (_, k) => w(40, i * 100 + k)), on: i < 5 })),
    sourcesOff: Array.from({ length: 500 }, (_, i) => `${i}-${w(116, i)}`.slice(0, 120)),
    sourcesAdded: Array.from({ length: 40 }, (_, i) => ({ id: `user-${String(i).padStart(60, '0')}`, name: w(80, i), type: 'feed', url: `https://example.org/${'a'.repeat(1970)}${i}`, addedAt: '2026-12-06T08:00:00.000Z' })),
  } as Settings;
}

test('C: one limit for the settings file, for what is read and what is written; the largest valid settings fit it', async () => {
  const p = folder();
  const big = largest();
  assert.deepEqual(validateSettings(big), [], 'the validator takes it');
  const w = await writeSettings(p, big, 'none');
  assert.equal(w.ok, true, JSON.stringify(!w.ok && w.problems));
  assert.ok(statSync(join(p.data, 'reader/settings.json')).size <= MAX_SETTINGS_BYTES);
  assert.equal(readSettings(p).from, 'file', 'what was acknowledged reads back');
  rmSync(p.data, { recursive: true });
});

test('C: settings that would be larger than the reader takes are refused before the rename; the previous file stays', async () => {
  const p = folder();
  const first = readSettings(p);
  const ok = await writeSettings(p, { ...first.settings, depth: 7 }, first.revision);
  assert.ok(ok.ok);
  const before = readFileSync(join(p.data, 'reader/settings.json'), 'utf8');
  const more = { ...first.settings, depth: 7, sourcesOff: Array.from({ length: 100 }, (_, i) => `source-${i}`) };
  const r = await writeSettings(p, more, ok.ok ? ok.revision : '', before.length + 200);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.status, 413);
  assert.equal(readFileSync(join(p.data, 'reader/settings.json'), 'utf8'), before);
  assert.deepEqual(readdirSync(join(p.data, 'reader')), ['settings.json'], 'no temp file left');
  rmSync(p.data, { recursive: true });
});

test('F: the inbox refuses a link that would take the file past what is read back; the message says what to do', async () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  // a few hundred long links, just under the scan limit
  const line = (i: number) => JSON.stringify({ url: `https://e${i}.example.org/${'p'.repeat(1900)}`, addedAt: '2026-12-05T10:00:00Z' });
  let text = '';
  for (let i = 0; Buffer.byteLength(text) + Buffer.byteLength(line(i)) + 1 < LINKS_MAX_BYTES - 500; i++) text += line(i) + '\n';
  writeFileSync(join(p.data, 'reader/links.jsonl'), text);
  const before = readInbox(p).rows.length;
  const r = await appendLink(p, { url: `https://last.example.org/${'q'.repeat(1900)}` }, NOW);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.full, true);
  assert.equal(readInbox(p).rows.length, before, 'every acknowledged link still reads back');
  rmSync(p.data, { recursive: true });
});

test('config sources: the list Settings shows before the pipeline has written its catalog', () => {
  const list = configSources({ data: '/nowhere', config: CONFIG });
  assert.ok(list.length > 20);
  assert.ok(list.every((s) => s.id && s.name && s.type));
});

test('D P1 1: a valid file over the new limit but under the old one is read, and the next write saves it normalised', async () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  const mine = JSON.parse(fx('settings.json')) as Settings;
  // valid settings, then JSON whitespace to 600 KiB: what an earlier build read and kept
  const text = JSON.stringify(mine) + ' '.repeat(600 * 1024) + '\n';
  assert.ok(Buffer.byteLength(text) > MAX_SETTINGS_BYTES && Buffer.byteLength(text) < SETTINGS_READ_LIMIT);
  writeFileSync(join(p.data, 'reader/settings.json'), text);
  const r = readSettings(p);
  assert.equal(r.from, 'file');
  assert.deepEqual(r.settings, mine, 'the reader\'s own settings, not the defaults');
  const w = await writeSettings(p, { ...r.settings, depth: 4 }, r.revision);
  assert.ok(w.ok, JSON.stringify(!w.ok && w.problems));
  const after = readFileSync(join(p.data, 'reader/settings.json'), 'utf8');
  assert.ok(Buffer.byteLength(after) < MAX_SETTINGS_BYTES, 'saved back normalised');
  assert.deepEqual(JSON.parse(after), { ...mine, depth: 4 }, 'topics and sources kept');
  rmSync(p.data, { recursive: true });
});

test('D P1 1: a settings file that cannot be read is never "the defaults, go ahead": edits are refused until the reader starts again, and the old file is kept', async () => {
  const cases: [string, string | Buffer][] = [
    ['not JSON', '{"schemaVersion": 1, "time": '],
    ['damaged', JSON.stringify({ ...JSON.parse(fx('settings.json')), depth: 12 })],
    ['too large', Buffer.alloc(SETTINGS_READ_LIMIT + 10, 0x20)],
  ];
  for (const [what, bytes] of cases) {
    const p = folder();
    mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
    const file = join(p.data, 'reader/settings.json');
    writeFileSync(file, bytes);
    const r = readSettings(p);
    assert.equal(r.from, 'unreadable', what);
    assert.ok(r.problems.length, what);
    const w = await writeSettings(p, { ...r.settings, depth: 4 }, r.revision);
    assert.equal(w.ok, false, what);
    assert.equal(!w.ok && w.status, 423, what);
    assert.ok(readFileSync(file).equals(Buffer.from(bytes)), `${what}: the file is untouched`);
    // the one way on: start again from the defaults, the old file kept beside the new
    const stale = await resetSettings(p, 'not-the-revision', NOW);
    assert.equal(stale.ok, false, `${what}: a reset from another revision is refused`);
    const reset = await resetSettings(p, r.revision, NOW);
    assert.ok(reset.ok, what);
    const kept = readdirSync(join(p.data, 'reader')).filter((f) => f.startsWith('settings.unreadable-'));
    assert.deepEqual(kept, ['settings.unreadable-2026-12-06T08-00-00Z.json'], what);
    assert.ok(readFileSync(join(p.data, 'reader', kept[0])).equals(Buffer.from(bytes)), `${what}: the old bytes, whole`);
    const now = readSettings(p);
    assert.equal(now.from, 'file', what);
    assert.deepEqual(now.settings, r.settings, `${what}: the defaults it showed`);
    // a reset of a readable file is refused: there is nothing to start again from
    assert.equal((await resetSettings(p, now.revision, NOW)).ok, false, what);
    rmSync(p.data, { recursive: true });
  }
});

test('F, app-6: the inbox admission counts the cut-short last line the append would close', async () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  // 5,999 whole (damaged) lines and one cut short: closing it makes the new link line 6,001
  writeFileSync(join(p.data, 'reader/links.jsonl'), 'x\n'.repeat(5999) + '{"url":"https://a.example.org/cut');
  const r = await appendLink(p, { url: 'https://example.org/one-more' });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.full, true);
  rmSync(p.data, { recursive: true });
});

// ------------------------------------------------------------------ app-7 1: "Start again" never loses a file

const damagedAt = (p: { data: string }) => {
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  const file = join(p.data, 'reader/settings.json');
  writeFileSync(file, '{"schemaVersion": 1, "time": ');
  return file;
};

test('app-7 1: defaults that would not pass the checks are refused before anything on disk is touched', async () => {
  const cfg = mkdtempSync(join(tmpdir(), 'stet-config-'));
  for (const f of readdirSync(CONFIG)) writeFileSync(join(cfg, f), readFileSync(join(CONFIG, f)));
  writeFileSync(join(cfg, 'edition.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(CONFIG, 'edition.json'), 'utf8')), depth: 12 }));
  const p = { data: mkdtempSync(join(tmpdir(), 'stet-data-')), config: cfg };
  const file = damagedAt(p);
  const r = readSettings(p);
  const reset = await resetSettings(p, r.revision, NOW);
  assert.equal(reset.ok, false);
  assert.equal(!reset.ok && reset.status, 500);
  assert.equal(readFileSync(file, 'utf8'), '{"schemaVersion": 1, "time": ', 'the file is where it was');
  assert.deepEqual(readdirSync(join(p.data, 'reader')), ['settings.json'], 'nothing archived, nothing written');
  rmSync(p.data, { recursive: true });
  rmSync(cfg, { recursive: true });
});

test('app-7 1: an archive name already taken is never written over: the old file gets a name of its own', async () => {
  const p = folder();
  const file = damagedAt(p);
  const taken = join(p.data, 'reader', 'settings.unreadable-2026-12-06T08-00-00Z.json');
  writeFileSync(taken, 'an earlier archive');
  const r = readSettings(p);
  const reset = await resetSettings(p, r.revision, NOW);
  assert.ok(reset.ok);
  assert.equal(readFileSync(taken, 'utf8'), 'an earlier archive', 'the earlier archive is as it was');
  assert.ok(reset.ok && reset.keptAs && reset.keptAs !== 'settings.unreadable-2026-12-06T08-00-00Z.json');
  assert.equal(readFileSync(join(p.data, 'reader', reset.ok ? reset.keptAs! : ''), 'utf8'), '{"schemaVersion": 1, "time": ');
  assert.equal(readSettings(p).from, 'file');
  void file;
  rmSync(p.data, { recursive: true });
});

test('app-7 1: a repair that appears between the archive and the defaults is kept: nothing is replaced, and it says so', async () => {
  const p = folder();
  const file = damagedAt(p);
  const r = readSettings(p);
  const repaired = fx('settings.json');
  const reset = await resetSettings(p, r.revision, NOW, { afterArchive: async () => writeFileSync(file, repaired) });
  assert.equal(reset.ok, false);
  assert.equal(!reset.ok && reset.status, 409);
  assert.ok(!reset.ok && reset.problems.includes('repaired'));
  assert.equal(readFileSync(file, 'utf8'), repaired, 'the repair stays');
  rmSync(p.data, { recursive: true });
});

test('app-7 1: when the defaults cannot be written, the old file is back where the reader finds it', async () => {
  const p = folder();
  const file = damagedAt(p);
  const r = readSettings(p);
  await assert.rejects(resetSettings(p, r.revision, NOW, { install: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } }));
  assert.equal(readFileSync(file, 'utf8'), '{"schemaVersion": 1, "time": ', 'the old file is at settings.json again');
  assert.equal(readSettings(p).from, 'unreadable');
  rmSync(p.data, { recursive: true });
});

test('app-7 5: a valid file with a large field Stet does not know is handed to the page without it, and can be changed', async () => {
  const p = folder();
  mkdirSync(join(p.data, 'reader'), { mode: 0o700 });
  const mine = JSON.parse(fx('settings.json')) as Settings;
  writeFileSync(join(p.data, 'reader/settings.json'), JSON.stringify({ ...mine, note: 'x'.repeat(600 * 1024) }));
  const r = readSettings(p);
  assert.equal(r.from, 'file');
  assert.ok(!('note' in r.settings), 'only the fields of the contract');
  assert.ok(Buffer.byteLength(JSON.stringify({ settings: r.settings, base: r.revision })) < MAX_SETTINGS_BYTES, 'a change to it fits the request limit');
  const w = await writeSettings(p, { ...r.settings, depth: 4 }, r.revision);
  assert.ok(w.ok, 'the revision is still that of the bytes on disk');
  assert.deepEqual(JSON.parse(readFileSync(join(p.data, 'reader/settings.json'), 'utf8')), { ...mine, depth: 4 });
  rmSync(p.data, { recursive: true });
});
