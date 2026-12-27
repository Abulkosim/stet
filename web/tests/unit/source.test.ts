// The server reads the edition only through the manifest: digest, path and fallback.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, renameSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadView, readPublished, dataDir } from '../../src/lib/edition/source.server.ts';
import type { Edition } from '../../../shared/edition.ts';
import type { Manifest, Published } from '../../../shared/manifest.ts';

const fixture: Edition = JSON.parse(readFileSync(new URL('../fixtures/edition.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-06T08:00:00Z');
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'stet-source-'));
  mkdirSync(join(dir, 'editions'), { recursive: true });
  return dir;
}

/** Writes an edition into archive/ as the pipeline does and returns its manifest entry. */
function publish(dir: string, e: Edition | string, run = 'r1'): Published {
  const ed = typeof e === 'string' ? JSON.parse(e) : e;
  const body = typeof e === 'string' ? e : JSON.stringify(e);
  const rel = `archive/${ed.date}/${run}.json`;
  mkdirSync(join(dir, 'editions', 'archive', ed.date), { recursive: true });
  writeFileSync(join(dir, 'editions', rel), body);
  const pv = `archive/${ed.date}/${run}.provenance.json`;
  writeFileSync(join(dir, 'editions', pv), '{}');
  return { date: ed.date, number: ed.number, runId: run, generatedAt: ed.generatedAt, edition: { file: rel, sha256: sha(body) }, provenance: { file: pv, sha256: sha('{}') } };
}

function manifest(dir: string, current: Published, previous: Published[] = []) {
  const m: Manifest = { schema: 2, ...current, previous };
  writeFileSync(join(dir, 'editions', 'manifest.json'), JSON.stringify(m));
  return m;
}

const today = { ...fixture, date: '2026-12-06', number: 2, generatedAt: '2026-12-06T07:00:00Z' };
const yesterday = { ...fixture, date: '2026-12-05', number: 1, generatedAt: '2026-12-05T07:00:00Z' };
const view = (dir: string) => loadView(NOW, { dir, explicit: true, fixture: false });

test('reads the edition the manifest names', () => {
  const dir = folder();
  manifest(dir, publish(dir, today));
  const v = view(dir);
  assert.equal(v.state, 'ok');
  assert.equal(v.state === 'ok' && v.edition.number, 2);
  rmSync(dir, { recursive: true });
});

test('an old edition is stale', () => {
  const dir = folder();
  manifest(dir, publish(dir, today));
  assert.equal(loadView(new Date('2026-12-08T08:00:00Z'), { dir, explicit: true, fixture: false }).state, 'stale');
  rmSync(dir, { recursive: true });
});

test('no manifest: no edition yet, even with old files beside it', () => {
  const dir = folder();
  writeFileSync(join(dir, 'editions', 'latest.json'), JSON.stringify(today));
  writeFileSync(join(dir, 'editions', '2026-12-06.json'), JSON.stringify(today));
  assert.equal(view(dir).state, 'none');
  rmSync(dir, { recursive: true });
});

test('in development (vite dev, or STET_FIXTURE=1), no data folder named and no manifest: the fixture', () => {
  const dir = folder();
  const v = loadView(NOW, { dir, explicit: false, fixture: true });
  assert.ok(v.state === 'ok' || v.state === 'stale');
  rmSync(dir, { recursive: true });
  assert.equal(dataDir({ STET_FIXTURE: '1' }, false).fixture, true);
  assert.equal(dataDir({}, true).fixture, true);
});

test('a server started without STET_DATA_DIR shows no edition, never the fixture, and says why once', () => {
  const where = dataDir({}, false);
  assert.equal(where.fixture, false);
  assert.equal(where.dir, null);
  const said: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void said.push(a.join(' '));
  try {
    assert.equal(loadView(NOW, where).state, 'none');
    assert.equal(loadView(NOW, where).state, 'none');
  } finally {
    console.warn = warn;
  }
  assert.equal(said.length, 1, 'one line, not one per request');
  assert.match(said[0], /STET_DATA_DIR is not set/);
  // a named data folder never falls back to the fixture
  const dir = folder();
  assert.equal(loadView(NOW, { ...dataDir({ STET_DATA_DIR: dir }, true) }).state, 'none');
  rmSync(dir, { recursive: true });
});

test('a digest mismatch falls back to the last good edition', () => {
  const dir = folder();
  const prev = publish(dir, yesterday);
  const cur = publish(dir, today);
  // the file changed after it was published
  writeFileSync(join(dir, 'editions', cur.edition.file), JSON.stringify({ ...today, number: 3 }));
  manifest(dir, cur, [prev]);
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  if (v.state !== 'invalid') return;
  assert.match(v.problems[0], /sha256/);
  assert.equal(v.fallback?.date, '2026-12-05');
  rmSync(dir, { recursive: true });
});

test('a replacement with the same size and modification time must pass the digest check again', () => {
  const dir = folder();
  const cur = publish(dir, today);
  manifest(dir, cur, [publish(dir, yesterday)]);
  const file = join(dir, 'editions', cur.edition.file);
  utimesSync(file, NOW, NOW);
  assert.equal(view(dir).state, 'ok');
  writeFileSync(file + '.tmp', JSON.stringify({ ...today, number: 3 }));
  utimesSync(file + '.tmp', NOW, NOW);
  renameSync(file + '.tmp', file);
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  if (v.state !== 'invalid') return;
  assert.match(v.problems[0], /sha256/);
  assert.equal(v.fallback?.number, 1);
  rmSync(dir, { recursive: true });
});

test('a missing current file falls back, in the order the manifest gives', () => {
  const dir = folder();
  const older = publish(dir, { ...yesterday, date: '2026-12-04', number: 1 }, 'a');
  const prev = publish(dir, yesterday, 'b');
  const cur = publish(dir, today, 'c');
  rmSync(join(dir, 'editions', cur.edition.file));
  // the newest earlier one is broken too: the one before it is shown
  writeFileSync(join(dir, 'editions', prev.edition.file), '{');
  manifest(dir, cur, [prev, older]);
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  if (v.state !== 'invalid') return;
  assert.match(v.problems[0], /missing/);
  assert.equal(v.fallback?.date, '2026-12-04');
  rmSync(dir, { recursive: true });
});

test('an invalid edition with a matching digest falls back', () => {
  const dir = folder();
  const prev = publish(dir, yesterday);
  const broken = structuredClone(today);
  broken.counts.kept = 7;
  manifest(dir, publish(dir, broken), [prev]);
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  if (v.state !== 'invalid') return;
  assert.ok(v.problems.some((p) => p.startsWith('counts.kept')));
  assert.equal(v.fallback?.number, 1);
  rmSync(dir, { recursive: true });
});

test('nothing good at all: invalid, with no fallback', () => {
  const dir = folder();
  const cur = publish(dir, today);
  rmSync(join(dir, 'editions', cur.edition.file));
  manifest(dir, cur);
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  assert.equal(v.state === 'invalid' && v.fallback, null);
  rmSync(dir, { recursive: true });
});

test('a manifest path outside archive/ is refused', () => {
  const dir = folder();
  const good = publish(dir, today);
  writeFileSync(join(dir, 'secret.json'), JSON.stringify(today));
  // the shared validator refuses it first
  const m = { schema: 2, ...good, edition: { file: '../secret.json', sha256: sha(JSON.stringify(today)) }, previous: [] };
  writeFileSync(join(dir, 'editions', 'manifest.json'), JSON.stringify(m));
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  assert.ok(v.state === 'invalid' && v.problems.some((p) => /archive/.test(p)) && v.fallback === null);
  // and the reader refuses it on its own, whatever the validator lets through
  for (const file of ['../secret.json', 'archive/../../secret.json', '/etc/passwd', 'latest.json']) {
    const r = readPublished(join(dir, 'editions'), { ...good, edition: { file, sha256: good.edition.sha256 } });
    assert.equal(r.edition, null, file);
    assert.match(r.problems[0], /refused/, file);
  }
  rmSync(dir, { recursive: true });
});

test('a link inside archive/ that leads outside it is refused', () => {
  const dir = folder();
  const good = publish(dir, today);
  const body = JSON.stringify(today);
  writeFileSync(join(dir, 'outside.json'), body);
  symlinkSync(join(dir, 'outside.json'), join(dir, 'editions', 'archive', '2026-12-06', 'link.json'));
  manifest(dir, { ...good, edition: { file: 'archive/2026-12-06/link.json', sha256: sha(body) } });
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  assert.match(v.state === 'invalid' ? v.problems[0] : '', /outside archive/);
  rmSync(dir, { recursive: true });
});

test('a damaged manifest is the invalid state', () => {
  const dir = folder();
  publish(dir, today);
  writeFileSync(join(dir, 'editions', 'manifest.json'), '{"schema": 2, "date": ');
  const v = view(dir);
  assert.equal(v.state, 'invalid');
  assert.ok(v.state === 'invalid' && /manifest/.test(v.problems[0]) && v.fallback === null);
  // valid JSON, but not a manifest
  writeFileSync(join(dir, 'editions', 'manifest.json'), JSON.stringify({ schema: 1, date: 'today' }));
  const w = view(dir);
  assert.ok(w.state === 'invalid' && w.problems.some((p) => p.startsWith('manifest.schema')));
  rmSync(dir, { recursive: true });
});

test('the manifest and the file must agree on which edition it is', () => {
  const dir = folder();
  const p = publish(dir, today);
  manifest(dir, { ...p, number: 9 });
  const v = view(dir);
  assert.ok(v.state === 'invalid' && /manifest says No. 9/.test(v.problems[0]));
  rmSync(dir, { recursive: true });
});
